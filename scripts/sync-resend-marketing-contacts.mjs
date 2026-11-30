import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { synchronizeNewsletterContact } from "../lib/newsletter-sync.mjs";

const apply = process.argv.includes("--apply");
const required = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "RESEND_MARKETING_API_KEY", "RESEND_MARKETING_SEGMENT_ID"];
if (required.some((name) => !process.env[name]?.trim())) throw new Error("Marketing synchronization is not configured. See NEWSLETTER_SETUP.md.");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } });
const resend = new Resend(process.env.RESEND_MARKETING_API_KEY);
let count = 0, synced = 0, pending = 0;
// Keyset pagination remains stable when synchronization changes status.
let after = "";
for (;;) {
  const { data, error } = await admin.from("newsletter_subscribers").select("email, status, provider_suppressed")
    .gt("email", after).order("email").limit(500);
  if (error) throw new Error("Subscriber lookup unavailable. Check the newsletter migration.");
  for (const row of data) {
    count++;
    if (apply) {
      const result = await synchronizeNewsletterContact(admin, resend, process.env.RESEND_MARKETING_SEGMENT_ID, row.email);
      if (result.ok) synced++; else pending++;
      // Respect Resend's API throughput. No email addresses or provider payloads in output.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (data.length < 500) break;
  after = data.at(-1).email;
}
console.log(apply ? `Checked ${count} contacts; ${synced} synchronized; ${pending} pending. No emails sent.` :
  `Dry run: ${count} email-based preferences (public and account). No contacts changed or emails sent. Use --apply to reconcile.`);
if (apply && pending > 0) process.exitCode = 1;
