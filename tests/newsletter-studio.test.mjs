import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createElement } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactEmail from "react-email";

const source = await readFile(new URL("../lib/studio-newsletter.ts", import.meta.url), "utf8");
const script = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const issue = { id: randomUUID(), revision: "rev1", subject: "Little finds", previewText: "Weekly picks", intro: "Hello", products: [{ id: "bowl", note: "Snack time" }], guideId: "" };
const recipient = "subscriber@example.test";
const unsub = "{{{RESEND_UNSUBSCRIBE_URL}}}";

async function fixture(products) {
  let row;
  let active = [recipient];
  let revoked = false;
  let syncedConsent = true;
  let eligibleCount = 1;
  let timeout = false;
  let providerStatus = "draft";
  const events = [];
  const catalog = { products: products ?? [{ id: "bowl", name: "Bowl", slug: "bowl", image: "https://cdn.sanity.io/images/test/bowl.jpg" }], guides: [] };
  function table(name) {
    let operation;
    let values;
    let head = false;
    let subscriberStatus;
    const matches = [];
    function execute() {
      if (name === "newsletter_subscribers" && head) return { count: subscriberStatus === "subscribed" ? eligibleCount : Number(revoked), error: null };
      if (operation === "upsert") {
        row ??= { ...values, state: "draft" };
        return { error: null };
      }
      if (!row || !matches.every((match) => match(row))) return { data: null, error: null };
      if (operation === "update") Object.assign(row, values);
      return { data: { ...row }, error: null };
    }
    return {
      select(_columns, options) { head = Boolean(options?.head); return this; },
      update(next) { operation = "update"; values = next; return this; },
      upsert(next) { operation = "upsert"; values = next; return this; },
      eq(key, value) { if (key === "status") subscriberStatus = value; matches.push((item) => item[key] === value); return this; },
      neq(key, value) { matches.push((item) => item[key] !== value); return this; },
      in(key, list) { matches.push((item) => list.includes(item[key])); return this; },
      maybeSingle() { return Promise.resolve(execute()); },
      then(resolve) { return Promise.resolve(execute()).then(resolve); },
    };
  }
  const resend = {
    contacts: { list: async () => ({ data: { data: active.map((email) => ({ id: email, email, unsubscribed: false })), has_more: false } }) },
    emails: { send: async (email) => { events.push({ test: email }); return { data: { id: "test" } }; } },
    broadcasts: {
      create: async (draft) => { events.push({ draft }); return { data: { id: "broadcast" } }; },
      send: async (id) => {
        assert.equal(row.broadcast_id, id);
        events.push({ send: id }); providerStatus = "queued";
        if (timeout) throw new Error("Connection timeout");
        return { data: { id } };
      },
      get: async () => ({ data: { status: providerStatus } }),
    },
  };
  const ctx = createContext({ process: { env: {
    RESEND_NEWSLETTER_FROM: "MishBaby <hello@updates.mishbaby.com>", RESEND_REPLY_TO: "replies@example.test",
    RESEND_MARKETING_SEGMENT_ID: "updates", STUDIO_NEWSLETTER_TEST_EMAIL: "owner@example.test",
  } } });
  const stubs = {
    "server-only": {}, "node:crypto": { createHash, randomUUID, randomInt: (_min, max) => max - 1 }, react: { createElement: (_component, props) => props },
    "react-email": { render: async ({ issue: content }) => `<p>${content.intro}</p><a href="${unsub}">Unsubscribe</a>` },
    "@/emails/mishbaby-picks": { MishBabyPicks: () => null, broadcastUnsubscribeUrl: unsub },
    "@/sanity/lib/client": { sanityClient: { fetch: async () => catalog } },
    "./supabase/admin": { createSupabaseAdminClient: () => ({ from: table, rpc: async () => ({ data: syncedConsent }) }) },
    "./resend-marketing": { getResendWebhookClient: () => resend },
    "./newsletter-validation": { normalizeNewsletterEmail: (email) => typeof email === "string" ? email : null },
  };
  const serviceModule = new SourceTextModule(script, { context: ctx });
  await serviceModule.link((name) => new SyntheticModule(Object.keys(stubs[name]), function () {
    for (const [key, value] of Object.entries(stubs[name])) this.setExport(key, value);
  }, { context: ctx }));
  await serviceModule.evaluate();
  return {
    run: serviceModule.namespace.runNewsletterAction, template: serviceModule.namespace.createNewsletterTemplate, events,
    setActive: (value) => { active = value; },
    setEligibleCount: (value) => { eligibleCount = value; },
    withdraw: () => { revoked = true; },
    setTimeout: () => { timeout = true; },
    removeConsent: () => { syncedConsent = false; },
  };
}

test("newsletter templates fill drafts using the latest six or six distinct sampled products", async () => {
  const products = Array.from({ length: 8 }, (_, i) => ({
    id: `pick-${i}`, createdAt: `2026-12-0${i + 1}T00:00:00Z`,
    image: "https://cdn.sanity.io/images/test/product.jpg", summary: "Published product summary",
  }));
  const { template, events } = await fixture(products);
  const latest = (await template("latest")).issue;
  assert.equal(JSON.stringify(latest.products.map(({ id }) => id)), JSON.stringify([7, 6, 5, 4, 3, 2].map((i) => `pick-${i}`)));
  assert.equal(latest.products[0].note, products[0].summary);
  const random = (await template("random")).issue;
  assert.equal(new Set(random.products.map(({ id }) => id)).size, 6);
  assert.notEqual(JSON.stringify(random.products), JSON.stringify(latest.products));
  assert.equal(events.length, 0);
});

test("templates use fewer available products and handle an empty catalog", async () => {
  const product = { id: "only", createdAt: "2026-12-01T00:00:00Z", image: "https://cdn.sanity.io/images/test/product.jpg", summary: "{{{Do not render this as a variable}}}" };
  const invalidImage = { ...product, id: "invalid", image: "" };
  for (const mode of ["latest", "random"]) {
    const { template } = await fixture([product, invalidImage]);
    const { issue: draft } = await template(mode);
    assert.equal(draft.products.length, 1);
    assert.equal(draft.products[0].id, "only");
    assert.equal(draft.products[0].note, "");
  }
  await assert.rejects((await fixture([])).template("latest"), /no published products/);
});

test("Studio preview, test and review work without mailing address configuration", async () => {
  const { run, events } = await fixture();
  assert.doesNotMatch((await run("preview", issue)).html, /RESEND_UNSUBSCRIBE_URL/);
  await assert.rejects(run("review", issue), /Send a test/);
  await run("test", issue);
  assert.equal(events[0].test.to, "owner@example.test");
  await assert.rejects(run("review", { ...issue, intro: "Changed" }), /Send a test/);
  await assert.rejects(run("preview", { ...issue, products: [{ id: "unpublished", note: "" }] }), /published products/);
  const review = await run("review", issue);
  assert.equal(review.count, 1);
  assert.equal(events.length, 1);
});

test("Studio blocks an empty, changed or unsynced audience", async () => {
  const model = await fixture();
  await model.run("test", issue);
  model.setActive([]);
  await assert.rejects(model.run("review", issue), /no active recipients/);
  model.setActive([recipient]);
  model.setEligibleCount(2);
  await assert.rejects(model.run("review", issue), /missing from the Resend segment/);
  model.setEligibleCount(1);
  const review = await model.run("review", issue);
  model.setActive(["different@example.test"]);
  await assert.rejects(model.run("send", issue, review.reviewId), /recipient list changed/);
  model.removeConsent();
  await assert.rejects(model.run("review", issue), /lack synced consent/);
  model.withdraw();
  await assert.rejects(model.run("review", issue), /pending withdrawals/);
  assert.equal(model.events.length, 1);
});

test("concurrent sends only reach Resend once and an ambiguous send is reconciled by ID", async () => {
  const model = await fixture();
  await model.run("test", issue);
  const review = await model.run("review", issue);
  model.setTimeout();
  await Promise.allSettled([model.run("send", issue, review.reviewId), model.run("send", issue, review.reviewId)]);
  assert.equal(model.events.filter(({ draft }) => draft).length, 1);
  assert.equal(model.events.filter(({ send }) => send).length, 1);
  assert.match(model.events.find(({ draft }) => draft).draft.html, /RESEND_UNSUBSCRIBE_URL/);
  assert.equal((await model.run("status", issue)).state, "accepted");
  await assert.rejects(model.run("send", issue, review.reviewId), /in progress or recorded/);
});

test("React Email renders six ordered products and treats editorial text as text", async () => {
  const jsx = await readFile(new URL("../emails/mishbaby-picks.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(jsx, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } });
  const context = createContext({});
  const template = new SourceTextModule(outputText, { context });
  await template.link((name) => {
    const entries = Object.entries(name === "react-email" ? reactEmail : jsxRuntime);
    return new SyntheticModule(entries.map(([key]) => key), function () {
      for (const [key, value] of entries) this.setExport(key, value);
    }, { context });
  });
  await template.evaluate();
  const products = Array.from({ length: 6 }, (_, i) => ({ id: `item-${i}`, name: `Baby pick ${i}`, slug: `product-${i}`, image: "https://cdn.sanity.io/images/test/bowl.jpg" }));
  const html = await reactEmail.render(createElement(template.namespace.MishBabyPicks, {
    issue: { ...issue, intro: "<script>test</script>", products: products.map(({ id }) => ({ id, note: "Hello" })) },
    catalog: { products, guides: [] },
  }));
  assert.match(html, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.doesNotMatch(html, /From the guides/);
  for (let i = 1; i < products.length; i++) assert.ok(html.indexOf(`/product-${i - 1}`) < html.indexOf(`/product-${i}`));
  assert.ok(html.includes(`href="${unsub}"`));
  const oneProduct = createElement(template.namespace.MishBabyPicks, {
    issue: { ...issue, products: [{ id: products[0].id, note: "Hello" }], guideId: "checklist" },
    catalog: { products, guides: [{ id: "checklist", slug: "newborn-checklist", title: "Newborn Checklist", description: "Getting started" }] },
  });
  const withGuide = await reactEmail.render(oneProduct);
  assert.match(withGuide, /href="https:\/\/www\.mishbaby\.com\/guides\/newborn-checklist"/);
  assert.doesNotMatch(withGuide, /\/product-1/);
  assert.equal(await reactEmail.render(oneProduct), withGuide);
});

test("Studio checks session and owner before reaching catalog or send operations", async () => {
  const routeSource = await readFile(new URL("../app/api/studio/newsletter/route.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(routeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  const context = createContext({ Response, process: { env: { STUDIO_NEWSLETTER_OWNER_ID: "owner" } } });
  let catalogRequests = 0;
  const dependencies = {
    "next-sanity": { createClient: ({ token }) => ({
      users: { getById: async () => { if (token === "invalid") throw new Error("Invalid session"); return { id: token }; } },
      fetch: async () => [],
    }) },
    "node:crypto": { randomUUID },
    "@/sanity/env": { sanityDataset: "production", sanityProjectId: "test" },
    "@/lib/newsletter-validation": { isNewsletterSameOrigin: (request) => request.headers.get("origin") === "https://www.mishbaby.com", readNewsletterJson: (request) => request.json() },
    "@/lib/studio-newsletter": {
      asSavedIssue: null, campaignStatus: null, isIssueId: null, issueType: "test", readIssue: null, runNewsletterAction: null,
      createNewsletterTemplate: async () => ({ issue }),
      issueDocumentId: (id) => `drafts.newsletterIssue.${id}`, NewsletterError: Error,
      getNewsletterCatalog: async () => { catalogRequests++; return { products: [], guides: [] }; },
    },
  };
  const route = new SourceTextModule(outputText, { context });
  await route.link((name) => new SyntheticModule(Object.keys(dependencies[name]), function () {
    for (const [key, value] of Object.entries(dependencies[name])) this.setExport(key, value);
  }, { context }));
  await route.evaluate();
  for (const [token, origin, status] of [["", "https://www.mishbaby.com", 401], ["invalid", "https://www.mishbaby.com", 401], ["editor", "https://www.mishbaby.com", 403], ["owner", "https://elsewhere.test", 403], ["owner", "https://www.mishbaby.com", 200]]) {
    const request = new Request("https://www.mishbaby.com/api/studio/newsletter", {
      method: "POST", headers: { origin, authorization: token ? `Bearer ${token}` : "" }, body: '{"action":"catalog"}',
    });
    assert.equal((await route.namespace.POST(request)).status, status);
  }
  assert.equal(catalogRequests, 1);
});
