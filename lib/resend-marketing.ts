import "server-only";
import { Resend } from "resend";
import type { MarketingConsentStatus } from "./marketing-consent";
import { createSupabaseAdminClient } from "./supabase/admin";
import { synchronizeNewsletterContact } from "./newsletter-sync.mjs";

function config() {
  const apiKey = process.env.RESEND_MARKETING_API_KEY?.trim();
  const segmentId = process.env.RESEND_MARKETING_SEGMENT_ID?.trim();
  return apiKey && segmentId ? { apiKey, segmentId } : null;
}
export function isResendMarketingSyncEnabled() { return Boolean(config()); }
export function getResendWebhookClient() {
  const key = process.env.RESEND_MARKETING_API_KEY?.trim();
  return key ? new Resend(key) : null;
}
export async function deleteResendMarketingContact(email: string) {
  const resend = getResendWebhookClient();
  if (!resend) {
    // Do not report provider cleanup success if a contact may exist but credentials vanished.
    try {
      const admin = createSupabaseAdminClient();
      const normalized = email.trim().toLowerCase();
      const { data: shared, error } = await admin.from("newsletter_subscribers").select("email").eq("email", normalized).maybeSingle();
      const { data: legacy, error: legacyError } = await admin.from("marketing_contact_sync").select("user_id").eq("email", normalized).maybeSingle();
      return { ok: !error && !legacyError && !shared && !legacy };
    } catch { return { ok: false }; }
  }
  try {
    const normalized = email.trim().toLowerCase();
    const { data, error } = await resend.contacts.get({ email: normalized });
    if (error && error.name !== "not_found") return { ok: false };
    if (!data) return { ok: true };
    const result = await resend.contacts.remove({ email: normalized });
    return { ok: !result.error };
  } catch { return { ok: false }; }
}
export async function getMarketingContactSync(userId: string) {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.from("newsletter_subscribers")
    .select("sync_status, status, synced_at").eq("user_id", userId).maybeSingle();
  return {
    status: data?.sync_status as "pending" | "synced" | "failed" | undefined,
    desiredStatus: data?.status as MarketingConsentStatus | undefined,
    syncedAt: data?.synced_at as string | undefined, error: Boolean(error),
  };
}
export async function syncNewsletterContact(email: string) {
  const settings = config();
  if (!settings) return { ok: false, reason: "not_configured" };
  return synchronizeNewsletterContact(createSupabaseAdminClient(), new Resend(settings.apiKey), settings.segmentId, email.trim().toLowerCase());
}
export async function syncResendMarketingContact(userId: string, email: string, desiredStatus: MarketingConsentStatus) {
  // The saved preference is authoritative, not a potentially stale caller argument.
  void desiredStatus;
  const admin = createSupabaseAdminClient();
  const normalized = email.trim().toLowerCase();
  const { error } = await admin.from("newsletter_subscribers").update({ user_id: userId }).eq("email", normalized);
  if (error) return { ok: false, reason: "queue_failed" };
  return syncNewsletterContact(normalized);
}
