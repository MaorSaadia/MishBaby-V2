import { createClient } from "next-sanity";
import { randomUUID } from "node:crypto";
import { sanityDataset, sanityProjectId } from "@/sanity/env";
import { isNewsletterSameOrigin, readNewsletterJson } from "@/lib/newsletter-validation";
import { asSavedIssue, campaignStatus, createNewsletterTemplate, getNewsletterCatalog, isIssueId, issueDocumentId, issueType, NewsletterError, readIssue, runNewsletterAction } from "@/lib/studio-newsletter";
import type { NewsletterIssue } from "@/lib/studio-newsletter-types";

export const runtime = "nodejs";
export const maxDuration = 60;

type Draft = NewsletterIssue & { _id: string; _rev: string; _type: string };

function reply(value: object, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isNewsletterSameOrigin(request)) return reply({ error: "Invalid request origin." }, 403);
  if (!sanityProjectId) return reply({ error: "Studio is unavailable." }, 503);
  const authorization = request.headers.get("authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!token) return reply({ error: "Sign in to Studio to continue." }, 401);
  const client = createClient({ projectId: sanityProjectId, dataset: sanityDataset, apiVersion: "2026-08-16", useCdn: false, perspective: "raw", token });
  let userId: string;
  try { userId = (await client.users.getById("me")).id; }
  catch { return reply({ error: "Your Studio session could not be verified." }, 401); }
  const ownerId = process.env.STUDIO_NEWSLETTER_OWNER_ID?.trim();
  if (!ownerId) return reply({ error: `Newsletter owner access has not been configured. Your Sanity user ID is ${userId}.` }, 503);
  if (userId !== ownerId) return reply({ error: "This tool is available to the newsletter owner." }, 403);
  let body: Record<string, unknown>;
  try { body = await readNewsletterJson(request, 20000); }
  catch { return reply({ error: "Invalid newsletter request." }, 400); }
  try {
    const { action, id, revision } = body;
    if (action === "catalog") {
      const [catalog, drafts] = await Promise.all([
        getNewsletterCatalog(),
        client.fetch<{ id: string; subject: string }[]>(`*[_type == $type && _id in path("drafts.newsletterIssue.**")] | order(_updatedAt desc) {"id": _id, subject}`, { type: issueType }, { cache: "no-store" }),
      ]);
      return reply({ catalog, drafts: drafts.map((draft) => ({ ...draft, id: draft.id.slice(issueDocumentId("").length) })) });
    }
    if (action === "template") {
      const { template } = body;
      if (template !== "latest" && template !== "random") return reply({ error: "Choose a newsletter template." }, 400);
      return reply(await createNewsletterTemplate(template));
    }
    if (action === "save" && id == null) {
      const document = await client.create({ _id: issueDocumentId(randomUUID()), _type: issueType, ...readIssue(body) });
      return reply({ issue: asSavedIssue(document) });
    }
    if (!isIssueId(id)) return reply({ error: "Save or select an issue first." }, 400);
    const document = await client.fetch<Draft | null>(`*[_id == $id][0]`, { id: issueDocumentId(id) }, { cache: "no-store" });
    if (!document || document._type !== issueType) return reply({ error: "Issue not found." }, 404);
    const issue = asSavedIssue(document);
    if (action === "load") return reply({ issue, state: (await campaignStatus(id))?.state ?? "draft" });
    if (action === "status") return reply(await runNewsletterAction(action, issue, null));
    if (issue.revision !== revision) return reply({ error: "This issue changed in another session. Reopen it before continuing." }, 409);
    if (action === "save") {
      const state = (await campaignStatus(id))?.state ?? "draft";
      if (state !== "draft") return reply({ error: "This issue is locked. Duplicate it to make changes." }, 409);
      const updated = await client.patch(document._id).ifRevisionId(issue.revision).set(readIssue(body)).commit();
      return reply({ issue: asSavedIssue(updated) });
    }
    if (typeof action !== "string" || !["preview", "test", "review", "send"].includes(action)) return reply({ error: "Unknown newsletter action." }, 400);
    return reply(await runNewsletterAction(action, issue, body.reviewId, async () => {
      const latest = await client.fetch<string | null>(`*[_id == $id][0]._rev`, { id: document._id }, { cache: "no-store" });
      if (latest !== issue.revision) throw new NewsletterError("The draft changed while preparing the broadcast. Reopen it before sending.", 409);
    }));
  } catch (error) {
    if (error instanceof NewsletterError) return reply({ error: error.message }, error.status);
    if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 409) return reply({ error: "The draft changed in another session. Reopen it before saving." }, 409);
    return reply({ error: "The newsletter service could not complete this request. Check Studio and provider configuration." }, 503);
  }
}
