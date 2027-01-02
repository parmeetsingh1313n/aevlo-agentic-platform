import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { prepareCredentialSafeMessage } = loadModule("lib/credential-privacy.ts");
const { captureBrowserCaptchaImage, createBrowserLoginManager, fillBrowserLoginForm, inspectBrowserLoginForm, revealBrowserLoginModal } =
  loadModule("lib/browser-login.ts");
const owner = ["test@example.com", "12345678-1234-4234-8234-123456789abc", "playwright"];
const portal = "https://student.example.com/gla8085";
const username = "fixture-student";
const password = "fixture+secret!";

// Synthetic portal. Chromium stays offline and every request is handled in this process.
async function localPortal(t, verification = false) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  const submissions = [];
  const html = `<!doctype html><title>GLA8085 test portal</title>
    <button type="button" data-toggle="modal" data-target="#student" onclick="document.querySelector('#student').hidden=false">Log in</button>
    <div id="student" role="dialog" hidden>
      <form method="post" action="/gla8085/dashboard">
        <label>Roll No / Registration No. <input name="username"></label>
        <label>Password <input name="userpass" type="password"></label>
        ${verification ? '<img alt="Captcha" src="/gla8085/captcha.png"><input id="LCaptcha" placeholder="Enter Captcha">' : ""}
        <button type="submit">Login</button>
      </form>
    </div>`;
  await page.route("**/*", async route => {
    const request = route.request();
    if (request.url() === `${portal}/login` && request.method() === "GET") {
      return route.fulfill({ contentType: "text/html", body: html });
    }
    if (request.url() === `${portal}/captcha.png` && verification) {
      const body = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#dddddd" } }).png().toBuffer();
      return route.fulfill({ contentType: "image/png", body });
    }
    if (request.method() === "POST") {
      submissions.push(request.url());
      const fields = new URLSearchParams(request.postData());
      if (!verification && request.url() === `${portal}/dashboard` &&
          fields.get("username") === username && fields.get("userpass") === password) {
        // Deliberately echo synthetic values to exercise the post-login observation filter.
        return route.fulfill({ contentType: "text/html", body: `<title>Welcome ${username}</title>
          <main>Overall attendance 86.36%. ${username} ${encodeURIComponent(password)}</main>` });
      }
    }
    return route.abort();
  });
  await page.goto(`${portal}/login`);
  assert.equal(await revealBrowserLoginModal(page), true);
  const manager = createBrowserLoginManager(async (_email, _agent, provider, _signal, run) => run({
    session: { provider, sessionId: "fixture-session", status: "running" },
    readForm: () => inspectBrowserLoginForm(page),
    captureCaptcha: form => captureBrowserCaptchaImage(page, form),
    submit: (form, credentials) => fillBrowserLoginForm(page, form, credentials),
    readPage: async () => ({
      url: page.url(), title: await page.title(), text: await page.locator("body").innerText(),
      observedAt: new Date().toISOString(),
    }),
  }));
  return { manager, submissions, page };
}

test("local GLA portal accepts a private chat login once and returns redacted attendance", async t => {
  const { manager, submissions } = await localPortal(t);
  const message = prepareCredentialSafeMessage(`Check attendance on ${portal}/login Username: ${username} Password: ${password}`);
  assert.equal(message.safe && message.redacted, true);
  const challenge = await manager.prepare(...owner);
  assert.equal(challenge.origin, message.credentials.origin);
  const input = { id: challenge.id, username: message.credentials.username, password: message.credentials.password };
  const result = await manager.submit(...owner, input);
  assert.equal(result.submitted, true);
  assert.equal(result.verificationRequired, false);
  assert.equal(result.page.url, `${portal}/dashboard`);
  assert.equal(result.page.title, "Welcome [redacted]");
  assert.match(result.page.text, /Overall attendance 86\.36%/);
  for (const secret of [username, password, encodeURIComponent(password)]) {
    assert.equal(JSON.stringify([message.text, challenge, result]).includes(secret), false);
  }
  await assert.rejects(manager.submit(...owner, input), { code: "BROWSER_LOGIN_STALE" });
  assert.deepEqual(submissions, [`${portal}/dashboard`]);
});

test("local GLA image verification leaves the sign-in card pending without a submission", async t => {
  const { manager, submissions, page } = await localPortal(t, true);
  const challenge = await manager.prepare(...owner);
  assert.equal(challenge.captcha?.kind, "image");
  await assert.rejects(manager.submit(...owner, { id: challenge.id, username, password }), { code: "BROWSER_LOGIN_INPUT" });
  assert.ok((await manager.captureCaptcha(...owner, challenge.id)).byteLength > 0);
  assert.equal(await page.locator('input[type="password"]').inputValue(), "");
  assert.deepEqual(submissions, []);
});
