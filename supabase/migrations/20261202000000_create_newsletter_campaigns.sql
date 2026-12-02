create table public.newsletter_campaigns (
  issue_id uuid primary key,
  tested_hash text,
  broadcast_id uuid unique,
  broadcast_hash text,
  state text not null default 'draft' check (state in ('draft', 'creating', 'sending', 'accepted', 'uncertain')),
  reviewed_hash text,
  reviewed_audience text,
  review_id uuid,
  updated_at timestamptz not null default now()
);

alter table public.newsletter_campaigns enable row level security;
revoke all on public.newsletter_campaigns from public, anon, authenticated;
grant select, insert, update on public.newsletter_campaigns to service_role;

-- Use a POST RPC so recipient addresses are not included in Data API URLs.
create function public.newsletter_campaign_has_synced_consent(p_emails text[])
returns boolean language sql stable set search_path = '' as $$
  select count(*) = cardinality(p_emails)
  from public.newsletter_subscribers
  where email = any(p_emails)
    and status = 'subscribed'
    and not provider_suppressed
    and sync_status = 'synced';
$$;

revoke all on function public.newsletter_campaign_has_synced_consent(text[]) from public, anon, authenticated;
grant execute on function public.newsletter_campaign_has_synced_consent(text[]) to service_role;
