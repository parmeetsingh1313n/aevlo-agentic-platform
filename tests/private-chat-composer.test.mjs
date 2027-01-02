import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

const origin = "https://student.example.com";
const pair = "Username: fixture-student Password: fixture-secret!";

test("private chat sign-in separates browser credentials from the chat payload", async t => {
  const bundle = await build({
    bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic",
    loader: { ".css": "local-css" }, define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: "var process = { env: { NODE_ENV: 'production' } };" },
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { BrowserProvider } from "./components/custom/agent-space/browser-provider";
      import { ChatComposer } from "./components/custom/agent-space/chat-composer";
      const agentId = "12345678-1234-4234-8234-123456789abc";
      const challenge = { id: agentId, provider: "steel", sessionId: "fixture-session",
        origin: "${origin}", siteLabel: "student.example.com", captcha: { kind: "image" } };
      window.sent = [];
      function Fixture() {
        const [draft, setDraft] = useState("");
        const [initial, setInitial] = useState();
        return <BrowserProvider agentId={agentId} agentName="Attendance">
          <ChatComposer agentId={agentId} active draft={draft} onDraft={setDraft}
            browserLogin={location.pathname === "/saved" ? {...challenge, savedLogin: true} : location.pathname === "/card" ? challenge : undefined}
            initialPrivateLogin={initial}
            onSend={(message, docs, credentials) => {
              window.sent.push({message, docs, credentials});
              if (!message) setInitial(credentials);
              return true;
            }}
            onSubmitBrowserLogin={async (_, username, password, clear, captcha, rememberLogin) => {
              window.signIn = {username, password, captcha, rememberLogin};
              clear();
              return {ok: true, verificationRequired: false, continued: true, ...(rememberLogin ? {
                message: "Sign-in was submitted. Sign-in details saved for this agent on Cloud Steel.",
                page: {url: "${origin}/dashboard", title: "Attendance", text: "", observedAt: new Date().toISOString()},
              } : {})};
            }} />
        </BrowserProvider>;
      }
      createRoot(document.getElementById("app")).render(<Fixture />);
    ` },
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, "https://fixture.example.com");
    if (url.pathname === "/app.js") return route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles.find(f => f.path.endsWith(".js")).text });
    if (url.pathname === "/api/agent/browser/login/captcha") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"/>' });
    if (url.pathname === "/api/agent/browser") return route.fulfill({ json: {} });
    return route.fulfill({ contentType: "text/html", body: '<div id="app"></div><script src="/app.js"></script>' });
  });
  const draft = page.getByLabel("Message your agent");
  const send = page.getByRole("button", { name: "Send message" });
  const remember = page.getByRole("checkbox", { name: /Remember sign-in/ });
  const site = page.getByLabel("Sign-in website");
  const lastSent = () => page.evaluate(() => window.sent.at(-1));

  await page.goto("https://fixture.example.com");
  assert.deepEqual(errors, []);
  await draft.fill(`/docs read this ${pair}`);
  assert.equal(await send.isEnabled(), false);
  await draft.fill(`Check attendance. ${pair}`);
  assert.equal(await send.isEnabled(), false);
  await site.fill("http://student.example.com");
  assert.equal(await send.isEnabled(), false);
  await site.fill(origin + "/login");
  assert.equal(await remember.isChecked(), true);
  await remember.click();
  await send.click();
  const first = await lastSent();
  assert.match(first.message, /Check attendance/);
  assert.doesNotMatch(first.message, /fixture-student|fixture-secret/);
  assert.equal(first.docs, undefined);
  assert.deepEqual(first.credentials, { username: "fixture-student", password: "fixture-secret!", origin, rememberLogin: false });
  assert.equal(await draft.inputValue(), "");

  await page.getByRole("button", { name: "Attach private sign-in" }).click();
  await site.fill(origin);
  await page.getByLabel("Username", { exact: true }).fill("fixture-student");
  await page.getByLabel("Password", { exact: true }).fill("fixture-secret!");
  await draft.fill("Read attendance.");
  await draft.press("Enter");
  const attached = await lastSent();
  assert.equal(attached.message, "Read attendance.");
  assert.deepEqual(attached.credentials, { ...first.credentials, rememberLogin: true });
  assert.equal(await page.locator('input[type="password"]').count(), 0);

  await page.goto("https://fixture.example.com/card");
  await draft.fill(`Login to https://other.example.com ${pair}`);
  assert.equal(await send.isEnabled(), false);
  await draft.fill(pair);
  await remember.click();
  await send.click();
  assert.equal((await lastSent()).message, "");
  const captcha = page.getByLabel("CAPTCHA text", { exact: true });
  await captcha.waitFor();
  assert.equal(await remember.isChecked(), false);
  assert.doesNotMatch(await page.content(), /fixture-student|fixture-secret/);
  assert.equal(await page.evaluate(() => window.signIn), undefined);
  await captcha.fill("manual-fixture");
  await captcha.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.signIn), {
    username: "fixture-student", password: "fixture-secret!", captcha: "manual-fixture", rememberLogin: false,
  });

  await page.goto("https://fixture.example.com/saved");
  await captcha.waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  assert.equal(await remember.count(), 0);
  await captcha.fill("manual-fixture");
  await captcha.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.signIn), {
    username: "", password: "", captcha: "manual-fixture", rememberLogin: false,
  });

  await page.reload();
  await page.getByRole("button", { name: "Use a different sign-in" }).click();
  const user = page.getByLabel("Username or account ID");
  await user.fill("alternate");
  await user.press("Enter");
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("alternate-secret!");
  await password.press("Enter");
  await captcha.fill("manual-fixture");
  await captcha.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.signIn), {
    username: "alternate", password: "alternate-secret!", captcha: "manual-fixture", rememberLogin: true,
  });
  await page.getByText("Sign-in details saved for this agent on Cloud Steel.", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
