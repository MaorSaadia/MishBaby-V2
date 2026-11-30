import { newsletterIsEnabled, requestNewsletterConfirmation } from "@/lib/newsletter";
import { isNewsletterSameOrigin, newsletterGenericMessage, normalizeNewsletterEmail, readNewsletterJson } from "@/lib/newsletter-validation";

export const runtime = "nodejs";
function reply(message: string, status = 200) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request) {
  if (!isNewsletterSameOrigin(request)) return reply("Invalid request.", 403);
  let body: Record<string, unknown>;
  try { body = await readNewsletterJson(request, 2048); } catch { return reply("Invalid request.", 400); }
  if (typeof body.website !== "string" || body.website.length > 0) return reply(newsletterGenericMessage);
  const email = normalizeNewsletterEmail(body.email);
  if (!email || body.consent !== true) return reply("Enter a valid email and agree to receive MishBaby Picks.", 400);
  if (!newsletterIsEnabled()) return reply("Newsletter signup is temporarily unavailable. Please try again later.", 503);
  try {
    await requestNewsletterConfirmation(request, email);
    return reply(newsletterGenericMessage);
  } catch {
    // Valid addresses always receive the same response even when the provider fails.
    return reply(newsletterGenericMessage);
  }
}
