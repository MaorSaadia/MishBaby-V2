import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { Resend } from "resend";
import { siteConfig } from "./site";
import { createSupabaseAdminClient } from "./supabase/admin";
import { newsletterPolicyVersion } from "./newsletter-validation";

export function newsletterIsEnabled() {
  const replyTo = process.env.RESEND_REPLY_TO?.trim();
  const sender = process.env.RESEND_CONFIRMATION_FROM?.trim();
  const siteReady = process.env.NODE_ENV !== "production" || /^https:\/\/(www\.)?mishbaby\.com$/.test(siteConfig.url);
  return process.env.NEWSLETTER_SIGNUP_ENABLED === "true" && Boolean(
    process.env.RESEND_MARKETING_API_KEY && process.env.RESEND_MARKETING_SEGMENT_ID &&
    sender === "MishBaby <confirm@notify.mishbaby.com>" && replyTo && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(replyTo) &&
    (process.env.NEWSLETTER_RATE_LIMIT_SECRET?.trim().length ?? 0) >= 32 && process.env.SUPABASE_SECRET_KEY && siteReady,
  );
}

export function hashNewsletterToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function requestNewsletterConfirmation(request: Request, email: string) {
  const secret = process.env.NEWSLETTER_RATE_LIMIT_SECRET?.trim();
  if (!newsletterIsEnabled() || !secret || secret.length < 32) throw new Error("Newsletter unavailable");
  // Vercel overwrites this header. Never trust arbitrary X-Forwarded-For on other hosts.
  const visitor = process.env.VERCEL === "1"
    ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown"
    : "local";
  const visitorHash = createHmac("sha256", secret).update(`newsletter:${visitor}`).digest("hex");
  const token = randomBytes(32).toString("base64url");
  const admin = createSupabaseAdminClient();
  const { data: send, error } = await admin.rpc("newsletter_prepare_subscription", {
    p_email: email, p_email_hash: createHmac("sha256", secret).update(`newsletter-email:${email}`).digest("hex"),
    p_visitor: visitorHash, p_token: hashNewsletterToken(token), p_policy: newsletterPolicyVersion,
  });
  if (error) throw new Error("Newsletter unavailable");
  if (!send) return;
  // Put the secret in a fragment: it never enters HTTP URLs, access logs or referrers.
  const url = `${siteConfig.url}/newsletter/confirm#token=${token}`;
  const resend = new Resend(process.env.RESEND_MARKETING_API_KEY);
  const result = await resend.emails.send({
    from: process.env.RESEND_CONFIRMATION_FROM!.trim(),
    replyTo: process.env.RESEND_REPLY_TO!.trim(),
    to: email,
    subject: "Confirm your MishBaby Picks subscription",
    text: `You requested weekly MishBaby Picks: three curated products and one helpful guide. Confirm your subscription: ${url}\n\nThis link expires in 24 hours. Opening it does not subscribe you; press the confirmation button on the page. If you did not request this email, ignore it. No subscription will be created.\n\nWeekly newsletters measure opens and clicks. Unsubscribe anytime. Privacy: ${siteConfig.url}/privacy`,
    html: `<div style="background:#effafd;padding:28px;font-family:Arial,sans-serif;color:#063f5b"><div style="max-width:520px;margin:auto;background:white;border-radius:20px;padding:28px"><h1 style="font-size:26px">MishBaby Picks</h1><p>A little inspiration, once a week: three curated products and one helpful guide.</p><p>Confirm that you want to receive our weekly newsletter.</p><a href="${url}" style="display:inline-block;background:#007e9c;color:white;padding:14px 22px;border-radius:24px;text-decoration:none">Review and confirm subscription</a><p style="font-size:13px;line-height:1.6">The link expires in 24 hours. Opening it does not subscribe you. If you didn’t request this, simply ignore this email.</p><p style="font-size:13px;line-height:1.6">Newsletters measure opens and clicks. Unsubscribe anytime. <a href="${siteConfig.url}/privacy">Privacy Policy</a></p></div></div>`,
  }, { idempotencyKey: `newsletter-confirmation/${hashNewsletterToken(token)}` });
  if (result.error || !result.data) {
    // Keep cooldowns, but invalidate links for failed sends. No PII/error payload logs.
    await admin.from("newsletter_pending").update({ expires_at: new Date().toISOString() }).eq("token_hash", hashNewsletterToken(token));
    throw new Error("Newsletter unavailable");
  }
}
