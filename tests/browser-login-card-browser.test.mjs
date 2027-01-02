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
  const challenge = { id: "11111111-1111-4111-8111-111111111111", provider: "steel", sessionId: "fixture-owned", origin: "https://student.glauniversity.in", siteLabel: "student.glauniversity.in", captcha: { kind: "image" } };
  const receipt = { provider: "steel", status: "running", sessionId: "fixture-owned", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] };
  const observation = { url: "https://student.glauniversity.in/Home/Index", title: "Student Corner", text: 'Attendance\nCurrent semester\n<script>window.observationExecuted = true</script>', observedAt: "2026-12-08T08:20:00.000Z" };
  const choice = { id: "22222222-2222-4222-8222-222222222222", summary: "Switch the GLA student portal attendance task to Steel, open the actual login form and prepare a sign-in card with its CAPTCHA, then retrieve verified current-semester attendance after authentication.", timezone: "Asia/Kolkata", options: [
    { id: "automatic", label: "Act automatically", description: "Let the agent choose suitable connected tools or an available browser and work autonomously.", available: true },
    { id: "playwright", label: "Local Playwright", description: "Use a browser window on the computer running this app. You can take over there for website login.", available: true },
    { id: "steel", label: "Cloud Steel", description: "Use a cloud browser with a live view. You can take over in the browser for website login.", available: true },
  ] };
  const root = process.cwd(), origin = "https://captcha-card.test";
  const evidence = resolve(root, "output/playwright/captcha-card-review");
  const capture = process.env.AEVLO_CAPTURE_LOGIN_REVIEW === "1";
  if (capture) await mkdir(evidence, { recursive: true });
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "captcha-card-fixture.tsx", contents: `
      import React, { useState, useSyncExternalStore } from "react";
      import { createRoot } from "react-dom/client";
      import { BrowserProvider } from "./components/custom/agent-space/browser-provider";
      import { ChatPanel } from "./components/custom/agent-space/chat-panel";
      import { createAgentChatSession } from "./hooks/use-agent-chat";
      const gates = [];
      let seeded = false;
      const session = createAgentChatSession("${agentId}", (url, options) => {
        if (!seeded) { seeded = true; return Promise.resolve(Response.json(location.pathname === "/method" ? {response:"Choose a method to continue.",executionChoice:${JSON.stringify(choice)}} : {response:"Sign in to continue.",browserLogin:location.pathname === "/no-captcha" ? ${JSON.stringify({ ...challenge, provider: "playwright", captcha: undefined })} : ${JSON.stringify(challenge)}})); }
        return new Promise(resolve => gates.push({url,body:JSON.parse(options.body),resolve}));
      });
      session.send("Check attendance.");
      window.captchaFixture = { gates, session };
      function Fixture() {
        const state = useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
        const signInOnly = location.pathname === "/routine";
        const messages = signInOnly ? state.messages.map(message => message.browserLogin ? { ...message, source: { type: "routine", runId: "fixture-routine", name: "Attendance routine" } } : message) : state.messages;
        const [disabled, setDisabled] = useState(false);
        window.captchaFixture.setDisabled = setDisabled;
        return <main><h1>GLA Attendance Assistant</h1>
          <ChatPanel agentId="${agentId}" agent={{agentId:"${agentId}",name:"Attendance",description:"",agentImage:"",tools:[]}}
            active messages={messages} example={false} pending={disabled || state.pending || state.browserLoginPending} error={state.error} dirty={false} capacityReached={false} draft=""
            onDraft={()=>{}} onSend={session.send} onChooseExecution={session.chooseExecution}
            onSubmitBrowserLogin={signInOnly ? async (_challenge, _username, _password, clearCredentials) => { clearCredentials(); return { ok: true, verificationRequired: false, continued: false, ...(window.captchaFixture.unavailable ? { page: null, message: "The browser page could not be read after submission. Check the selected browser and continue without submitting again." } : { page: ${JSON.stringify(observation)} }) }; } : session.submitBrowserLogin}
            getBrowserLoginResult={session.getBrowserLoginResult}
            onContinueBrowserLogin={signInOnly ? id => { window.captchaFixture.continued = id; return true; } : session.continueBrowserLogin}
            onExample={()=>{}} onRetry={session.retry} onNewConversation={()=>{}} />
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
  async function open(width, dark, failFirst = false, method = false, withoutCaptcha = false, holdImage = false, routine = false) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    const errors = [], imageUrls = [];
    let imageAttempts = 0;
    let releaseImage;
    const imageGate = new Promise(resolve => { releaseImage = resolve; });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "Fixture never calls an external service.");
      if (url.pathname === "/api/agent/browser/login/captcha") {
        imageUrls.push(url.href); imageAttempts++;
        assert.equal(url.searchParams.get("agentId"), agentId); assert.equal(url.searchParams.get("id"), challenge.id); assert.equal(url.searchParams.get("provider"), "steel");
        if (holdImage) await imageGate;
        return failFirst && imageAttempts === 1 ? route.fulfill({ status: 409, json: { error: "Expired fixture" }, headers: { "Cache-Control": "no-store" } }) : route.fulfill({ contentType: "image/png", body: png, headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/agent/browser") return route.fulfill({ json: { browser: receipt } });
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: globalCss + componentCss });
      if (url.pathname === "/fonts/Manrope.ttf") return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve(root, "fonts/Manrope.ttf")) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:Manrope;src:url('/fonts/Manrope.ttf')}body{margin:0;background:var(--background);color:var(--foreground);font-family:Manrope,sans-serif}main{box-sizing:border-box;display:flex;flex-direction:column;height:850px;max-width:760px;margin:16px auto;padding:0 12px}h1{font-size:22px;font-weight:650;margin:12px 16px}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin + (routine ? "/routine" : method ? "/method" : withoutCaptcha ? "/no-captcha" : "/"), { waitUntil: "domcontentloaded" });
    return { page, errors, imageUrls, releaseImage, attempts: () => imageAttempts };
  }
  await t.test("an idle browser closure removes pending sign-in controls and clears detached fields", async () => {
    for (const routine of [false, true]) {
      const f = await open(390, false, false, false, false, false, routine);
      await f.page.getByRole("textbox", { name: "Username or account ID", exact: true }).fill("fixture-student");
      await f.page.getByRole("button", { name: "Next", exact: true }).click();
      await f.page.locator('input[type="password"]').fill("fixture-password");
      await f.page.getByRole("button", { name: "Next", exact: true }).click();
      await f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true }).fill("TEST42");
      await f.page.evaluate(() => { window.closedCardInputs = [...document.querySelectorAll('form[aria-label^="Sign in"] input')]; });
      await f.page.evaluate(closed => window.captchaFixture.session.synchronizeBrowserStatus(closed), { ...receipt, status: "expired", sessionId: null, closedSessionId: receipt.sessionId, closeReason: "inactivity", message: "The browser closed after 10 minutes without activity. Its saved login profile has been kept." });
      const card = f.page.locator(`ol [data-agent-browser-login-id="${challenge.id}"]`);
      await card.waitFor();
      assert.match(await card.innerText(), /closed after 10 minutes without activity/);
      assert.equal(await card.locator("input").count(), 0);
      assert.equal(await card.getByRole("button").count(), 0, "A closed card cannot verify or continue its old browser.");
      assert.equal(await f.page.locator('[data-agent-input-dock]').count(), 0);
      assert.equal(await f.page.evaluate(() => window.closedCardInputs.every(input => input.value === "")), true);
      assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0);
      assert.deepEqual(f.errors, []);
      report.checks.push({ routine, idleClosure: true, fieldsCleared: true, oldContinuationUnavailable: true });
      await f.page.close();
    }
  });
  await t.test("a submitted routine card verifies sign-in with the browser kept open before a separate Run now", async () => {
    const f = await open(390, false, false, false, false, false, true);
      await f.page.getByRole("textbox", { name: "Username or account ID", exact: true }).fill("fixture-student");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    await f.page.locator('input[type="password"]').fill("fixture-password");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    const captcha = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
    await captcha.fill("TEST42");
    await captcha.press("Enter");
    const form = f.page.locator(`[data-agent-browser-login-id="${challenge.id}"]`);
    await form.getByRole("status").waitFor();
    const status = await form.getByRole("status").innerText();
    assert.match(status, /verify sign-in/i);
    assert.match(status, /browser.*open/i);
    assert.doesNotMatch(status, /save.*profile/i);
    assert.match(status, /Run now separately/i);
    await form.getByRole("heading", { name: "Page observed after submission", exact: true }).waitFor();
    assert.match(await form.innerText(), /Student Corner/);
    assert.match(await form.innerText(), /Current semester/);
    assert.equal(await form.getByRole("link", { name: observation.url, exact: true }).getAttribute("href"), observation.url);
    assert.equal(await form.locator("time").getAttribute("dateTime"), observation.observedAt);
    assert.equal(await f.page.evaluate(() => window.observationExecuted), undefined);
    assert.equal(await form.getByRole("button", { name: "Continue task", exact: true }).count(), 0);
    await form.getByRole("button", { name: "Verify sign-in", exact: true }).click();
    assert.equal(await f.page.evaluate(() => window.captchaFixture.continued), challenge.id);
    assert.deepEqual(f.errors, []);
    report.checks.push({ routineSignInOnlyWording: true, separateRunNow: true, pageErrors: f.errors });
    await f.page.close();
  });
  await t.test("submitted card reports an unavailable page read without claiming login failed or repeating sign-in", async () => {
    const f = await open(390, false, false, false, false, false, true);
    await f.page.evaluate(() => { window.captchaFixture.unavailable = true; });
      await f.page.getByRole("textbox", { name: "Username or account ID", exact: true }).fill("fixture-student");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    await f.page.locator('input[type="password"]').fill("fixture-password");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    const captcha = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
    await captcha.fill("TEST42");
    await captcha.press("Enter");
    const form = f.page.locator(`[data-agent-browser-login-id="${challenge.id}"]`);
    await form.getByText("The browser page could not be read after submission. Check the selected browser and continue without submitting again.", { exact: true }).waitFor();
    assert.equal(await form.getByRole("heading", { name: "Page observed after submission", exact: true }).count(), 0);
    assert.equal(await form.locator("input").count(), 0);
    assert.deepEqual(f.errors, []);
    await f.page.close();
  });
  for (const disableWhileLoading of [false, true]) {
    await t.test(`CAPTCHA focus waits for its image${disableWhileLoading ? " and disabled fieldset" : ""}`, async () => {
      const f = await open(390, false, false, false, false, true);
      const user = f.page.getByRole("textbox", { name: "Username or account ID", exact: true });
      const password = f.page.locator('input[type="password"]');
      const answer = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
      await user.fill("fixture-student");
      await user.press("Enter");
      await password.fill("fixture-password");
      await password.press("Enter");
      assert.equal(await answer.isVisible(), true);
      assert.equal(await answer.isDisabled(), true, "The CAPTCHA remains unavailable while its image is held.");
      if (disableWhileLoading) {
        await f.page.evaluate(() => window.captchaFixture.setDisabled(true));
        await f.page.waitForFunction(() => document.querySelector('form[aria-label^="Sign in"] fieldset').disabled);
      }
      f.releaseImage();
      await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').disabled);
      if (disableWhileLoading) {
        assert.equal(await answer.isDisabled(), true, "A disabled fieldset still blocks focus after the image loads.");
        assert.equal(await answer.evaluate(input => input === document.activeElement), false);
        await f.page.evaluate(() => window.captchaFixture.setDisabled(false));
      }
      await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').matches(":disabled"));
      assert.equal(await answer.evaluate(input => input === document.activeElement), true, "Pending step focus lands on the enabled CAPTCHA.");
      assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0);
      assert.deepEqual(f.errors, []);
      report.checks.push({ delayedImageFocus: true, disableWhileLoading, pageErrors: f.errors });
      await f.page.close();
    });
  }
  await t.test("credential Enter ignores modifiers and IME confirmation", async () => {
    const f = await open(390, false);
    const user = f.page.getByRole("textbox", { name: "Username or account ID", exact: true });
    await user.fill("fixture-student");
    for (const ignored of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      await user.dispatchEvent("keydown", { key: "Enter", ...ignored });
      assert.equal(await user.isVisible(), true, "Modified Enter and IME confirmation keep the current credential step.");
      assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0);
    }
    assert.deepEqual(f.errors, []);
    report.checks.push({ credentialModifierGuards: true, pageErrors: f.errors });
    await f.page.close();
  });
  await t.test("credential Enter consumes repeats without advancing or submitting", async () => {
    const f = await open(390, false);
    const user = f.page.getByRole("textbox", { name: "Username or account ID", exact: true });
    const password = f.page.locator('input[type="password"]');
    const answer = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
    await user.fill("fixture-student");
    await user.press("Enter");
    await password.fill("fixture-password");
    const repeatPrevented = await password.evaluate(input => !input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true })));
    assert.equal(repeatPrevented, true, "Repeated Enter is consumed to suppress native form submission.");
    assert.equal(await password.isVisible(), true, "Holding Enter does not advance an already entered step.");
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0);
    await password.press("Enter");
    await answer.fill("TEST42");
    await answer.dispatchEvent("keydown", { key: "Enter", repeat: true });
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0, "Repeated Enter cannot submit filled credentials.");
    await answer.press("Enter");
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.deepEqual(f.errors, []);
    report.checks.push({ credentialRepeatGuards: true, pageErrors: f.errors });
    await f.page.close();
  });
  for (const [width, dark] of [[1440, false], [1440, true], [320, false], [320, true]]) {
    const f = await open(width, dark);
    const user = f.page.getByRole("textbox", { name: "Username or account ID", exact: true });
    const password = f.page.locator('input[type="password"]');
    const answer = f.page.getByRole("textbox", { name: "CAPTCHA text", exact: true });
    await user.waitFor();
    assert.equal(await f.page.getByRole("navigation", { name: "Sign-in steps" }).count(), 1);
    assert.equal(await password.isVisible(), false);
    assert.equal(await answer.isVisible(), false);
    await user.press("Enter");
    assert.equal(await user.isVisible(), true, "An empty username cannot advance.");
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0);
    await user.fill("fixture-student");
    await user.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    assert.equal(await password.isVisible(), false, "IME confirmation does not advance the card.");
    await user.press("Enter");
    assert.equal(await password.isVisible(), true);
    assert.equal(await password.evaluate(input => input === document.activeElement), true);
    await password.fill("fixture-password");
    await f.page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await user.inputValue(), "fixture-student");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    assert.equal(await password.inputValue(), "fixture-password");
    await f.page.getByRole("button", { name: "Dismiss sign-in card and write a message", exact: true }).click();
    assert.equal(await password.isVisible(), false);
    await f.page.getByRole("button", { name: "Show sign-in card", exact: true }).click();
    assert.equal(await password.inputValue(), "fixture-password");
    await password.press("Enter");
    assert.equal(await answer.isVisible(), true);
    await answer.press("Enter");
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 0, "An empty CAPTCHA never submits sign-in values.");
    assert.equal(await f.page.getByRole("button", { name: "CAPTCHA", exact: true }).getAttribute("aria-current"), "step");
    await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').disabled);
    assert.equal(await answer.isEnabled(), true);
    assert.equal(f.imageUrls.length, 1); assert.equal(f.imageUrls[0].includes("_next/image"), false);
    const metrics = await f.page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth,
      controls: [...document.querySelectorAll("form input, form button")].map(el => { const r = el.getBoundingClientRect(); return { height: r.height, x: r.x, right: r.right }; }).filter(r => r.height > 0),
      captchaVisible: (() => { const input = document.querySelector('[id^="browser-login-captcha-"]').getBoundingClientRect(); const area = document.querySelector('form[aria-label^="Sign in"] fieldset').getBoundingClientRect(); return input.top >= area.top && input.bottom <= area.bottom; })() }));
    assert.ok(metrics.documentWidth <= width); for (const control of metrics.controls) { assert.ok(control.height >= (width <= 480 ? 44 : 32)); assert.ok(control.x >= 0 && control.right <= width); }
    assert.equal(metrics.captchaVisible, true, "The current CAPTCHA input is fully visible in the card.");
    assert.equal(await f.page.locator(`[data-agent-input-dock="${challenge.id}"] [data-agent-browser-login-id]`).count(), 1);
    assert.equal(await f.page.locator('ol [data-agent-browser-login-id]').count(), 0);
    const file = resolve(evidence, `${width}-${dark ? "dark" : "light"}.png`);
    if (capture) { await f.page.screenshot({ path: file }); report.captures.push({ file, capturedAt: new Date().toISOString(), width, theme: dark ? "dark" : "light" }); }
    await answer.fill("TEST42");
    await f.page.evaluate(() => { window.originalInputs = [...document.querySelectorAll("form input")]; });
    await answer.press("Enter");
    assert.equal(await f.page.getByRole("button", { name: "Submit", exact: true }).getAttribute("aria-current"), "step");
    await f.page.evaluate(() => document.querySelector('form[aria-label^="Sign in"]').requestSubmit());
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.equal(await f.page.evaluate(() => { const b = window.captchaFixture.gates[0].body; return b.username === "fixture-student" && b.password === "fixture-password" && b.captcha === "TEST42"; }), true);
    await f.page.evaluate(({receipt, observation}) => window.captchaFixture.gates[0].resolve(Response.json({ browser: receipt, submitted: true, verificationRequired: false, page: observation })), {receipt, observation});
    await f.page.waitForFunction(() => window.captchaFixture.gates.length === 2);
    const observedCard = f.page.locator(`ol [data-agent-browser-login-id="${challenge.id}"]`);
    await observedCard.getByRole("heading", { name: "Page observed after submission", exact: true }).waitFor();
    assert.match(await observedCard.innerText(), /Current semester/);
    assert.doesNotMatch(await observedCard.innerText(), /This sign-in request has been replaced/);
    assert.equal(await f.page.evaluate(() => window.observationExecuted), undefined);
    assert.equal(await f.page.evaluate(() => window.originalInputs.every(input => input.value === "")), true);
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 2);
    assert.equal(await f.page.evaluate(() => { const text = JSON.stringify(window.captchaFixture.session.getSnapshot()) + JSON.stringify(window.captchaFixture.gates[1].body); return ["fixture-student", "fixture-password", "TEST42"].some(secret => text.includes(secret)); }), false);
    await f.page.evaluate(() => window.captchaFixture.gates[1].resolve(Response.json({ response: "Portal check complete." })));
    assert.deepEqual(f.errors, []); report.checks.push({ width, dark, metrics, oneSubmission: true, fieldsCleared: true, automaticContinuation: true, pageErrors: f.errors });
    await f.page.close();
  }
  {
    const f = await open(390, false, false, false, true);
    await f.page.getByRole("textbox", { name: "Username or account ID", exact: true }).fill("fixture-student");
    await f.page.getByRole("button", { name: "Next", exact: true }).click();
    const password = f.page.locator('input[type="password"]');
    await password.fill("fixture-password");
    assert.equal(await f.page.getByRole("button", { name: "CAPTCHA", exact: true }).count(), 0);
    await password.press("Enter");
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.equal(await f.page.getByRole("button", { name: "Submit", exact: true }).getAttribute("aria-current"), "step");
    assert.equal(await f.page.evaluate(() => { const body = window.captchaFixture.gates[0].body; return body.provider === "playwright" && body.username === "fixture-student" && body.password === "fixture-password" && !("captcha" in body); }), true);
    await f.page.evaluate(() => document.querySelector('form[aria-label^="Sign in"]').requestSubmit());
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.deepEqual(f.errors, []);
    report.checks.push({ withoutCaptcha: true, provider: "playwright", oneSubmission: true, pageErrors: f.errors });
    await f.page.close();
  }
  for (const [width, dark] of [[1440, false], [1440, true], [320, false], [320, true]]) {
    const f = await open(width, dark, false, true);
    const card = f.page.locator(`[data-agent-input-dock="${choice.id}"] [data-agent-execution-choice-id]`);
    await card.waitFor();
    assert.equal(await f.page.locator('ol [data-agent-execution-choice-id]').count(), 0);
    assert.equal(await card.getByRole("button", { name: /^Cloud Steel/ }).isEnabled(), true);
    assert.ok(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const file = resolve(evidence, `method-${width}-${dark ? "dark" : "light"}.png`);
    if (capture) { await f.page.screenshot({ path: file }); report.captures.push({ file, capturedAt: new Date().toISOString(), width, theme: dark ? "dark" : "light", kind: "method" }); }
    await f.page.getByRole("button", { name: "Dismiss method choices and write a message", exact: true }).click();
    await f.page.getByRole("button", { name: "Choose how to run this task", exact: true }).click();
    await card.getByRole("button", { name: /^Cloud Steel/ }).click();
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates.length), 1);
    assert.equal(await f.page.evaluate(() => window.captchaFixture.gates[0].body.executionMode), "steel");
    assert.equal(await f.page.locator('[data-agent-input-dock]').count(), 0);
    const completed = f.page.locator(`[data-agent-execution-choice-id="${choice.id}"]`);
    assert.match(await completed.innerText(), /Cloud Steel selected\./);
    assert.equal(await completed.getByRole("button").count(), 0);
    assert.deepEqual(f.errors, []);
    report.checks.push({ width, dark, methodDock: true, oneSelection: true, compactCompletion: true, pageErrors: f.errors });
    await f.page.close();
  }
  const f = await open(390, true, true);
  await f.page.getByRole("textbox", { name: "Username or account ID", exact: true }).fill("fixture-student");
  await f.page.getByRole("button", { name: "Next", exact: true }).click();
  await f.page.locator('input[type="password"]').fill("fixture-password");
  await f.page.getByRole("button", { name: "Next", exact: true }).click();
  await f.page.getByRole("button", { name: "Retry image", exact: true }).waitFor();
  assert.equal(await f.page.getByRole("button", { name: "Sign in and continue", exact: true }).isDisabled(), true);
  assert.equal(await f.page.getByRole("button", { name: "Get new sign-in card", exact: true }).isEnabled(), true);
  await f.page.getByRole("button", { name: "Retry image", exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('[id^="browser-login-captcha-"]').disabled);
  assert.equal(f.attempts(), 2); assert.deepEqual(f.errors, []);
  report.checks.push({ recovery: "Image retry succeeds; stale-image recovery action is available.", pageErrors: f.errors });
  if (capture) await writeFile(resolve(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
});
