import type { WebhookEventPayload } from "resend";
import { getResendWebhookClient } from "@/lib/resend-marketing";
import { normalizeNewsletterEmail, readNewsletterText } from "@/lib/newsletter-validation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  const resend = getResendWebhookClient();
  if (!secret || !resend) return new Response("Webhook unavailable", { status: 503 });
  const id = request.headers.get("svix-id");
  const timestamp = request.headers.get("svix-timestamp");
  const signature = request.headers.get("svix-signature");
  if (!id || id.length > 190 || !timestamp || !signature) return new Response("Invalid webhook", { status: 400 });
  let event: WebhookEventPayload;
  try {
    event = resend.webhooks.verify({ payload: await readNewsletterText(request, 65536), headers: { id, timestamp, signature }, webhookSecret: secret });
  } catch { return new Response("Invalid webhook", { status: 400 }); }
  if (!event || !event.data || typeof event.data !== "object") return new Response("Invalid webhook", { status: 400 });
  let emails: string[] = [];
  let suppressed = false;
  if (event.type === "contact.deleted" || (event.type === "contact.updated" && event.data.unsubscribed === true)) {
    emails = [event.data.email];
  } else if (event.type === "email.complained" || event.type === "email.suppressed" ||
    (event.type === "email.bounced" && event.data.bounce?.type === "Permanent")) {
    emails = event.data.to; suppressed = true;
  } else if (event.type === "suppression.added") {
    emails = [event.data.email]; suppressed = true;
  } else return Response.json({ received: true });
  const occurredAt = new Date(event.created_at);
  if (!Number.isFinite(occurredAt.getTime()) || !Array.isArray(emails) || !emails.length || emails.length > 100) return new Response("Invalid webhook", { status: 400 });
  try {
    const admin = createSupabaseAdminClient();
    for (const [index, value] of emails.entries()) {
      const email = normalizeNewsletterEmail(value);
      if (!email) return new Response("Invalid webhook", { status: 400 });
      const { error } = await admin.rpc("newsletter_provider_withdrawal", {
        p_id: `${id}/${index}`, p_type: event.type, p_email: email, p_at: occurredAt.toISOString(), p_suppressed: suppressed,
      });
      if (error) return new Response("Webhook processing unavailable", { status: 500 });
      // Do not echo provider updates back to Resend (which would generate a webhook loop).
    }
    return Response.json({ received: true });
  } catch { return new Response("Webhook processing unavailable", { status: 500 }); }
}
