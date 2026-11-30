import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { Resend } from "resend";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import test from "node:test";
import { synchronizeNewsletterContact } from "../lib/newsletter-sync.mjs";

const source = async (path) => stripTypeScriptTypes(await readFile(new URL(`../${path}`, import.meta.url), "utf8"));
const validationSource = await source("lib/newsletter-validation.ts");
const validation = await import(`data:text/javascript;base64,${Buffer.from(validationSource).toString("base64")}`);
const token = "a".repeat(43);

async function route(path, { enabled = true, sendFails = false, confirmedEmail = "parent@example.com", dbFails = false, syncFails = false, validSignature = true, event } = {}) {
  const calls = [];
  const context = createContext({ Response, Request, URL, TextDecoder, Date, process: { env: { RESEND_WEBHOOK_SECRET: "test-secret" } } });
  const exports = {
    "@/lib/newsletter-validation": validation,
    "@/lib/newsletter": {
      newsletterIsEnabled: () => enabled,
      hashNewsletterToken: (value) => createHash("sha256").update(value).digest("hex"),
      requestNewsletterConfirmation: async (_request, email) => { calls.push(["send", email]); if (sendFails) throw new Error("Unavailable"); },
    },
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({ rpc: async (name, args) => {
      calls.push([name, args]); return { data: confirmedEmail, error: dbFails ? {} : null };
    } }) },
    "@/lib/resend-marketing": {
      syncNewsletterContact: async (email) => { calls.push(["sync", email]); if (syncFails) throw new Error("Unavailable"); return { ok: true }; },
      getResendWebhookClient: () => ({ webhooks: { verify: () => { if (!validSignature) throw new Error("Bad signature"); return event; } } }),
    },
  };
  const modules = {};
  for (const [name, values] of Object.entries(exports)) {
    modules[name] = new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  }
  const mod = new SourceTextModule(await source(path), { context });
  await mod.link((name) => modules[name]); await mod.evaluate();
  return { calls, mod, send: (body, headers = {}, raw = false) => mod.namespace.POST(new Request("https://www.mishbaby.com/api/newsletter/test", {
    method: "POST", headers: { origin: "https://www.mishbaby.com", "content-type": "application/json", ...headers }, body: raw ? body : JSON.stringify(body),
  })) };
}

test("email and token validation rejects malformed inputs", () => {
  assert.equal(validation.normalizeNewsletterEmail(" Parent+Picks@Example.com "), "parent+picks@example.com");
  for (const value of [null, "bad", "x\r\n@example.com", "a..b@example.com", ".x@example.com", "x@a..com", `${"a".repeat(65)}@example.com`]) {
    assert.equal(validation.normalizeNewsletterEmail(value), null);
  }
  assert.equal(validation.validNewsletterToken(token), true);
  for (const value of [null, token+"x", "?token=abc", "<".repeat(43)]) assert.equal(validation.validNewsletterToken(value), false);
});
test("subscription rejects cross-origin, malformed, oversized and nonconsensual requests", async () => {
  const handler = await route("app/api/newsletter/subscribe/route.ts");
  const valid = { email: "parent@example.com", consent: true, website: "" };
  for (const [body, headers, raw, status] of [
    [valid, { origin: "https://evil.example" }, false, 403],
    [valid, { "sec-fetch-site": "cross-site" }, false, 403],
    [valid, { "content-type": "text/plain" }, false, 400],
    ["{", {}, true, 400], [[], {}, false, 400], [null, {}, false, 400],
    [{ ...valid, email: "bad" }, {}, false, 400], [{ ...valid, consent: false }, {}, false, 400],
    [{ ...valid, padding: "x".repeat(2050) }, {}, false, 400],
  ]) assert.equal((await handler.send(body, headers, raw)).status, status);
  assert.equal(handler.calls.length, 0);
});
test("honeypot is silent; signup, duplicate/cooldown and provider failures have generic responses", async () => {
  const valid = { email: "parent@example.com", consent: true, website: "" };
  const handler = await route("app/api/newsletter/subscribe/route.ts");
  const trapped = await handler.send({ ...valid, website: "bot" });
  assert.equal(trapped.status, 200); assert.equal(handler.calls.length, 0);
  const response = await handler.send(valid);
  const failed = await (await route("app/api/newsletter/subscribe/route.ts", { sendFails: true })).send(valid);
  assert.deepEqual(await response.json(), await failed.json());
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await (await route("app/api/newsletter/subscribe/route.ts", { enabled: false })).send(valid)).status, 503);
});
test("only confirmation POST can activate; token is hashed, expiry/replay fail and provider failure keeps consent", async () => {
  const handler = await route("app/api/newsletter/confirm/route.ts");
  assert.equal(handler.mod.namespace.GET, undefined);
  assert.equal((await handler.send({ token })).status, 200);
  assert.equal(handler.calls[0][1].p_token, createHash("sha256").update(token).digest("hex"));
  for (const options of [{ confirmedEmail: null }, { dbFails: true }]) {
    const next = await route("app/api/newsletter/confirm/route.ts", options);
    assert.equal((await next.send({ token })).status, options.dbFails ? 503 : 400);
    assert.equal(next.calls.some(([name]) => name === "sync"), false);
  }
  const failedSync = await route("app/api/newsletter/confirm/route.ts", { syncFails: true });
  assert.equal((await failedSync.send({ token })).status, 200);
  assert.equal((await handler.send({ token: "invalid" })).status, 400);
  assert.equal((await handler.send({ token }, { origin: "https://evil.example" })).status, 403);
});
test("webhook signatures verified; provider opt-in cannot grant consent and withdrawals use timestamp", async () => {
  const headers = { "svix-id": "event1", "svix-timestamp": "1", "svix-signature": "signed" };
  const event = { type: "contact.updated", created_at: "2026-09-15T12:00:00Z", data: { email: "parent@example.com", unsubscribed: true } };
  const invalid = await route("app/api/webhooks/resend/route.ts", { event, validSignature: false });
  assert.equal((await invalid.send({}, headers)).status, 400); assert.equal(invalid.calls.length, 0);
  const handler = await route("app/api/webhooks/resend/route.ts", { event });
  assert.equal((await handler.send({}, headers)).status, 200);
  assert.equal(handler.calls[0][0], "newsletter_provider_withdrawal");
  assert.equal(handler.calls[0][1].p_at, new Date(event.created_at).toISOString());
  assert.equal(handler.calls.length, 1); // no recursive provider update/webhook loop
  const ignored = await route("app/api/webhooks/resend/route.ts", { event: { ...event, data: { ...event.data, unsubscribed: false } } });
  assert.equal((await ignored.send({}, headers)).status, 200); assert.equal(ignored.calls.length, 0);
});
test("real Resend verifier accepts signed payload and rejects tampering", () => {
  const secretBytes = Buffer.from("owner-only-test-webhook-secret");
  const secret = `whsec_${secretBytes.toString("base64")}`;
  const payload = JSON.stringify({ type: "contact.updated", created_at: new Date().toISOString(), data: { email: "parent@example.com", unsubscribed: true } });
  const id = "msg_test", timestamp = `${Math.floor(Date.now()/1000)}`;
  const signature = `v1,${createHmac("sha256", secretBytes).update(`${id}.${timestamp}.${payload}`).digest("base64")}`;
  const verifier = new Resend("re_test").webhooks;
  assert.equal(verifier.verify({ payload, headers: { id, timestamp, signature }, webhookSecret: secret }).type, "contact.updated");
  assert.throws(() => verifier.verify({ payload: payload+" ", headers: { id, timestamp, signature }, webhookSecret: secret }));
});
test("hard bounces/complaints block while soft bounces and tracking events are ignored", async () => {
  const headers = { "svix-id": "msg_test", "svix-timestamp": "1", "svix-signature": "signed" };
  for (const [type, data, expected] of [
    ["email.bounced", { to: ["parent@example.com"], bounce: { type: "Permanent" } }, true],
    ["email.complained", { to: ["parent@example.com"] }, true],
    ["suppression.added", { email: "parent@example.com" }, true],
    ["email.bounced", { to: ["parent@example.com"], bounce: { type: "Transient" } }, false],
    ["email.clicked", { to: ["parent@example.com"], click: { link: "https://example.com/secret", ipAddress: "secret" } }, false],
  ]) {
    const handler = await route("app/api/webhooks/resend/route.ts", { event: { type, data, created_at: new Date().toISOString() } });
    assert.equal((await handler.send({}, headers)).status, 200);
    assert.equal(handler.calls.length, expected ? 1 : 0);
    if (expected) assert.equal(handler.calls[0][1].p_suppressed, true);
  }
});
test("confirmation email preparation stores hashes and never creates an active contact", async () => {
  for (const [send, fails] of [[true,false], [false,false], [true,true]]) {
    const sent = [], saved = [];
    const context = createContext({ process: { env: {
      NEWSLETTER_SIGNUP_ENABLED: "true", NODE_ENV: "production", VERCEL: "1",
      RESEND_MARKETING_API_KEY: "re_test", RESEND_MARKETING_SEGMENT_ID: "segment", SUPABASE_SECRET_KEY: "test-only",
      RESEND_CONFIRMATION_FROM: "MishBaby <confirm@notify.mishbaby.com>", RESEND_REPLY_TO: "owner@example.com", NEWSLETTER_RATE_LIMIT_SECRET: "x".repeat(32),
    } } });
    const dependencies = {
      "server-only": {}, "node:crypto": await import("node:crypto"),
      "./site": { siteConfig: { url: "https://www.mishbaby.com" } },
      "./newsletter-validation": validation,
      "./supabase/admin": { createSupabaseAdminClient: () => ({
        rpc: async (name, args) => { saved.push([name, args]); return { data: send }; },
        from: () => ({ update: (value) => ({ eq: async () => { saved.push(["invalidate", value]); return {}; } }) }),
      }) },
      "resend": { Resend: class {
        emails = { send: async (email) => { sent.push(email); return fails ? { error: {} } : { data: { id: "test-only" } }; } };
      } },
    };
    const modules = {};
    for (const [name, values] of Object.entries(dependencies)) {
      modules[name] = new SyntheticModule(Object.keys(values), function () {
        for (const [key,value] of Object.entries(values)) this.setExport(key,value);
      }, { context });
    }
    const mod = new SourceTextModule(await source("lib/newsletter.ts"), { context });
    await mod.link((name) => modules[name]); await mod.evaluate();
    const request = new Request("https://www.mishbaby.com/api/newsletter/subscribe", { headers: { "x-vercel-forwarded-for": "192.0.2.1" } });
    const result = mod.namespace.requestNewsletterConfirmation(request, "parent@example.com");
    if (fails) await assert.rejects(result); else await result;
    const args = saved[0][1];
    assert.match(args.p_token, /^[a-f0-9]{64}$/); assert.match(args.p_visitor, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(saved).includes("192.0.2.1"), false);
    assert.equal(sent.length, send ? 1 : 0);
    if (send) {
      assert.match(sent[0].html, /https:\/\/www\.mishbaby\.com\/newsletter\/confirm#token=[A-Za-z0-9_-]{43}/);
      assert.doesNotMatch(sent[0].html, /confirm\?token=/);
      assert.equal(sent[0].replyTo, "owner@example.com");
    }
    if (fails) assert.equal(saved.at(-1)[0], "invalidate");
  }
});

function syncFixture({ unsubscribed = false, status = "subscribed", fresh = false, suppressed = false, providerFails = false, raced = false } = {}) {
  const updates = [], providerWrites = [];
  const subscriber = { email: "parent@example.com", status, consent_version: 1, allow_resubscribe: fresh, provider_suppressed: false, sync_claim_id: "claim" };
  const admin = {
    rpc: async (name) => { updates.push(name); return { data: name === "newsletter_claim_sync" ? [subscriber] : null }; },
    from: () => {
      let update;
      const query = {
        update: (value) => { update=value; updates.push(value); return query; },
        select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: { status: raced ? "unsubscribed" : status, consent_version: raced ? 2 : 1 } }),
        then: (resolve, reject) => Promise.resolve({ data: update?.sync_status === "synced" ? [{ email: subscriber.email }] : null }).then(resolve, reject),
      }; return query;
    },
  };
  const resend = {
    contacts: {
      get: async () => providerFails ? { error: { name: "application_error" } } : { data: { unsubscribed } },
      update: async (value) => { providerWrites.push(value); return {}; },
      segments: { list: async () => ({ data: { data: [{ id: "segment" }] } }), add: async () => ({}) },
      create: async (value) => { providerWrites.push(value); return {}; }, remove: async () => ({}),
    },
    suppressions: { get: async () => ({ data: suppressed ? {} : null }) },
  };
  return { admin, resend, updates, providerWrites };
}
test("sync never restores stale withdrawals or suppression, failures retry, fresh consent can restore", async () => {
  for (const options of [{ unsubscribed: true }, { suppressed: true }, { providerFails: true }]) {
    const fixture = syncFixture(options);
    assert.equal((await synchronizeNewsletterContact(fixture.admin, fixture.resend, "segment", "parent@example.com")).ok, false);
    assert.equal(fixture.providerWrites.length, 0);
    assert.equal(fixture.updates.some((value) => value?.sync_status === "synced"), false);
  }
  const fresh = syncFixture({ unsubscribed: true, fresh: true });
  assert.equal((await synchronizeNewsletterContact(fresh.admin, fresh.resend, "segment", "parent@example.com")).ok, true);
  assert.equal(fresh.providerWrites[0].unsubscribed, false);
  const raced = syncFixture({ fresh: true, unsubscribed: true, raced: true });
  assert.equal((await synchronizeNewsletterContact(raced.admin, raced.resend, "segment", "parent@example.com")).ok, false);
  assert.equal(raced.providerWrites.at(-1).unsubscribed, true);
  assert.equal(raced.updates.some((value) => value?.sync_status === "synced"), false);
});
test("template retains exact recipient unsubscribe placeholder; confirmation has no GET side effects", async () => {
  const html = await readFile(new URL("../emails/mishbaby-picks.html", import.meta.url), "utf8");
  assert.match(html, /href="\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}"/);
  assert.match(html, /\[SENDER_MAILING_ADDRESS\]/);
  const page = await readFile(new URL("../app/newsletter/confirm/page.tsx", import.meta.url), "utf8");
  assert.match(page, /force-dynamic/); assert.match(page, /index: false/);
  assert.doesNotMatch(page, /newsletter_confirm_subscription|syncNewsletterContact/);
});
