import "server-only";

import { createServerSupabaseClient } from "./supabase/server";
import { createSupabaseAdminClient } from "./supabase/admin";

export const marketingConsentPolicyVersion = "2026-09-15";
export const marketingConsentSource = "account_preferences";
export const marketingSignupConsentSource = "signup";
export const marketingSignupCookieName = "mishbaby_marketing_signup";
export function isKnownMarketingPolicy(value: unknown) {
  return value === marketingConsentPolicyVersion || value === "2026-08-20";
}

export type MarketingConsentStatus = "subscribed" | "unsubscribed";

export async function getMarketingPreference(userId: string) {
  try {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email || user.id !== userId) return { status: "unsubscribed" as MarketingConsentStatus, error: true };
  const admin = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("marketing_consent_events")
    .select("status, occurred_at, policy_version")
    .eq("user_id", userId)
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: shared, error: sharedError } = await admin.from("newsletter_subscribers")
    .select("status, consent_at, policy_version").eq("email", user.email.trim().toLowerCase()).maybeSingle();

  return {
    status: ((shared?.status ?? data?.status) as MarketingConsentStatus | undefined) ?? "unsubscribed",
    occurredAt: (shared?.consent_at ?? data?.occurred_at) as string | undefined,
    policyVersion: (shared?.policy_version ?? data?.policy_version) as string | undefined,
    error: Boolean(error || sharedError),
  };
  } catch {
    return { status: "unsubscribed" as MarketingConsentStatus, error: true };
  }
}

export async function recordMarketingConsentEvent(userId: string, status: MarketingConsentStatus, source: string, policyVersion = marketingConsentPolicyVersion) {
  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("newsletter_account_consent", {
      p_user: userId, p_status: status, p_source: source, p_policy: policyVersion,
    });
    return { ok: !error && data === true, changed: !error && data === true };
  } catch {
    return { ok: false, changed: false };
  }
}
