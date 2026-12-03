import "server-only";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { createElement } from "react";
import { render } from "react-email";
import type { Resend } from "resend";
import { MishBabyPicks, broadcastUnsubscribeUrl } from "@/emails/mishbaby-picks";
import { sanityClient } from "@/sanity/lib/client";
import { createSupabaseAdminClient } from "./supabase/admin";
import { getResendWebhookClient } from "./resend-marketing";
import { normalizeNewsletterEmail } from "./newsletter-validation";
import type { NewsletterCatalog, NewsletterIssue, NewsletterTemplate, SavedNewsletterIssue } from "./studio-newsletter-types";

export class NewsletterError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const issueType = "mishbabyNewsletterIssue";
export const issueDocumentId = (id: string) => `drafts.newsletterIssue.${id}`;
export const isIssueId = (value: unknown): value is string => typeof value === "string" && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);

function field(value: unknown, limit: number, label: string) {
  if (typeof value !== "string" || value.length > limit) throw new NewsletterError(`${label} must be at most ${limit} characters.`);
  const text = value.trim();
  if (text.includes("{{{") || text.includes("}}}")) throw new NewsletterError(`${label} cannot contain template variables.`);
  return text;
}

export function readIssue(value: Record<string, unknown>): NewsletterIssue {
  if (!Array.isArray(value.products) || value.products.length < 1 || value.products.length > 6) throw new NewsletterError("Choose one to six products.");
  const subject = field(value.subject, 120, "Subject");
  if (/[\r\n]/.test(subject)) throw new NewsletterError("Enter a single-line subject.");
  const products = value.products.map((product: unknown) => {
    if (!product || typeof product !== "object" || !("id" in product) || !("note" in product)) throw new NewsletterError("Check your product selections.");
    return { id: field(product.id, 128, "Product"), note: field(product.note, 500, "Product note") };
  });
  return { subject, previewText: field(value.previewText, 160, "Preview text"), intro: field(value.intro, 2000, "Introduction"), products, guideId: field(value.guideId, 128, "Guide") };
}

type CatalogWithProductDetails = Omit<NewsletterCatalog, "products"> & {
  products: (NewsletterCatalog["products"][number] & { createdAt: string; summary: string })[];
};

const hasNewsletterImage = ({ image }: { image: string }) => /^https:\/\/cdn\.sanity\.io\/images\//.test(image);

export async function getNewsletterCatalog() {
  return sanityClient.fetch<CatalogWithProductDetails>(`{
    "products": *[_type == "product" && defined(name) && defined(slug.current) && defined(category->slug.current) && defined(summary) && defined(image.asset->url)] | order(name asc) {"id": _id, name, "slug": slug.current, "image": image.asset->url, "createdAt": _createdAt, summary},
    "guides": *[_type == "guide" && status == "published" && defined(title) && defined(slug.current) && defined(description) && defined(categoryLabel) && defined(symbol) && defined(colorTheme)] | order(title asc) {"id": _id, title, "slug": slug.current, description}
  }`, {}, { cache: "no-store" });
}

export async function createNewsletterTemplate(template: NewsletterTemplate) {
  const catalog = await getNewsletterCatalog();
  const available = catalog.products.filter(hasNewsletterImage);
  const count = Math.min(6, available.length);
  if (!count) throw new NewsletterError("There are no published products with images to use in a template.", 409);

  if (template === "latest") {
    available.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  } else {
    for (let index = 0; index < count; index++) {
      const chosen = randomInt(index, available.length);
      [available[index], available[chosen]] = [available[chosen], available[index]];
    }
  }

  const issue: NewsletterIssue = {
    subject: template === "latest" ? "MishBaby Picks: The latest finds" : "MishBaby Picks: Discover something new",
    previewText: template === "latest" ? "See the latest additions to the MishBaby catalog." : "A fresh mix of finds from across the MishBaby catalog.",
    intro: template === "latest"
      ? "Here’s what’s new at MishBaby. Take a look at the latest additions and see what fits your family’s routines."
      : "This week’s picks are a mix from across the catalog. Take a look and see if anything catches your eye.",
    products: available.slice(0, count).map(({ id, summary }) => {
      const text = typeof summary === "string" ? summary.trim() : "";
      const note = text.length <= 500 && !text.includes("{{{") && !text.includes("}}}") ? text : "";
      return { id, note };
    }),
    guideId: "",
  };
  return { issue, catalog };
}

export function asSavedIssue(document: Record<string, unknown> & { _id: string; _rev: string }): SavedNewsletterIssue {
  return { ...readIssue(document), id: document._id.slice(issueDocumentId("").length), revision: document._rev };
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const db = () => createSupabaseAdminClient().from("newsletter_campaigns");

export async function campaignStatus(id: string) {
  const { data, error } = await db().select("tested_hash,broadcast_id,broadcast_hash,state,reviewed_hash,reviewed_audience,review_id").eq("issue_id", id).maybeSingle();
  if (error) throw new NewsletterError("Campaign storage is unavailable. Check the Supabase migration.", 503);
  return data;
}

async function initCampaign(id: string) {
  const { error } = await db().upsert({ issue_id: id }, { onConflict: "issue_id", ignoreDuplicates: true });
  if (error) throw new NewsletterError("Campaign storage is unavailable.", 503);
}

function deliveryConfig() {
  const resend = getResendWebhookClient();
  const from = process.env.RESEND_NEWSLETTER_FROM?.trim();
  const replyTo = normalizeNewsletterEmail(process.env.RESEND_REPLY_TO);
  const segmentId = process.env.RESEND_MARKETING_SEGMENT_ID?.trim();
  if (!resend || !segmentId || from !== "MishBaby <hello@updates.mishbaby.com>" || !replyTo) {
    throw new NewsletterError("Configure the Resend newsletter sender, segment and Reply-To inbox.", 503);
  }
  return { resend, from, replyTo, segmentId };
}

export async function renderIssue(issue: NewsletterIssue) {
  const catalog = await getNewsletterCatalog();
  const ids = issue.products.map(({ id }) => id);
  if (!issue.subject || !issue.intro) throw new NewsletterError("Enter a subject and introduction first.");
  if (new Set(ids).size !== ids.length || ids.some((id) => !catalog.products.some((product) => product.id === id && hasNewsletterImage(product)))) {
    throw new NewsletterError("Choose distinct, published products with images.");
  }
  if (issue.guideId && !catalog.guides.some(({ id }) => id === issue.guideId)) throw new NewsletterError("Choose a published guide or remove the guide.");
  const html = await render(createElement(MishBabyPicks, { issue, catalog }));
  return { html, fingerprint: hash({ subject: issue.subject, previewText: issue.previewText, html }) };
}

function previewHtml(html: string) {
  return html.replaceAll(broadcastUnsubscribeUrl, "https://www.mishbaby.com/privacy#newsletter-preview");
}

async function audience(resend: Resend, segmentId: string) {
  const active = new Set<string>();
  let after: string | undefined;
  do {
    const { data, error } = await resend.contacts.list({ segmentId, limit: 100, after });
    if (error || !data) throw new NewsletterError("Resend could not verify the recipient list.", 503);
    for (const contact of data.data) {
      if (contact.unsubscribed) continue;
      const email = normalizeNewsletterEmail(contact.email);
      if (!email || contact.unsubscribed !== false) throw new NewsletterError("Resend returned an invalid recipient record.", 503);
      active.add(email);
    }
    const next = data.has_more ? data.data.at(-1)?.id : undefined;
    if (data.has_more && (!next || next === after)) throw new NewsletterError("Resend returned an incomplete recipient list.", 503);
    after = next;
  } while (after);

  const emails = [...active].sort();
  if (!emails.length) throw new NewsletterError("MishBaby Updates has no active recipients.", 409);
  const admin = createSupabaseAdminClient();
  const { count, error: withdrawalError } = await admin.from("newsletter_subscribers").select("email", { count: "exact", head: true })
    .eq("status", "unsubscribed").neq("sync_status", "synced");
  if (withdrawalError || count === null) throw new NewsletterError("Subscriber consent could not be verified.", 503);
  if (count) throw new NewsletterError("Resolve pending withdrawals in the subscriber sync before sending.", 409);
  for (let index = 0; index < emails.length; index += 50) {
    const batch = emails.slice(index, index + 50);
    const { data, error } = await admin.rpc("newsletter_campaign_has_synced_consent", { p_emails: batch });
    if (error || typeof data !== "boolean") throw new NewsletterError("Subscriber consent could not be verified.", 503);
    if (!data) throw new NewsletterError("Some Resend contacts lack synced consent. Reconcile subscribers before sending.", 409);
  }
  const { count: eligibleCount, error: eligibleError } = await admin.from("newsletter_subscribers").select("email", { count: "exact", head: true })
    .eq("status", "subscribed").eq("provider_suppressed", false);
  if (eligibleError || eligibleCount === null) throw new NewsletterError("Subscriber consent could not be verified.", 503);
  if (eligibleCount !== emails.length) throw new NewsletterError("Some subscribers are missing from the Resend segment. Reconcile subscribers before sending.", 409);
  return { count: emails.length, fingerprint: hash({ segmentId, emails }) };
}

async function updateDraftCampaign(id: string, fields: Record<string, string | null>) {
  const { data, error } = await db().update(fields).eq("issue_id", id).eq("state", "draft").select("issue_id").maybeSingle();
  if (error || !data) throw new NewsletterError("The issue could not be updated. Refresh its status.", 409);
}

export async function runNewsletterAction(action: string, issue: SavedNewsletterIssue, reviewToken: unknown, assertRevision?: () => Promise<void>) {
  if (action === "status") {
    const record = await campaignStatus(issue.id);
    const resend = record?.broadcast_id ? getResendWebhookClient() : null;
    const provider = resend ? await resend.broadcasts.get(record!.broadcast_id) : null;
    const providerStatus = provider?.data?.status ?? null;
    if (providerStatus && ["queued", "sent", "scheduled"].includes(providerStatus) && record?.state !== "accepted") {
      const { error } = await db().update({ state: "accepted" }).eq("issue_id", issue.id).eq("broadcast_id", record!.broadcast_id);
      if (error) throw new NewsletterError("Broadcast status could not be saved. Check Resend.", 503);
      return { state: "accepted", broadcastId: record!.broadcast_id, providerStatus };
    }
    return { state: record?.state ?? "draft", broadcastId: record?.broadcast_id ?? null, providerStatus };
  }
  const rendered = await renderIssue(issue);
  if (action === "preview") return { html: previewHtml(rendered.html) };
  const { resend, from, segmentId, replyTo } = deliveryConfig();
  await initCampaign(issue.id);
  const record = await campaignStatus(issue.id);
  if (record?.state !== "draft") throw new NewsletterError("This issue has a send in progress or recorded. Check its status.", 409);
  if (action === "test") {
    const to = normalizeNewsletterEmail(process.env.STUDIO_NEWSLETTER_TEST_EMAIL);
    if (!to) throw new NewsletterError("Configure the owner’s newsletter test inbox.", 503);
    const { error, data } = await resend.emails.send({ from, to, replyTo, subject: `[Test] ${issue.subject}`, html: previewHtml(rendered.html) });
    if (error || !data) throw new NewsletterError("Resend could not send the test email. Check Resend logs.", 502);
    await updateDraftCampaign(issue.id, { tested_hash: rendered.fingerprint, review_id: null });
    return { tested: true };
  }

  if (record.tested_hash !== rendered.fingerprint) throw new NewsletterError("Send a test of the current issue before reviewing recipients.", 409);
  const recipients = await audience(resend, segmentId);
  if (action === "review") {
    const reviewId = randomUUID();
    await updateDraftCampaign(issue.id, { reviewed_hash: rendered.fingerprint, reviewed_audience: recipients.fingerprint, review_id: reviewId });
    return { reviewId, count: recipients.count, sender: from, subject: issue.subject };
  }
  if (action !== "send" || !isIssueId(reviewToken) || record.review_id !== reviewToken || record.reviewed_hash !== rendered.fingerprint || record.reviewed_audience !== recipients.fingerprint) {
    throw new NewsletterError("The issue or recipient list changed. Review it again before sending.", 409);
  }
  if (record.broadcast_id && record.broadcast_hash !== rendered.fingerprint) throw new NewsletterError("This Resend draft contains a different issue version. Duplicate the issue to start over.", 409);
  const { data: claim, error: claimError } = await db().update({ state: "creating", updated_at: new Date().toISOString() })
    .eq("issue_id", issue.id).eq("state", "draft").eq("review_id", reviewToken).eq("tested_hash", rendered.fingerprint)
    .select("issue_id").maybeSingle();
  if (claimError || !claim) throw new NewsletterError("The issue was already claimed. Refresh its status.", 409);

  let broadcastId: string | null = record.broadcast_id;
  let sendAttempted = false;
  try {
    if (!broadcastId) {
      const draft = await resend.broadcasts.create({ name: `MishBaby Picks ${issue.id}`, segmentId, from, replyTo,
        subject: issue.subject, previewText: issue.previewText, html: rendered.html });
      if (!draft.data || draft.error) {
        if (draft.error?.statusCode && draft.error.statusCode >= 400 && draft.error.statusCode < 500 && draft.error.statusCode !== 408) {
          const { error } = await db().update({ state: "draft", review_id: null }).eq("issue_id", issue.id).eq("state", "creating");
          if (!error) throw new NewsletterError("Resend rejected the broadcast draft. Check Resend logs, then review again.", 502);
        }
        throw new Error("Unknown broadcast creation result");
      }
      broadcastId = draft.data.id;
    } else {
      const { data, error } = await resend.broadcasts.get(broadcastId);
      if (error || !data || data.status !== "draft" || data.segment_id !== segmentId || data.html !== rendered.html ||
        data.subject !== issue.subject || data.from !== from || (data.preview_text ?? "") !== issue.previewText ||
        data.reply_to?.length !== 1 || data.reply_to[0] !== replyTo) {
        throw new Error("The provider draft could not be verified");
      }
    }
    const { data: saved, error: persistError } = await db().update({ broadcast_id: broadcastId, broadcast_hash: rendered.fingerprint })
      .eq("issue_id", issue.id).eq("state", "creating").select("issue_id").maybeSingle();
    if (persistError || !saved) throw new Error("Broadcast could not be persisted");
    // Check again after draft creation, which introduces another network round trip.
    if ((await audience(resend, segmentId)).fingerprint !== recipients.fingerprint) throw new NewsletterError("Recipients changed while preparing the broadcast. Review again.", 409);
    await assertRevision?.();
    const { data: sending, error: startError } = await db().update({ state: "sending" }).eq("issue_id", issue.id)
      .eq("state", "creating").select("issue_id").maybeSingle();
    if (startError || !sending) throw new Error("Send state could not be saved");
    sendAttempted = true;
    const { data, error } = await resend.broadcasts.send(broadcastId);
    if (error?.statusCode === 429) {
      sendAttempted = false;
      throw new NewsletterError("Resend rate-limited the request. Wait briefly, then review and retry the existing draft.", 429);
    }
    if (error || !data) throw new Error("Unknown broadcast send result");
    const { error: saveError } = await db().update({ state: "accepted", updated_at: new Date().toISOString() }).eq("issue_id", issue.id);
    if (saveError) throw new Error("Broadcast result could not be saved");
    return { state: "accepted", broadcastId };
  } catch (error) {
    const state = !sendAttempted && broadcastId ? "draft" : "uncertain";
    await db().update({ state, review_id: null }).eq("issue_id", issue.id).in("state", ["creating", "sending"]);
    if (error instanceof NewsletterError && !sendAttempted) throw error;
    throw new NewsletterError(state === "draft" ? "The broadcast was not submitted. Review it again." : "Resend’s result is uncertain. Refresh the status and check Resend before sending again.", 502);
  }
}
