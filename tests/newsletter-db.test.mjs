import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createHash } from "node:crypto";

const hash = (value) => createHash("sha256").update(value).digest("hex");
test("newsletter migration and atomic lifecycle (optional isolated PostgreSQL)", { skip: !process.env.PGLITE_MODULE_PATH }, async (t) => {
  const { PGlite } = await import(process.env.PGLITE_MODULE_PATH);
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql as 'select null::uuid';`);
    for (const migration of ["20260820000000_create_marketing_consent_events.sql", "20260820001000_create_marketing_contact_sync.sql"]) {
      await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8"));
    }
    await db.exec(`insert into auth.users values
      ('11111111-1111-1111-1111-111111111111','verified@example.com',now()),
      ('22222222-2222-2222-2222-222222222222','unverified@example.com',null),
      ('33333333-3333-3333-3333-333333333333','no-consent@example.com',now());
      insert into public.marketing_consent_events(user_id,status,source,policy_version) values
      ('11111111-1111-1111-1111-111111111111','subscribed','signup','2026-08-20'),
      ('22222222-2222-2222-2222-222222222222','subscribed','signup','2026-08-20');`);
    const sql = await readFile(new URL("../supabase/migrations/20260915000000_create_public_newsletter.sql", import.meta.url), "utf8");
    // pg_cron is a managed Supabase extension, unavailable in the isolated engine.
    await db.exec(sql.split("create extension if not exists pg_cron")[0]);
    const scalar = async (query, params = []) => Object.values((await db.query(query, params)).rows[0])[0];
    const prepare = (email, token, visitor = email) => scalar("select public.newsletter_prepare_subscription($1,$2,$3,$4,$5)", [email, hash(email), hash(visitor), hash(token), "2026-09-15"]);
    const confirm = (token) => scalar("select public.newsletter_confirm_subscription($1)", [hash(token)]);
    const consent = (email, status, source = "account_preferences") => scalar("select public.newsletter_apply_consent($1,$2,$3,$4)", [email, status, source, "2026-09-15"]);

    await t.test("backfill imports recorded verified opt-ins only", async () => {
      assert.equal(await scalar("select count(*)::int from public.newsletter_subscribers"), 1);
      assert.equal(await scalar("select allow_resubscribe from public.newsletter_subscribers"), false);
    });
    await t.test("pending is inactive, confirmation is single-use, duplicate active signup suppressed", async () => {
      assert.equal(await prepare("public@example.com", "first"), true);
      assert.equal(await scalar("select count(*)::int from public.newsletter_subscribers where email='public@example.com'"), 0);
      assert.equal(await confirm("first"), "public@example.com");
      assert.equal(await confirm("first"), null);
      assert.equal(await prepare("public@example.com", "second"), false);
      assert.equal(await scalar("select sync_status from public.newsletter_subscribers where email='public@example.com'"), "pending");
    });
    await t.test("expiry, replaced tokens, and persistent email cooldown", async () => {
      await prepare("expiry@example.com", "expiry");
      await db.exec("update public.newsletter_pending set expires_at=now()-interval '1 second' where email='expiry@example.com'");
      assert.equal(await confirm("expiry"), null);
      assert.equal(await prepare("expiry@example.com", "new"), false);
      await db.exec("update public.newsletter_email_limits set sent_at=now()-interval '16 minutes'");
      assert.equal(await prepare("expiry@example.com", "new"), true);
      assert.equal(await confirm("expiry"), null);
      assert.equal(await confirm("new"), "expiry@example.com");
      await consent("expiry@example.com", "unsubscribed");
      assert.equal(await prepare("expiry@example.com", "fresh"), false);
      await db.exec("update public.newsletter_email_limits set sent_at=now()-interval '16 minutes'");
      assert.equal(await prepare("expiry@example.com", "fresh"), true);
      assert.equal(await confirm("fresh"), "expiry@example.com");
    });
    await t.test("five sends per fixed visitor hour", async () => {
      for (let i=0;i<5;i++) assert.equal(await prepare(`limit${i}@example.com`, `limit${i}`, "same-visitor"), true);
      assert.equal(await prepare("limit6@example.com", "limit6", "same-visitor"), false);
    });
    await t.test("withdrawal invalidates pending; fresh public consent required", async () => {
      await prepare("race@example.com", "race");
      await consent("race@example.com", "unsubscribed");
      assert.equal(await confirm("race"), null);
    });
    await t.test("public/account identity shares history; signup replay cannot undo withdrawal", async () => {
      await prepare("no-consent@example.com", "linked");
      await confirm("linked");
      assert.equal(await scalar("select user_id::text from public.newsletter_subscribers where email='no-consent@example.com'"), "33333333-3333-3333-3333-333333333333");
      await scalar("select public.newsletter_account_consent($1,'unsubscribed','account_preferences','2026-09-15')", ["33333333-3333-3333-3333-333333333333"]);
      await scalar("select public.newsletter_account_consent($1,'subscribed','signup','2026-09-15')", ["33333333-3333-3333-3333-333333333333"]);
      assert.equal(await scalar("select status from public.newsletter_subscribers where email='no-consent@example.com'"), "unsubscribed");
      await scalar("select public.newsletter_account_consent($1,'subscribed','account_preferences','2026-09-15')", ["33333333-3333-3333-3333-333333333333"]);
      assert.equal(await scalar("select status from public.newsletter_subscribers where email='no-consent@example.com'"), "subscribed");
    });
    await t.test("a repeated account withdrawal cancels a newer pending public request", async () => {
      await scalar("select public.newsletter_account_consent($1,'unsubscribed','account_preferences','2026-09-15')", ["33333333-3333-3333-3333-333333333333"]);
      await db.exec("update public.newsletter_email_limits set sent_at=now()-interval '16 minutes'");
      assert.equal(await prepare("no-consent@example.com", "pending-after-withdrawal"), true);
      await scalar("select public.newsletter_account_consent($1,'unsubscribed','account_preferences','2026-09-15')", ["33333333-3333-3333-3333-333333333333"]);
      assert.equal(await confirm("pending-after-withdrawal"), null);
    });
    await t.test("webhook replay/stale withdrawal cannot override fresh consent; suppression blocks", async () => {
      await scalar("select public.newsletter_provider_withdrawal('old','contact.updated','public@example.com',now()-interval '1 day',false)");
      assert.equal(await scalar("select status from public.newsletter_subscribers where email='public@example.com'"), "subscribed");
      await scalar("select public.newsletter_provider_withdrawal('withdraw','contact.updated','public@example.com',now(),false)");
      const before = await scalar("select consent_version from public.newsletter_subscribers where email='public@example.com'");
      await scalar("select public.newsletter_provider_withdrawal('withdraw','contact.updated','public@example.com',now(),false)");
      assert.equal(await scalar("select consent_version from public.newsletter_subscribers where email='public@example.com'"), before);
      await consent("public@example.com", "subscribed", "public_confirmation");
      await scalar("select public.newsletter_provider_withdrawal('bounce','email.bounced','public@example.com',now()-interval '1 day',true)");
      assert.equal(await scalar("select provider_suppressed from public.newsletter_subscribers where email='public@example.com'"), true);
      assert.equal(await scalar("select status from public.newsletter_subscribers where email='public@example.com'"), "unsubscribed");
    });
    await t.test("sync lease and linked-account deletion cascade", async () => {
      assert.equal((await db.query("select * from public.newsletter_claim_sync('verified@example.com')")).rows.length, 1);
      assert.equal((await db.query("select * from public.newsletter_claim_sync('verified@example.com')")).rows.length, 0);
      await db.exec("delete from auth.users where email='verified@example.com'");
      assert.equal(await scalar("select count(*)::int from public.newsletter_consent_events where email='verified@example.com'"), 0);
    });
    await t.test("cleanup and browser roles cannot access storage or RPC", async () => {
      await db.exec("update public.newsletter_pending set requested_at=now()-interval '8 days'; update public.newsletter_rate_limits set hour_start=now()-interval '49 hours'; select public.newsletter_cleanup()");
      assert.equal(await scalar("select count(*)::int from public.newsletter_pending"), 0);
      assert.equal(await scalar("select count(*)::int from public.newsletter_rate_limits"), 0);
      for (const role of ["anon", "authenticated"]) {
        await db.exec(`set role ${role}`);
        await assert.rejects(db.query("select * from public.newsletter_subscribers"), /permission denied/);
        await assert.rejects(db.query("select public.newsletter_confirm_subscription('x')"), /permission denied/);
        await db.exec("reset role");
      }
    });
  } finally { await db.close(); }
});
