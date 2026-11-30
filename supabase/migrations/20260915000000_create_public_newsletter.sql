-- Email is the identity; account membership is optional. No browser role has access.
create table public.newsletter_subscribers (
  email text primary key check (email = lower(trim(email)) and char_length(email) between 3 and 254),
  user_id uuid unique references auth.users(id) on delete cascade,
  status text not null check (status in ('subscribed', 'unsubscribed')),
  consent_version bigint not null default 1,
  consent_at timestamptz not null default now(),
  policy_version text not null check (char_length(policy_version) between 1 and 40),
  source text not null check (char_length(source) between 1 and 80),
  provider_suppressed boolean not null default false,
  allow_resubscribe boolean not null default false,
  sync_status text not null default 'pending' check (sync_status in ('pending', 'synced', 'failed')),
  synced_at timestamptz,
  last_error_code text,
  sync_lease_until timestamptz,
  sync_claim_id uuid
);
create table public.newsletter_consent_events (
  id bigint generated always as identity primary key,
  email text not null references public.newsletter_subscribers(email) on delete cascade,
  status text not null check (status in ('subscribed', 'unsubscribed')),
  source text not null,
  policy_version text not null,
  occurred_at timestamptz not null default now()
);
create table public.newsletter_pending (
  email text primary key,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  consent_version bigint not null,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  policy_version text not null,
  sent_at timestamptz not null default now()
);
create table public.newsletter_rate_limits (
  visitor_hash text not null check (visitor_hash ~ '^[a-f0-9]{64}$'),
  hour_start timestamptz not null,
  sends integer not null check (sends between 1 and 5),
  primary key(visitor_hash, hour_start)
);
create table public.newsletter_email_limits (
  email_hash text primary key check (email_hash ~ '^[a-f0-9]{64}$'),
  sent_at timestamptz not null default now()
);

alter table public.newsletter_subscribers enable row level security;
alter table public.newsletter_consent_events enable row level security;
alter table public.newsletter_pending enable row level security;
alter table public.newsletter_rate_limits enable row level security;
alter table public.newsletter_email_limits enable row level security;
revoke all on public.newsletter_subscribers, public.newsletter_consent_events,
  public.newsletter_pending, public.newsletter_rate_limits, public.newsletter_email_limits from anon, authenticated;
grant all on public.newsletter_subscribers, public.newsletter_consent_events,
  public.newsletter_pending, public.newsletter_rate_limits, public.newsletter_email_limits to service_role;
revoke all on sequence public.newsletter_consent_events_id_seq from anon, authenticated;
grant usage, select on sequence public.newsletter_consent_events_id_seq to service_role;

-- Preserve recorded preferences for verified accounts only, never auth metadata.
insert into public.newsletter_subscribers(email, user_id, status, consent_at, policy_version, source)
select lower(trim(u.email)), u.id, e.status, e.occurred_at, e.policy_version, e.source
from auth.users u join lateral (
  select * from public.marketing_consent_events where user_id = u.id
  order by occurred_at desc, id desc limit 1
) e on true where u.email_confirmed_at is not null and u.email is not null;
insert into public.newsletter_consent_events(email, status, source, policy_version, occurred_at)
select s.email, e.status, e.source, e.policy_version, e.occurred_at
from public.marketing_consent_events e join public.newsletter_subscribers s on s.user_id = e.user_id;

create function public.newsletter_apply_consent(
  p_email text, p_status text, p_source text, p_policy text,
  p_at timestamptz default now(), p_suppressed boolean default false
) returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_previous public.newsletter_subscribers;
begin
  perform pg_advisory_xact_lock(hashtextextended('newsletter-email:' || p_email, 0));
  select * into v_previous from public.newsletter_subscribers where email = p_email for update;
  if found and p_at < v_previous.consent_at and not p_suppressed then return; end if;
  select id into v_user from auth.users where lower(trim(email)) = p_email and email_confirmed_at is not null limit 1;
  insert into public.newsletter_subscribers(email, user_id, status, consent_at, policy_version, source, provider_suppressed, allow_resubscribe)
  values(p_email, v_user, p_status, greatest(p_at, coalesce(v_previous.consent_at, p_at)), p_policy, p_source, p_suppressed, p_status = 'subscribed')
  on conflict(email) do update set user_id = coalesce(excluded.user_id, newsletter_subscribers.user_id),
    status = excluded.status, consent_version = newsletter_subscribers.consent_version + 1,
    consent_at = excluded.consent_at, policy_version = excluded.policy_version, source = excluded.source,
    provider_suppressed = newsletter_subscribers.provider_suppressed or excluded.provider_suppressed,
    allow_resubscribe = excluded.allow_resubscribe, sync_status = 'pending', last_error_code = null;
  insert into public.newsletter_consent_events(email, status, source, policy_version, occurred_at)
  values(p_email, p_status, p_source, p_policy, p_at);
  delete from public.newsletter_pending where email = p_email;
  if v_user is not null then
    insert into public.marketing_consent_events(user_id, status, source, policy_version, occurred_at)
    values(v_user, p_status, p_source, p_policy, p_at);
    update public.marketing_contact_sync set desired_status = p_status, sync_status = 'pending', updated_at = now()
    where user_id = v_user;
  end if;
end $$;

create function public.newsletter_account_consent(p_user uuid, p_status text, p_source text, p_policy text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_email text; v_current public.newsletter_subscribers;
begin
  select lower(trim(email)) into v_email from auth.users where id = p_user and email_confirmed_at is not null;
  if v_email is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('newsletter-email:' || v_email, 0));
  select * into v_current from public.newsletter_subscribers where email = v_email for update;
  -- A replayed signup token/metadata is not fresh consent after a withdrawal.
  if found and ((v_current.status = p_status and p_status = 'subscribed') or p_source = 'signup') then
    update public.newsletter_subscribers set user_id = p_user where email = v_email;
    return true;
  end if;
  perform public.newsletter_apply_consent(v_email, p_status, p_source, p_policy);
  return true;
end $$;

create function public.newsletter_prepare_subscription(p_email text, p_email_hash text, p_visitor text, p_token text, p_policy text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_hour timestamptz := date_trunc('hour', now()); v_version bigint := 0; v_status text; v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('newsletter-visitor:' || p_visitor, 0));
  perform pg_advisory_xact_lock(hashtextextended('newsletter-email:' || p_email, 0));
  select status, consent_version into v_status, v_version from public.newsletter_subscribers where email = p_email;
  if v_status = 'subscribed' then return false; end if;
  if exists(select 1 from public.newsletter_email_limits where email_hash = p_email_hash and sent_at > now() - interval '15 minutes') then return false; end if;
  select sends into v_count from public.newsletter_rate_limits where visitor_hash = p_visitor and hour_start = v_hour;
  if coalesce(v_count, 0) >= 5 then return false; end if;
  insert into public.newsletter_rate_limits values(p_visitor, v_hour, 1)
  on conflict(visitor_hash, hour_start) do update set sends = newsletter_rate_limits.sends + 1;
  insert into public.newsletter_email_limits values(p_email_hash, now())
  on conflict(email_hash) do update set sent_at = now();
  insert into public.newsletter_pending(email, token_hash, consent_version, expires_at, policy_version)
  values(p_email, p_token, coalesce(v_version, 0), now() + interval '24 hours', p_policy)
  on conflict(email) do update set token_hash = excluded.token_hash, consent_version = excluded.consent_version,
    requested_at = now(), expires_at = excluded.expires_at, policy_version = excluded.policy_version, sent_at = now();
  return true;
end $$;

create function public.newsletter_confirm_subscription(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_pending public.newsletter_pending; v_email text; v_version bigint;
begin
  select email into v_email from public.newsletter_pending where token_hash = p_token;
  if v_email is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('newsletter-email:' || v_email, 0));
  select * into v_pending from public.newsletter_pending where token_hash = p_token for update;
  if not found or v_pending.expires_at <= now() then return null; end if;
  select consent_version into v_version from public.newsletter_subscribers where email = v_email;
  if coalesce(v_version, 0) <> v_pending.consent_version then
    delete from public.newsletter_pending where email = v_email; return null;
  end if;
  perform public.newsletter_apply_consent(v_email, 'subscribed', 'public_confirmation', v_pending.policy_version);
  return v_email;
end $$;

create function public.newsletter_provider_withdrawal(p_id text, p_type text, p_email text, p_at timestamptz, p_suppressed boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.resend_webhook_events(id, event_type) values(p_id, p_type) on conflict do nothing;
  if not found then return; end if;
  if exists(select 1 from public.newsletter_subscribers where email = p_email) then
    perform public.newsletter_apply_consent(p_email, 'unsubscribed', 'resend_webhook', '2026-09-15', p_at, p_suppressed);
    update public.newsletter_subscribers set sync_status = 'synced', synced_at = now(), allow_resubscribe = false
    where email = p_email and status = 'unsubscribed';
  else
    delete from public.newsletter_pending where email = p_email and requested_at <= p_at;
  end if;
end $$;

create function public.newsletter_claim_sync(p_email text)
returns setof public.newsletter_subscribers language sql security definer set search_path = '' as $$
  update public.newsletter_subscribers set sync_lease_until = now() + interval '2 minutes', sync_claim_id = gen_random_uuid()
  where email = p_email and (sync_lease_until is null or sync_lease_until < now())
  returning *;
$$;

create function public.newsletter_cleanup() returns void
language sql security definer set search_path = '' as $$
  delete from public.newsletter_pending where requested_at <= now() - interval '7 days';
  delete from public.newsletter_rate_limits where hour_start <= now() - interval '47 hours';
  delete from public.newsletter_email_limits where sent_at <= now() - interval '47 hours';
$$;

-- Secure every function (including internal helpers) against direct browser RPCs.
revoke all on function public.newsletter_apply_consent(text,text,text,text,timestamptz,boolean),
  public.newsletter_account_consent(uuid,text,text,text), public.newsletter_prepare_subscription(text,text,text,text,text),
  public.newsletter_confirm_subscription(text), public.newsletter_provider_withdrawal(text,text,text,timestamptz,boolean),
  public.newsletter_claim_sync(text), public.newsletter_cleanup() from public, anon, authenticated;
grant execute on function public.newsletter_apply_consent(text,text,text,text,timestamptz,boolean),
  public.newsletter_account_consent(uuid,text,text,text), public.newsletter_prepare_subscription(text,text,text,text,text),
  public.newsletter_confirm_subscription(text), public.newsletter_provider_withdrawal(text,text,text,timestamptz,boolean),
  public.newsletter_claim_sync(text), public.newsletter_cleanup() to service_role;

create extension if not exists pg_cron with schema extensions;
select cron.schedule('purge-newsletter-data', '17 * * * *', 'select public.newsletter_cleanup()');
