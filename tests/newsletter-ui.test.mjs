import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import { transpileModule, ModuleKind, JsxEmit } from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import test from "node:test";

test("actual signup markup fits 320/375/1200px in light and dark (optional browser)", { skip: !process.env.PLAYWRIGHT_MODULE_PATH }, async () => {
  const context = createContext({});
  const imports = {
    react: React, "react/jsx-runtime": jsxRuntime,
    "next/navigation": { usePathname: () => "/" },
    "next/link": { default: ({ href, ...props }) => React.createElement("a", { href, ...props }) },
  };
  const modules = {};
  for (const [name, values] of Object.entries(imports)) {
    modules[name] = new SyntheticModule(Object.keys(values), function () {
      for (const [key,value] of Object.entries(values)) this.setExport(key,value);
    }, { context });
  }
  const source = await readFile(new URL("../app/components/newsletter-signup.tsx", import.meta.url), "utf8");
  const js = transpileModule(source, { compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext } }).outputText;
  const mod = new SourceTextModule(js, { context });
  await mod.link((name) => modules[name]); await mod.evaluate();
  const cssFiles = await readdir(new URL("../.next/static", import.meta.url), { recursive: true });
  const css = (await Promise.all(cssFiles.filter((name) => name.endsWith(".css")).map((name) => readFile(new URL(`../.next/static/${name.replaceAll("\\", "/")}`, import.meta.url), "utf8")))).join("\n");
  assert.ok(css.length, "Run the production build before the browser layout test.");
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const width of [320,375,1200]) for (const theme of ["light","dark"]) for (const compact of [true,false]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const markup = renderToStaticMarkup(React.createElement(mod.namespace.NewsletterSignup, { enabled: true, compact }));
      await page.setContent(`<html data-theme="${theme}"><head><style>${css}</style></head><body><section style="max-width:${compact ? 320 : 1100}px;margin:auto;padding:16px">${markup}</section></body></html>`);
      assert.equal(await page.locator('input[type="email"]').count(), 1);
      assert.equal(await page.locator('input[type="checkbox"]').isChecked(), false);
      assert.equal(await page.locator('a[href="/privacy"]').count(), 1);
      const metrics = await page.evaluate(() => {
        const input = document.querySelector('input[type="email"]').getBoundingClientRect();
        const button = document.querySelector("button").getBoundingClientRect();
        const color = getComputedStyle(document.querySelector("h2")).color;
        return { overflow: document.documentElement.scrollWidth > innerWidth, inputRight: input.right, buttonRight: button.right, color };
      });
      assert.equal(metrics.overflow, false, `overflow at ${width}/${theme}/${compact}`);
      assert.ok(metrics.inputRight <= width && metrics.buttonRight <= width);
      if (theme === "dark") assert.notEqual(metrics.color, "rgb(6, 63, 91)");
      await page.close();
    }
  } finally { await browser.close(); }
});

test("production confirmation landing is uncached, scanner-safe and does not load Umami", {
  skip: !process.env.PLAYWRIGHT_MODULE_PATH || !process.env.NEWSLETTER_TEST_BASE_URL,
}, async () => {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const base = process.env.NEWSLETTER_TEST_BASE_URL;
  const secret = "a".repeat(43);
  const page = await browser.newPage();
  const analytics = [], confirmations = [];
  page.on("request", (request) => {
    if (request.url().includes("umami.is")) analytics.push(request.url());
  });
  await page.route("**/api/newsletter/confirm", async (route) => {
    confirmations.push(route.request().postDataJSON());
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ message: "Subscription confirmed." }) });
  });
  try {
    const response = await page.goto(`${base}/newsletter/confirm#token=${secret}`, { waitUntil: "networkidle" });
    assert.equal(response.status(), 200);
    assert.match(response.headers()["cache-control"], /no-store/);
    assert.equal(response.headers()["referrer-policy"], "no-referrer");
    assert.match(response.headers()["x-robots-tag"], /noindex/);
    assert.equal(await page.locator('script[src*="cloud.umami.is"]').count(), 0);
    assert.equal(confirmations.length, 0); assert.equal(analytics.length, 0);
    assert.match(await page.locator('meta[name="robots"]').getAttribute("content"), /noindex/);
    await page.getByRole("button", { name: "Confirm my subscription" }).click();
    await page.getByRole("status").filter({ hasText: "Subscription confirmed." }).waitFor();
    assert.deepEqual(confirmations, [{ token: secret }]);
    assert.equal(new URL(page.url()).hash, "");
    assert.equal(analytics.length, 0);
    const forbidden = await page.request.post(`${base}/api/newsletter/subscribe`, {
      headers: { origin: "https://evil.example", "content-type": "application/json" }, data: {},
    });
    assert.equal(forbidden.status(), 403);
    assert.equal((await page.request.get(`${base}/api/newsletter/confirm`)).status(), 405);
  } finally { await browser.close(); }
});
