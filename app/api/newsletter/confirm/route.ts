import { hashNewsletterToken } from "@/lib/newsletter";
import { isNewsletterSameOrigin, validNewsletterToken, readNewsletterJson } from "@/lib/newsletter-validation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { syncNewsletterContact } from "@/lib/resend-marketing";

export const runtime = "nodejs";
function reply(message: string, status = 200) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request) {
  if (!isNewsletterSameOrigin(request)) return reply("Invalid request.", 403);
  let body: Record<string, unknown>;
  try { body = await readNewsletterJson(request, 512); } catch { return reply("Invalid request.", 400); }
  if (!validNewsletterToken(body.token)) return reply("Invalid confirmation link.", 400);
  try {
    const admin = createSupabaseAdminClient();
    const { data: email, error } = await admin.rpc("newsletter_confirm_subscription", { p_token: hashNewsletterToken(body.token) });
    if (error) return reply("Confirmation is temporarily unavailable. Please try again.", 503);
    if (!email) return reply("This link has expired or was already used. Request a new link using the signup form.", 400);
    // Consent is already committed. A failed provider sync remains retryable.
    try { await syncNewsletterContact(email); } catch { /* No visitor-facing provider errors. */ }
    return reply("Your subscription is confirmed. Thank you for joining MishBaby Picks!");
  } catch {
    return reply("Confirmation is temporarily unavailable. Please try again.", 503);
  }
}
