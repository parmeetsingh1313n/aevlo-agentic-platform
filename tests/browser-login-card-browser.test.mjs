import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import sharp from "sharp";
import { chromium } from "playwright";

test("the rendered CAPTCHA card loads privately, submits once, clears fields and recovers image errors", { timeout: 120_000 }, async t => {
  const agentId = "12345678-1234-4234-8234-123456789abc";
  const challenge = { id: "11111111-1111-4111-8111-111111111111", provider: "playwright", origin: "https://student.glauniversity.in", siteLabel: "student.glauniversity.in", captcha: { kind: "image" } };
  const receipt = { provider: "playwright", status: "running", sessionId: "fixture-owned", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] };
  const root = process.cwd(), origin = "https://captcha-card.test";
  const evidence = resolve(root, "output/playwright/captcha-card-review");
  await mkdir(evidence, { recursive: true });
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "captcha-card-fixture.tsx", contents: `
      import React, { useSyncExternalStore } from "react";
      import { createRoot } from "react-dom/client";
      import { BrowserProvider } from "./components/custom/agent-space/browser-provider";
      import { BrowserLoginCard } from "./components/custom/agent-space/browser-login-card";
      import { createAgentChatSession } from "./hooks/use-agent-chat";
      const gates = [];
      let seeded = false;
      const session = createAgentChatSession("${agentId}", (url, options) => {
        if (!seeded) { seeded = true; return Promise.resolve(Response.json({response:"Sign in",browserLogin:${JSON.stringify(challenge)}})); }
        return new Promise(resolve => gates.push({url,body:JSON.parse(options.body),resolve}));
      });
      session.send("Check attendance.");
      window.captchaFixture = { gates, session };
      function Fixture() {
        const state = useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
        return <main><h1>GLA Attendance Assistant</h1><p>Sign in to continue your attendance check.</p>
          <BrowserLoginCard key="${challenge.id}" challenge={${JSON.stringify(challenge)}} disabled={state.browserLoginPending} onSubmit={session.submitBrowserLogin} onContinue={session.continueBrowserLogin} />
        </main>;
      }
      createRoot(document.getElementById("fixture")).render(<BrowserProvider agentId="${agentId}" agentName="Attendance"><Fixture /></BrowserProvider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const componentCss = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const globalCss = (await postcss([tailwind({ base: root })]).process(await readFile("app/globals.css", "utf8"), { from: resolve("app/globals.css") })).css;
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="white"/><text x="12" y="28" font-size="24" font-family="sans-serif" fill="#20211f">TEST42</text></svg>')).png().toBuffer();
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const report = { scope: "Actual BrowserLoginCard, BrowserProvider and createAgentChatSession; current source CSS; controlled transport and synthetic CAPTCHA. No portal login or external model calls.", checks: [], captures: [] };
  async function open(width, dark, failFirst = false) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    const errors = [], imageUrls = [];
    let imageAttempts = 0;
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "Fixture never calls an external service.");
      if (url.pathname === "/api/agent/browser/login/captcha") {
        imageUrls.push(url.href); imageAttempts++;
        assert.equal(url.searchParams.get("agentId"), agentId); assert.equal(url.searchParams.get("id"), challenge.id);
        return failFirst && imageAttempts === 1 ? route.fulfill({ status: 409, json: { error: "Expired fixture" }, headers: { "Cache-Control": "no-store" } }) : route.fulfill({ contentType: "image/png", body: png, headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/agent/browser") return route.fulfill({ json: { browser: receipt } });
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: globalCss + componentCss });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;background:var(--background);color:var(--foreground);font-family:Arial,sans-serif}main{box-sizing:border-box;max-width:640px;margin:32px auto;padding:0 20px}h1{font-size:22px;font-weight:650}main>p{font-size:14px;color:var(--muted-foreground)}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin);
    return { page, errors, imageUrls, attempts: () => imageAttempts };
  }
  for (const [width, dark] of [[1440, false], [1440, true], [320, false], [320, true]]) {
    const f = await open(width, dark);
    const answer = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
    await answer.waitFor().catch(async error => { throw new Error(JSON.stringify({ errors: f.errors, text: await f.page.locator("body").innerText(), cause: error.message })); });
    await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').disabled);
    assert.equal(await answer.isEnabled(), true);
    assert.equal(f.imageUrls.length, 1); assert.equal(f.imageUrls[0].includes("_next/image"), false);
    const metrics = await f.page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth,
      controls: [...document.querySelectorAll("form input, form button")].map(el => { const r = el.getBoundingClientRect(); return { height: r.height, x: r.x, right: r.right }; }) }));
    assert.ok(metrics.documentWidth <= width); for (const control of metrics.controls) { assert.ok(control.height >= 44); assert.ok(control.x >= 0 && control.right <= width); }
    const file = resolve(evidence, `${width}-${dark ? "dark" : "light"}.png`);
    await f.page.screenshot({ path: file }); report.captures.push({ file, capturedAt: new Date().toISOString(), width, theme: dark ? "dark" : "light" });
    await f.page.getByRole("textbox", { name: "Student ID or username", exact: true }).fill("fixture-student");
    await f.page.locator('input[type="password"]').fill("fixture-password"); await answer.fill("TEST42");
    await f.page.evaluate(() => { window.originalInputs = [...document.querySelectorAll("form input")]; });
    await f.page.getByRole("button", { name: "Sign in and continue", exact: true }).click();
    await f.page.evaluate(() => document.querySelector("form").requestSubmit());
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.equal(await f.page.evaluate(() => { const b = window.captchaFixture.gates[0].body; return b.username === "fixture-student" && b.password === "fixture-password" && b.captcha === "TEST42"; }), true);
    await f.page.evaluate(receipt => window.captchaFixture.gates[0].resolve(Response.json({ browser: receipt, submitted: true, verificationRequired: false })), receipt);
    await f.page.getByText("Sign-in submitted. Checking the portal and continuing your task.", { exact: true }).waitFor();
    assert.equal(await f.page.evaluate(() => window.originalInputs.every(input => input.value === "")), true);
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 2);
    assert.equal(await f.page.evaluate(() => { const text = JSON.stringify(window.captchaFixture.session.getSnapshot()) + JSON.stringify(window.captchaFixture.gates[1].body); return ["fixture-student", "fixture-password", "TEST42"].some(secret => text.includes(secret)); }), false);
    await f.page.evaluate(() => window.captchaFixture.gates[1].resolve(Response.json({ response: "Portal check complete." })));
    assert.deepEqual(f.errors, []); report.checks.push({ width, dark, metrics, oneSubmission: true, fieldsCleared: true, automaticContinuation: true, pageErrors: f.errors });
    await f.page.close();
  }
  const f = await open(390, true, true);
  await f.page.getByRole("button", { name: "Retry image", exact: true }).waitFor();
  assert.equal(await f.page.getByRole("button", { name: "Sign in and continue", exact: true }).isDisabled(), true);
  assert.equal(await f.page.getByRole("button", { name: "Get new sign-in card", exact: true }).isEnabled(), true);
  await f.page.getByRole("button", { name: "Retry image", exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').disabled);
  assert.equal(f.attempts(), 2); assert.deepEqual(f.errors, []);
  report.checks.push({ recovery: "Image retry succeeds; stale-image recovery action is available.", pageErrors: f.errors });
  await writeFile(resolve(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
});
