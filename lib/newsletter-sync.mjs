import { randomUUID } from "node:crypto";
/** Shared by the server and maintenance script. Never sends emails. */
export async function synchronizeNewsletterContact(admin, resend, segmentId, email) {
  const { data: claimed, error: claimError } = await admin.rpc("newsletter_claim_sync", { p_email: email });
  if (claimError || !claimed?.[0]) return { ok: false, reason: "pending" };
  const subscriber = claimed[0];
  const version = subscriber.consent_version;
  let ok = false;
  let code = "provider_unavailable";
  try {
    const { data: contact, error: lookupError } = await resend.contacts.get({ email });
    if (lookupError && lookupError.name !== "not_found") throw new Error("Provider unavailable");
    if (subscriber.status === "subscribed") {
      const { data: suppression, error: suppressionError } = await resend.suppressions.get(email);
      if (suppressionError && suppressionError.name !== "not_found") throw new Error("Provider unavailable");
      if (subscriber.provider_suppressed || suppression || (contact?.unsubscribed && !subscriber.allow_resubscribe)) {
        await admin.rpc("newsletter_provider_withdrawal", {
          p_id: `sync/${randomUUID()}`, p_type: "contact.updated", p_email: email,
          p_at: new Date().toISOString(), p_suppressed: Boolean(suppression || subscriber.provider_suppressed),
        });
        code = "provider_suppressed";
        return { ok: false, reason: code };
      }
      if (contact) {
        if (contact.unsubscribed) {
          const result = await resend.contacts.update({ email, unsubscribed: false });
          if (result.error) throw new Error("Provider unavailable");
        }
        const { data: segments, error } = await resend.contacts.segments.list({ email });
        if (error) throw new Error("Provider unavailable");
        if (!segments?.data.some((segment) => segment.id === segmentId)) {
          const result = await resend.contacts.segments.add({ email, segmentId });
          if (result.error) throw new Error("Provider unavailable");
        }
      } else {
        const result = await resend.contacts.create({ email, unsubscribed: false, segments: [{ id: segmentId }] });
        if (result.error) throw new Error("Provider unavailable");
      }
    } else if (contact) {
      const result = await resend.contacts.update({ email, unsubscribed: true });
      if (result.error) throw new Error("Provider unavailable");
    }
    const { data: current, error: stateError } = await admin.from("newsletter_subscribers")
      .select("consent_version, status").eq("email", email).maybeSingle();
    if (stateError) throw new Error("State unavailable");
    if (!current || current.consent_version !== version) {
      if (!current) await resend.contacts.remove({ email });
      else if (current.status === "unsubscribed") await resend.contacts.update({ email, unsubscribed: true });
      code = "consent_changed";
      return { ok: false, reason: code };
    }
    const now = new Date().toISOString();
    const { data: saved, error } = await admin.from("newsletter_subscribers").update({
      sync_status: "synced", synced_at: now, last_error_code: null, allow_resubscribe: false,
    }).eq("email", email).eq("consent_version", version).select("email");
    if (error || !saved?.length) throw new Error("State unavailable");
    ok = true;
    return { ok: true };
  } catch {
    return { ok: false, reason: code };
  } finally {
    if (!ok) await admin.from("newsletter_subscribers").update({ sync_status: "failed", last_error_code: code })
      .eq("email", email).eq("consent_version", version);
    await admin.from("newsletter_subscribers").update({ sync_lease_until: null, sync_claim_id: null })
      .eq("email", email).eq("sync_claim_id", subscriber.sync_claim_id);
  }
}
