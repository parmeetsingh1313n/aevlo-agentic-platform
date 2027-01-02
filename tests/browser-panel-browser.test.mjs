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
      import React, { useEffect } from "react";
      import { createRoot } from "react-dom/client";
      import { BrowserProvider, useBrowser } from "./components/custom/agent-space/browser-provider";
      import { BrowserOverlay } from "./components/custom/agent-space/browser-panel";
      function Controls() {
        const browser = useBrowser();
        useEffect(() => { window.fixtureBrowser = browser; }, [browser]);
        return <><button onClick={() => { browser.inspect("steel"); browser.setOpen(true); }}>Inspect cloud</button>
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
  const cloudSessionId = "44444444-4444-4444-8444-444444444444";
  const session = (provider, overrides = {}) => ({ provider, status: "running", sessionId: provider === "steel" ? cloudSessionId : `${provider}-owned`, viewerUrl: null,
    startedAt: "2026-12-03T09:00:00Z", lastActivityAt: "2026-12-03T09:01:00Z", idleTimeoutSeconds: 600,
    message: "Browser session is running.", capabilities: ["browser", "saved_login"], ...overrides });

  async function open({ provider = "steel", status = "running", viewport = { width: 1440, height: 900 }, dark = false, failFirst = false, pendingClose = false, ownedSession = true } = {}) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", colorScheme: dark ? "dark" : "light" });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    const requests = [], errors = [];
    let viewerUrl = null, attempts = 0, currentStatus = status;
    const releases = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.hostname === "api.steel.dev") return route.fulfill({ contentType: "text/html", body: `<p>Controlled live view ${url.pathname.split("/").at(-1)}</p>` });
      assert.equal(url.origin, origin, "Only controlled fixture resources may load.");
      if (url.pathname === "/api/agent/browser/logins") {
        const body = request.method() === "GET" ? null : request.postDataJSON();
        requests.push({ method: request.method(), path: url.pathname, body });
        if (!body) {
          assert.equal(url.searchParams.get("agentId"), agentId);
          return route.fulfill({ json: { origins: ["https://example.com", "https://portal.example.com"] } });
        }
        assert.equal(request.method(), "DELETE");
        assert.deepEqual(body, { agentId, origin: "https://portal.example.com" });
        if (failFirst && requests.filter(item => item.method === "DELETE").length === 1)
          return route.fulfill({ status: 503, json: { error: "sensitive fixture details" } });
        return route.fulfill({ json: { forgotten: true } });
      }
      if (url.pathname === "/api/agent/browser") {
        const body = request.method() === "GET" ? null : request.postDataJSON();
        requests.push({ method: request.method(), provider: body?.provider ?? url.searchParams.get("provider"), body });
        if (request.method() === "PATCH") {
          attempts++;
          if (pendingClose) {
            if (body.action !== "close") return route.fulfill({ status: 409, json: { error: "The earlier browser close is not confirmed. Retry Close." } });
            await new Promise(resolveRelease => { releases.push(resolveRelease); });
            currentStatus = "stopped";
            return route.fulfill({ json: { browser: session("steel", { status: "stopped", sessionId: null, viewerUrl: null, message: "The owned browser is closed." }) } });
          }
          if (body.action === "reset") {
            currentStatus = "stopped";
            return route.fulfill({json:{browser:session("steel",{status:"stopped",sessionId:null,message:"Profile reset."})}});
          }
          assert.deepEqual(body, { agentId, provider: "steel", action: "reconnect" });
          await new Promise(resolveRelease => { releases.push(resolveRelease); });
          if (failFirst && attempts === 1) return route.fulfill({ status: 503, json: { error: "The cloud live view could not reconnect. Try again." } });
          viewerUrl = `https://api.steel.dev/v1/sessions/${cloudSessionId}/player/fixture-revision-${attempts}`;
        }
        const target = body?.provider ?? url.searchParams.get("provider");
        return route.fulfill({ json: { browser: session(target, { status: currentStatus, viewerUrl: target === "steel" ? viewerUrl : null,
          ...(currentStatus === "stopped" || currentStatus === "expired" ? { sessionId: null } : {}),
          ...(pendingClose ? { sessionId: ownedSession && currentStatus === "error" ? cloudSessionId : null,
            message: currentStatus === "error" ? "The earlier browser close is not confirmed. Retry Close before more browser work." : "The owned browser is closed." } : {}) }) } });
      }
      if (url.pathname === "/api/agent/browser/navigate") {
        const body = request.postDataJSON();
        requests.push({ method: request.method(), provider: body.provider, body });
        return route.fulfill({ status: 409, json: { error: "The earlier browser close is not confirmed. Retry Close." } });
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
    await page.getByRole("button", { name: provider === "steel" ? "Inspect cloud" : "Inspect local", exact: true }).click();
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
      await f.dialog.locator('iframe[src$="revision-1"]').waitFor();
      await f.dialog.locator("footer").getByRole("button", { name: "Reconnect live view", exact: true }).click();
      await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Reconnecting cloud"));
      await f.release();
      await f.dialog.locator('iframe[src$="revision-2"]').waitFor();
      assert.equal(await f.dialog.getByRole("link", { name: "Open live view", exact: true }).getAttribute("href"), `https://api.steel.dev/v1/sessions/${cloudSessionId}/player/fixture-revision-2`);
      assert.deepEqual(f.requests.filter(request => request.method !== "GET").map(request => request.body), Array.from({ length: 2 }, () => ({ agentId, provider: "steel", action: "reconnect" })));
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
    await f.dialog.locator('iframe[src$="revision-2"]').waitFor();
    assert.equal(await f.dialog.getByRole("alert").count(), 0);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
  await t.test("Steel lists only on demand and forgets the confirmed exact site after a successful response", async () => {
    const f = await open({ status: "stopped", failFirst: true });
    assert.equal(f.requests.some(request => request.path), false);
    await f.dialog.getByRole("button", { name: "Saved sign-ins" }).click();
    const menu = f.page.getByRole("dialog", { name: "Saved sign-ins" });
    const forget = menu.getByRole("button", { name: "Forget https://portal.example.com" });
    await forget.click();
    await menu.getByRole("button", { name: "Keep" }).click();
    assert.equal(f.requests.some(request => request.method === "DELETE"), false);
    await forget.click();
    await menu.getByRole("button", { name: "Confirm removal" }).click();
    await menu.getByRole("alert").waitFor();
    assert.doesNotMatch(await menu.innerText(), /sensitive fixture details/);
    await menu.getByRole("button", { name: "Confirm removal" }).click();
    await menu.getByText("https://portal.example.com", { exact: true }).waitFor({ state: "detached" });
    assert.equal(await menu.getByText("https://example.com", { exact: true }).count(), 1);
    assert.equal(f.requests.filter(request => request.method === "DELETE").length, 2);
    assert.equal(f.requests.some(request => request.method === "PATCH"), false);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
  await t.test("local and ended cloud sessions do not offer cloud live-view recovery", async () => {
    for (const options of [{ provider: "playwright" }, { provider: "steel", status: "stopped" }, { provider: "steel", status: "expired" }]) {
      const f = await open(options);
      assert.equal(await f.dialog.getByRole("button", { name: "Saved sign-ins" }).count(), options.provider === "steel" ? 1 : 0);
      assert.equal(await f.dialog.getByRole("button", { name: "Reconnect live view", exact: true }).count(), 0);
      assert.equal(f.requests.some(request => request.method !== "GET"), false);
      assert.deepEqual(f.errors, []);
      await f.page.close();
    }
  });
  await t.test("a fresh reload retains an owned pending close and permits only its Close recovery", async () => {
    const f = await open({ status: "error", pendingClose: true });
    await f.page.reload();
    await f.page.getByRole("button", { name: "Inspect cloud", exact: true }).click();
    await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("Retry Close"));
    const stop = f.dialog.getByRole("button", { name: "Stop browser", exact: true });
    assert.equal(await stop.isEnabled(), true);
    assert.equal(await f.dialog.getByRole("button", { name: "Open page", exact: true }).count(), 0);
    assert.equal(await f.dialog.getByRole("button", { name: "Reconnect live view", exact: true }).count(), 0);
    assert.equal(await f.dialog.locator("iframe").count(), 0);
    const reset = f.dialog.getByRole("button", { name: "Use fresh login profile", exact: true });
    assert.equal(await reset.count(), 1, "The owned provider stays configured after reload.");
    assert.equal(await reset.isDisabled(), true, "Reset waits for the pending close to finish.");
    await stop.click();
    assert.equal(await stop.isDisabled(), true);
    await f.release();
    await f.page.waitForFunction(() => document.querySelector('[role="status"]').textContent.includes("The owned browser is closed"));
    assert.equal(await stop.isDisabled(), true);
    assert.equal(await reset.isEnabled(), true);
    assert.deepEqual(f.requests.filter(request => request.method !== "GET").map(request => request.body), [{ agentId, provider: "steel", action: "close", expectedSessionId:cloudSessionId }]);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
  await t.test("reset confirms only the displayed browser or the absence of a running browser", async () => {
    for (const status of ["running", "stopped"]) {
      const f = await open({status});
      await f.dialog.getByRole("button", { name: "Use fresh login profile", exact: true }).click();
      await f.dialog.getByRole("button", { name: "Use fresh profile", exact: true }).click();
      await f.dialog.getByText("Profile reset.", {exact:true}).waitFor();
      assert.deepEqual(f.requests.filter(request => request.method !== "GET").map(request => request.body),
        [{agentId, provider:"steel", action:"reset", confirmReset:true, expectedSessionId:status === "running" ? cloudSessionId : null}]);
      assert.deepEqual(f.errors, []);
      await f.page.close();
    }
  });
  await t.test("an error without an owned session identity cannot dispatch Close", async () => {
    const f = await open({ status: "error", pendingClose: true, ownedSession: false });
    assert.equal(await f.dialog.getByRole("button", { name: "Stop browser", exact: true }).isDisabled(), true);
    await f.page.waitForFunction(() => window.fixtureBrowser?.browser?.status === "error");
    assert.equal(await f.page.evaluate(() => window.fixtureBrowser.act("close", "steel")), false);
    assert.equal(f.requests.some(request => request.method !== "GET"), false);
    await f.page.close();
  });
  await t.test("pending Close guards context calls while read-only refresh remains available", async () => {
    const f = await open({ status: "error", pendingClose: true });
    await f.page.waitForFunction(() => window.fixtureBrowser?.browser?.status === "error");
    const outcomes = await f.page.evaluate(async () => {
      const browser = window.fixtureBrowser;
      return [await browser.act("reconnect", "steel"), await browser.act("reset", "steel"),
        await browser.act("heartbeat", "steel"), await browser.navigate("https://portal.example.test")];
    });
    assert.deepEqual(outcomes, [false, false, false, false]);
    assert.equal(f.requests.some(request => request.method !== "GET"), false, "Pending Close blocks mutations from the context itself.");
    const checks = f.requests.filter(request => request.method === "GET" && request.provider === "steel").length;
    await f.page.evaluate(() => window.fixtureBrowser.refresh("steel"));
    assert.equal(f.requests.filter(request => request.method === "GET" && request.provider === "steel").length, checks + 1);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
});
