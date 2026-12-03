# MishBaby Picks launch checklist

Broadcasts require a manual send in Sanity Studio or Resend. The dashboard template starts with placeholders. Public forms show “coming soon” until `NEWSLETTER_SIGNUP_ENABLED=true` is deployed.

## 1. Resend and Namecheap (owner setup)

1. Add **updates.mishbaby.com** and **notify.mishbaby.com** in Resend → Domains. Enable sending only; receiving is not required.
2. Copy each domain’s **exact generated** SPF/return-path MX and DKIM records into Namecheap → Domain List → Manage → Advanced DNS. Use relative hostnames in Namecheap (omit the final `.mishbaby.com`). Keep all existing website A/CNAME/ALIAS, mailbox MX/TXT, and Supabase Auth settings. Do not put Resend return-path MX at `@` or replace mailbox MX. Never publish two SPF records on the same hostname.
3. Configure DMARC for both sending domains using Resend’s guidance. Check existing/inherited DMARC before adding records; start with monitoring rather than an unreviewed reject policy. If using reporting, the owner must supply a working reporting inbox. Do not invent a DKIM key or reporting address.
4. On **updates**, enable open tracking and click tracking. Configure the custom tracking CNAME using the exact target Resend provides. On **notify**, leave both disabled: tracking is a domain-level setting, not a per-message flag.
5. Verify both domains and tracking DNS in Resend before sending. The web app cannot configure or verify Namecheap DNS for you.

Official instructions: [Namecheap](https://resend.com/docs/knowledge-base/namecheap), [domain tracking](https://resend.com/docs/dashboard/domains/tracking), [DMARC](https://resend.com/docs/dashboard/domains/dmarc).

## 2. Database and server-only configuration

Apply `supabase/migrations/20260915000000_create_public_newsletter.sql` after the existing marketing migrations. It backfills **recorded** preferences for verified accounts only. It never imports all registered users. New newsletter tables/functions are service-role only. The hourly `purge-newsletter-data` pg_cron job removes abandoned pending requests after seven days and rate hashes within 48 hours (47-hour cutoff plus hourly cleanup). Check that the scheduled job runs successfully.

Reuse `RESEND_MARKETING_API_KEY` (a dedicated key able to send confirmations and manage contacts, segments, and read suppressions), `RESEND_MARKETING_SEGMENT_ID` for **MishBaby Updates**, and `RESEND_WEBHOOK_SECRET`. Keep Supabase SMTP credentials separate. Configure these in Vercel Production:

```dotenv
NEWSLETTER_SIGNUP_ENABLED=false
RESEND_CONFIRMATION_FROM="MishBaby <confirm@notify.mishbaby.com>"
RESEND_NEWSLETTER_FROM="MishBaby <hello@updates.mishbaby.com>"
RESEND_REPLY_TO="OWNER_MONITORED_EXISTING_INBOX"
NEWSLETTER_RATE_LIMIT_SECRET="SEPARATE_RANDOM_SECRET_AT_LEAST_32_CHARACTERS"
```

Studio uses `RESEND_NEWSLETTER_FROM` for inbox tests and manually confirmed broadcasts. Supply a monitored Reply-To inbox. Keep all these variables server-only.

Set `NEXT_PUBLIC_SITE_URL` to the canonical production origin, **https://www.mishbaby.com**, so confirmation emails cannot point at localhost or a preview deployment. Vercel’s overwritten `x-vercel-forwarded-for` is hashed for visitor limits; local/non-Vercel development uses one shared test visitor. A non-Vercel host must implement its own trusted proxy identity before enabling public signup.

## 3. Webhook and reconciliation

Update Resend’s webhook URL to **https://www.mishbaby.com/api/webhooks/resend**. Register `contact.updated`, `contact.deleted`, `email.complained`, `email.bounced`, `email.suppressed`, and `suppression.added`. Use the endpoint’s signing secret, not an API key. Contact subscription updates with `unsubscribed=false` never grant consent. Hard bounces/complaints/suppressions cannot be cleared by the app or sync script. Contact withdrawals older than a fresh consent are ignored, but delivery suppressions stay blocking.

Public and account preferences share one email-based subscriber. Confirmation is an atomic POST, single-use, with a 24-hour hashed token and a consent-version check. GETs cannot activate it. The secret travels in a URL fragment to keep it out of server access logs and referrers. Resubmission replaces older confirmation links. Newer consent/withdrawal invalidates pending tokens. Active duplicate requests and cooldowns return the same generic message. Failed sends invalidate the pending link while keeping abuse limits.

Run reconciliation after setup and regularly for failed/pending contacts, and **before every campaign**:

```powershell
npm run sync:marketing-contacts
npm run sync:marketing-contacts -- --apply
```

Dry run is the default. It covers public subscribers and account users, logs counts only, and sends no emails. Apply reconciles the current saved preference, does not override suppression or retry old consent, uses short sync leases and consent-version checks, and repairs a withdrawal racing a provider write. Pending/failed subscribers must be reconciled successfully before considering them eligible for a campaign. If the app has pending withdrawals or the provider is unavailable, **do not send**.

Account deletion removes the same-email Resend contact, pending request, shared subscriber, and cascading consent history. Public subscribers without accounts can request deletion through the Privacy Policy contact. Provider suppression records remain under Resend’s own retention and are never cleared automatically.

## 4. Manually reviewed weekly Broadcast

Use `emails/mishbaby-picks.html` as the reusable HTML source in a Resend Broadcast. Select **MishBaby Updates** only. Do not send through the transactional email API or an arbitrary list.

- From: `MishBaby <hello@updates.mishbaby.com>`; Reply-To: the owner’s monitored inbox.
- Subject suggestion: `MishBaby Picks: [short, reviewed issue title]`.
- Replace preview text, intro, **exactly three** manually chosen published products (names, image URLs, root-level slugs, concise factual notes), and one published guide.
- Replace sender mailing address and contact address. Remove every `[PLACEHOLDER]`.
- Keep the affiliate disclosure and recipient-specific `{{{RESEND_UNSUBSCRIBE_URL}}}` link. Resend Broadcasts replaces that placeholder and handles provider unsubscribe. [Official unsubscribe documentation](https://resend.com/docs/knowledge-base/should-i-add-an-unsubscribe-link).
- Do not include live prices, invented discounts, unsupported medical claims, safety guarantees or sales promises.
- Reconcile preferences, inspect recipient eligibility, provider suppression/unsubscribe status and account quota, then send an **owner-only test**. Test every website link, reply routing, images, layout and unsubscribe in Gmail and Outlook before manually approving the weekly real send.

## 5. Send from Sanity Studio

Apply `supabase/migrations/20261202000000_create_newsletter_campaigns.sql`. Configure `STUDIO_NEWSLETTER_OWNER_ID` with your Sanity user ID. If this is unset, open **MishBaby Picks** in Studio to see your own ID. Set `STUDIO_NEWSLETTER_TEST_EMAIL` to your test inbox, then redeploy. The Resend API key must allow broadcast creation and sending as well as the existing contact operations.

In **Studio → MishBaby Picks**, save the issue, preview it, and send yourself a test. Then review recipients and send to **MishBaby Updates**. Changing the rendered content requires another test. The review checks synced consent for each active recipient. Use the reconciliation command above to resolve discrepancies before trying again.

Under **Start from a template**, choose **Latest additions** for the newest published products or **Random picks** for a fresh sample. Each template fills an editable draft with up to six products from the current catalog. Review and save the draft before sending your inbox test.

If a broadcast’s status is uncertain, use **Refresh status** and inspect the corresponding broadcast in Resend. If no ID is displayed, locate its Resend draft by the issue ID in the broadcast name. A queued or sent broadcast must never be duplicated for recovery. For a stuck issue, first confirm in Resend whether it sent before deciding whether to start a replacement issue.

## 6. Launch verification

Run focused tests, lint, TypeScript, and production build. Before flipping the launch switch, smoke-test on production with owner-controlled addresses only:

`npm run test:newsletter` runs the request/synchronization suite. The optional SQL lifecycle suite uses an isolated PGlite engine when `PGLITE_MODULE_PATH` points to its module URL; install that test tool in a temporary directory, not as a production dependency. These tests execute the migration except the Supabase-only pg_cron scheduling statements. Check cron separately in Supabase after applying the migration.

The optional form-layout test runs when `PLAYWRIGHT_MODULE_PATH` points to a temporary Playwright installation and Microsoft Edge is available. It uses the actual signup component markup and built CSS at 320, 375 and 1200px in both themes. These optional test tools are not added to production dependencies.

- Homepage/footer at 320/375px and desktop in light/dark modes; checkbox starts unchecked, keyboard focus works.
- Valid confirmation, 24-hour expiry, replay, old replaced link, scanner GET without activation, duplicate requests, malformed and cross-origin requests, honeypot, visitor limit and per-email cooldown.
- Failed confirmation send and contact sync: no active contact or false sync success; safe retry/reconciliation.
- Same email public/account opt-in, withdrawal from either channel, fresh resubscription, delayed/replayed signed webhook, invalid webhook signature, hard bounce/complaint, account deletion.
- Confirmation landing page: uncached, noindex, no Umami script or third-party tracking request; token/email absent from logs and bundles; no token in HTTP query parameters.
- Database browser access denied; pg_cron retention works; inspect pending and consent records privately in Supabase, never in public browser APIs.

Deploy, enable signup, then repeat an owner-only smoke test. First real newsletter remains a separate manual owner approval. DNS verification, migration application, Gmail/Outlook rendering, provider deliveries and live Vercel behavior cannot be certified by local tests alone.
