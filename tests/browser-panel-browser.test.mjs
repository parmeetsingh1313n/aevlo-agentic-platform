import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("cloud live-view recovery uses the owned reconnect action, handles retries, and stays available on small screens", {
  skip: process.env.AEVLO_BROWSER_PANEL_TEST !== "1" && "Set AEVLO_BROWSER_PANEL_TEST=1 for isolated browser-panel checks.",
  timeout: 100_000,
}, async (t) => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const agentId = "ab111111-1111-4111-8111-111111111111";
  const origin = "http://browser-recovery.test";
  const shipping = process.env.AEVLO_BROWSER_PANEL_PRODUCTION_CSS === "1"
    ? createRequire(import.meta.url)("../.impeccable/production-browser-styles.cjs").productionBrowserStyles() : null;
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    loader: { ".css": "local-css" }, plugins: shipping ? [shipping.plugin] : [],
    stdin: { resolveDir: root, sourcefile: "browser-recovery-fixture.tsx", loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { BrowserProvider, useBrowser } from "./components/custom/agent-space/browser-provider";
      import { BrowserOverlay } from "./components/custom/agent-space/browser-panel";
      function Controls() {
        const browser = useBrowser();
        return <><button onClick={() => { browser.inspect("browserbase"); browser.setOpen(true); }}>Inspect cloud</button>
          <button onClick={() => { browser.inspect("playwright"); browser.setOpen(true); }}>Inspect local</button><BrowserOverlay /></>;
      }
      createRoot(document.getElementById("fixture")).render(
        <BrowserProvider agentId="${agentId}" agentName="Attendance assistant"><Controls /></BrowserProvider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const css = shipping ? shipping.css.replaceAll("../media/", "/_next/static/media/") : bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const evidence = [];
  const evidenceDirectory = process.env.AEVLO_BROWSER_PANEL_EVIDENCE_DIR;
  if (evidenceDirectory) {
    const intended = resolve(root, ".impeccable/browser-recovery-review");
    assert.equal(resolve(evidenceDirectory), intended, "Evidence stays in the generated browser-recovery review directory.");
    await mkdir(intended, { recursive: true });
    t.after(() => writeFile(resolve(intended, "report.json"), JSON.stringify({ scope: "Actual BrowserProvider and BrowserOverlay with controlled local API and iframe responses; no DB or external browser service calls.", styles: shipping?.metadata ?? "Source CSS module with fixture base styles.", evidence }, null, 2)));
  }
  const session = (provider, overrides = {}) => ({ provider, status: "running", sessionId: `${provider}-owned`, viewerUrl: null,
    startedAt: "2026-12-03T09:00:00Z", lastActivityAt: "2026-12-03T09:01:00Z", idleTimeoutSeconds: 600,
    message: "Browser session is running.", capabilities: ["browser", "saved_login"], ...overrides });

  async function open({ provider = "browserbase", status = "running", viewport = { width: 1440, height: 900 }, dark = false, failFirst = false } = {}) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", colorScheme: dark ? "dark" : "light" });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    const requests = [], errors = [];
    let viewerUrl = null, attempts = 0;
    const releases = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.hostname.endsWith("browserbase.com")) return route.fulfill({ contentType: "text/html", body: `<p>Controlled live view ${url.searchParams.get("revision")}</p>` });
      assert.equal(url.origin, origin, "Only controlled fixture resources may load.");
      if (url.pathname === "/api/agent/browser") {
        const body = request.method() === "GET" ? null : request.postDataJSON();
        requests.push({ method: request.method(), provider: body?.provider ?? url.searchParams.get("provider"), body });
        if (request.method() === "PATCH") {
          attempts++;
          assert.deepEqual(body, { agentId, provider: "browserbase", action: "reconnect" });
          await new Promise(resolveRelease => { releases.push(resolveRelease); });
          if (failFirst && attempts === 1) return route.fulfill({ status: 503, json: { error: "The cloud live view could not reconnect. Try again." } });
          viewerUrl = `https://www.browserbase.com/devtools/owned-session?revision=${attempts}`;
        }
        const target = body?.provider ?? url.searchParams.get("provider");
        return route.fulfill({ json: { browser: session(target, { status, viewerUrl: target === "browserbase" ? viewerUrl : null }) } });
      }
      if (url.pathname.startsWith("/api/agent/browser/preview")) return route.fulfill({ status: 204, body: "" });
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: css });
      if (/^\/_next\/static\/media\/[\w.-]+$/.test(url.pathname)) return route.fulfill({ body: await readFile(resolve(root, ".next/static/media", url.pathname.split("/").at(-1))), contentType: "font/woff2" });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css">${shipping ? "" : `<style>
        :root{--background:${dark ? "#191c1a" : "#f6f5f1"};--foreground:${dark ? "#f3f3ec" : "#20211f"};--card:${dark ? "#232824" : "#fff"};--muted:${dark ? "#2b322c" : "#eeede7"};--muted-foreground:${dark ? "#b5bdb4" : "#696a64"};--border:${dark ? "#3b453c" : "#dddcd4"};--ring:#e76840;--destructive:#db453b}
        body{margin:0;color:var(--foreground);font:16px sans-serif;background:var(--background)}button{font:inherit;cursor:pointer}button:disabled{cursor:default;opacity:.5}button svg{width:16px;height:16px;vertical-align:middle}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}[role=dialog]{position:fixed;box-sizing:border-box}.animate-spin{animation:none}
      </style>`}</head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin);
    await page.getByRole("button", { name: provider === "browserbase" ? "Inspect cloud" : "Inspect local", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Stop browser", exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('[role="status"]').textContent.includes("Checking"));
    return { page, dialog, requests, errors, release: async () => {
      const deadline = Date.now() + 10_000;
      while (!releases.length && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 10));
      assert.ok(releases.length, "Reconnect PATCH reached the controlled response gate.");
      releases.shift()();
    }, attempts: () => attempts };
  }
  async function withinViewport(locator, viewport) {
    const bounds = await locator.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1);
    return bounds;
  }

  for (const [name, viewport, dark] of [["desktop-light", { width: 1440, height: 900 }, false], ["mobile-dark", { width: 390, height: 844 }, true]]) {
    await t.test(`${name}: missing and blank views reconnect without a new-session or reset request`, async () => {
      const f = await open({ viewport, dark });
      assert.equal(await f.dialog.getByRole("heading", { name: "Reconnect the cloud live view", exact: true }).count(), 1);
      const reconnect = f.dialog.getByRole("button", { name: "Reconnect live view", exact: true });
      const bounds = await withinViewport(reconnect, viewport);
      if (evidenceDirectory) {
        const image = resolve(evidenceDirectory, `${name}.png`);
        await f.page.screenshot({ path: image });
        evidence.push({ name, capturedAt: new Date().toISOString(), viewport, bounds, image, description: "Running cloud browser has no viewer link; its direct reconnect action is visible and inside the viewport." });
      }
      await f.dialog.locator("footer").getByRole("button", { name: "Refresh status", exact: true }).click();
      assert.equal(await f.dialog.locator("iframe").count(), 0, "Status refresh does not fabricate a viewer URL.");
      await reconnect.click();
      await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Reconnecting cloud"));
      assert.equal(await reconnect.isDisabled(), true);
      assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method" }).isDisabled(), true);
      await f.release();
      assert.equal(f.attempts(), 1);
      await f.dialog.locator('iframe[src$="revision=1"]').waitFor();
      await f.dialog.locator("footer").getByRole("button", { name: "Reconnect live view", exact: true }).click();
      await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Reconnecting cloud"));
      await f.release();
      await f.dialog.locator('iframe[src$="revision=2"]').waitFor();
      assert.equal(await f.dialog.getByRole("link", { name: "Open live view", exact: true }).getAttribute("href"), "https://www.browserbase.com/devtools/owned-session?revision=2");
      assert.deepEqual(f.requests.filter(request => request.method !== "GET").map(request => request.body), Array.from({ length: 2 }, () => ({ agentId, provider: "browserbase", action: "reconnect" })));
      assert.deepEqual(f.errors, []);
      await f.page.close();
    });
  }
  await t.test("failed reconnect reports its error and permits a successful retry", async () => {
    const f = await open({ failFirst: true });
    const reconnect = f.dialog.getByRole("button", { name: "Reconnect live view", exact: true });
    await reconnect.click();
    await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Reconnecting cloud"));
    await f.release();
    await f.dialog.getByRole("alert").waitFor();
    assert.equal(await f.dialog.getByRole("alert").textContent(), "The cloud live view could not reconnect. Try again.");
    assert.equal(await reconnect.isEnabled(), true);
    await reconnect.click();
    await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Reconnecting cloud"));
    await f.release();
    await f.dialog.locator('iframe[src$="revision=2"]').waitFor();
    assert.equal(await f.dialog.getByRole("alert").count(), 0);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
  await t.test("local and ended cloud sessions do not offer cloud live-view recovery", async () => {
    for (const options of [{ provider: "playwright" }, { provider: "browserbase", status: "stopped" }, { provider: "browserbase", status: "expired" }]) {
      const f = await open(options);
      assert.equal(await f.dialog.getByRole("button", { name: "Reconnect live view", exact: true }).count(), 0);
      assert.equal(f.requests.some(request => request.method !== "GET"), false);
      assert.deepEqual(f.errors, []);
      await f.page.close();
    }
  });
});
