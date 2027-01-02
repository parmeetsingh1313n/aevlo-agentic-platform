import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { inspectBrowserLoginForm, revealBrowserLoginModal, fillBrowserLoginForm, createBrowserLoginManager, captureBrowserCaptchaImage, createBrowserCaptchaHandler, createBrowserLoginHandler } = loadModule("lib/browser-login.ts");
const { BrowserLoginCard } = loadModule("components/custom/agent-space/browser-login-card.tsx");
const { BrowserProvider } = loadModule("components/custom/agent-space/browser-provider.tsx");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const origin = "https://student.example.test";
const email = "login-fixture@example.test";
const agentId = "12345678-1234-4234-8234-123456789abc";
const captchaPng = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#bf563a" } }).png().toBuffer();
const imageLogin = () => scriptLogin(false).replace('<a id="login-control"', '<div><input id="LCaptcha" placeholder="Enter Captcha"><i class="fa fa-refresh new-captcha" style="display:inline-block;width:16px;height:16px"></i><div class="for-captcha"><img id="LImgCaptcha" src="/captcha.png" width="120" height="40"></div></div><a id="login-control"');

test("a sign-in card identifies its originating browser without retaining form details", async () => {
  const form = { origin, url: `${origin}/Main/Index`, documentId: "private-document", fingerprint: "private-fingerprint", verificationRequired: false };
  const manager = createBrowserLoginManager(async (_email, _agentId, _provider, _signal, run) => run({
    session: { provider: "steel", sessionId: "fixture-owned-session", status: "running" }, readForm: async () => form,
  }));
  const challenge = await manager.prepare(email, agentId, "steel");
  assert.equal(challenge.sessionId, "fixture-owned-session");
  assert.equal(JSON.stringify(challenge).includes("private-"), false);
});

// Mirrors the observed GLA controls, with synthetic values and no portal requests.
const scriptLogin = (captcha = true) => `<!doctype html><html><body>
  <form id="student-login"><h2>Login</h2>
    <input name="username" id="username" placeholder="Roll No / Registration No.">
    <input name="userpass" id="userpass" type="password" placeholder="Password">
    ${captcha ? '<input id="LCaptcha" placeholder="Enter Captcha"><img alt="Captcha">' : ''}
    <a id="login-control" class="log-in-btn">Login</a>
    <a href="#forgot">Forgot password</a>
  </form><script>window.loginAttempts = 0; document.querySelector('#login-control').addEventListener('click', () => { window.loginAttempts++; fetch('/login', { method: 'POST' }); });</script></body></html>`;

async function withPage(html, run) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.route("**/*", route => {
      requests.push({ url: route.request().url(), method: route.request().method() });
      if (new URL(route.request().url()).pathname === "/captcha.png") return route.fulfill({ contentType: "image/png", headers: { "Cache-Control": "no-store" }, body: captchaPng });
      return route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto(`${origin}/Main/Index`);
    return await run(page, requests);
  } finally { await browser.close(); }
}

test("sign-in returns the page observed after one submission without exposing submitted values", async () => {
  const form = { origin, url: `${origin}/Main/Index`, documentId: "fixture", fingerprint: "fixture", verificationRequired: false };
  let insideSession = false, submitted = 0, reads = 0;
  const manager = createBrowserLoginManager(async (_email, _agentId, _provider, _signal, run) => {
    insideSession = true;
    try { return await run({ session: { provider: "steel", sessionId: "fixture", status: "running" }, readForm: async () => form,
      submit: async () => { submitted++; return { submitted: true, verificationRequired: true }; },
      readPage: async () => { assert.equal(insideSession, true); assert.equal(submitted, 1); reads++; return {
        url: "https://student.example.test/Home/Index?token=private#session", title: "Student Corner synthetic-password",
        text: "Welcome synthetic-user. synthetic-password CAPTCHA fixture-answer. " + "x".repeat(2500), observedAt: "2026-12-08T08:13:00.000Z",
      }; },
    }); } finally { insideSession = false; }
  });
  const challenge = await manager.prepare(email, agentId, "steel");
  const result = await manager.submit(email, agentId, "steel", { id: challenge.id, username: "synthetic-user", password: "synthetic-password", captcha: "fixture-answer" });
  assert.equal(result.submitted, true); assert.equal(result.verificationRequired, true);
  assert.equal(result.page.url, "https://student.example.test/Home/Index");
  assert.equal(result.page.observedAt, "2026-12-08T08:13:00.000Z");
  assert.match(result.page.title, /Student Corner/); assert.match(result.page.text, /Welcome/);
  assert.ok(result.page.text.length <= 2000); assert.ok(result.page.title.length <= 300);
  for (const secret of ["synthetic-user", "synthetic-password", "fixture-answer"]) assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(reads, 1); assert.equal(submitted, 1);
  await assert.rejects(manager.submit(email, agentId, "steel", { id: challenge.id, username: "synthetic-user", password: "synthetic-password" }), error => error.code === "BROWSER_LOGIN_STALE");
});

test("an unavailable page after sign-in preserves the one submitted action", async () => {
  const form = { origin, url: `${origin}/Main/Index`, documentId: "fixture", fingerprint: "fixture", verificationRequired: false };
  let submitted = 0;
  const manager = createBrowserLoginManager(async (_email, _id, _provider, _signal, run) => run({
    session: { provider: "steel", sessionId: "fixture", status: "running" }, readForm: async () => form,
    submit: async () => { submitted++; return { submitted: true, verificationRequired: false }; },
    readPage: async () => { throw new Error("private provider failure synthetic-password"); },
  }));
  const challenge = await manager.prepare(email, agentId, "steel");
  const result = await manager.submit(email, agentId, "steel", { id: challenge.id, username: "synthetic-user", password: "synthetic-password" });
  assert.equal(result.submitted, true); assert.equal(result.verificationRequired, false); assert.equal(result.page, null);
  assert.match(result.message, /could not be read after submission/); assert.match(result.message, /without submitting again/);
  assert.equal(JSON.stringify(result).includes("synthetic-password"), false); assert.equal(submitted, 1);
  await assert.rejects(manager.submit(email, agentId, "steel", { id: challenge.id, username: "synthetic-user", password: "synthetic-password" }), error => error.code === "BROWSER_LOGIN_STALE");
});

test("the secure sign-in response includes the observed page and private cache headers", async () => {
  const page = { url: "https://student.example.test/Home/Index", title: "Student Corner", text: "Attendance", observedAt: "2026-12-08T08:13:00.000Z" };
  const handler = createBrowserLoginHandler({ getSession: async () => ({ user: { email } }), getAgent: async () => ({ agentId }),
    submit: async () => ({ session: { provider: "steel", status: "running" }, submitted: true, verificationRequired: false, message: "Submitted.", page }),
  });
  const response = await handler(new Request("https://app.example.test/api/agent/browser/login", { method: "POST",
    headers: { origin: "https://app.example.test", "content-type": "application/json" },
    body: JSON.stringify({ agentId, provider: "steel", id: agentId, username: "synthetic-user", password: "synthetic-password" }),
  }));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).page, page);
});

const modalLogin = imageLogin().replace('<form id="student-login">', '<a href="#!" data-toggle="modal" data-target="#modal1">Log In</a><div id="modal1" class="modal" hidden><form id="student-login">').replace('</form><script>', '</form></div><script>').replace('window.loginAttempts = 0;', 'window.loginAttempts = 0; window.openerAttempts = 0; document.querySelector("[data-toggle]").addEventListener("click", () => { window.openerAttempts++; document.querySelector("#modal1").hidden = false; });');
const coveredLogin = modalLogin.replace('<body>', '<body><div id="MyLoader" style="position:fixed;inset:0;z-index:2">Loading</div>');

test("a GLA-style hidden login modal opens without model planning, credentials or submission", async () => {
  await withPage(modalLogin, async (page, requests) => {
    assert.equal(await inspectBrowserLoginForm(page), null);
    assert.equal(await revealBrowserLoginModal(page), true);
    const form = await inspectBrowserLoginForm(page);
    assert.ok(form);
    assert.ok(form.captcha);
    assert.equal(await page.locator('#username').inputValue(), '');
    assert.equal(await page.locator('#userpass').inputValue(), '');
    assert.equal(await page.evaluate(() => window.loginAttempts), 0);
    assert.equal(await page.evaluate(() => window.openerAttempts), 1);
    assert.equal(await revealBrowserLoginModal(page), false, 'An already visible modal is never reopened.');
    assert.ok(requests.every(request => request.method === 'GET'));
  });
});

test("the login opener waits for a slow overlay to finish before a single normal click", async () => {
  await withPage(coveredLogin, async (page, requests) => {
    await page.evaluate(() => {
      window.coveredClicks = 0;
      document.addEventListener("click", () => { if (document.querySelector("#MyLoader")) window.coveredClicks++; });
      // The portal may stay covered after DOMContentLoaded and the old five-second click timeout.
      setTimeout(() => document.querySelector("#MyLoader").remove(), 5500);
    });
    assert.equal(await revealBrowserLoginModal(page), true);
    assert.deepEqual(await page.evaluate(() => [window.coveredClicks, window.openerAttempts, window.loginAttempts]), [0, 1, 0]);
    assert.ok((await inspectBrowserLoginForm(page))?.captcha);
    assert.ok(requests.every(request => request.method === "GET"));
  });
});

test("stopping while the login opener is covered cancels the pending action", async () => {
  await withPage(coveredLogin, async page => {
    const controller = new AbortController();
    const opening = revealBrowserLoginModal(page, controller.signal);
    const stop = setTimeout(() => controller.abort(), 200);
    try {
      await assert.rejects(opening, error => /abort/i.test(error.name + error.message));
    } finally { clearTimeout(stop); }
    await page.locator("#MyLoader").evaluate(element => element.remove());
    assert.deepEqual(await page.evaluate(() => [window.openerAttempts, window.loginAttempts]), [0, 0]);
    assert.equal(await page.locator("#modal1").isVisible(), false);
  });
});

test("modal discovery rejects submit controls, unrelated dialogs and ambiguous login targets", async () => {
  for (const opener of [
    '<button type="submit" data-toggle="modal" data-target="#modal1">Log In</button>',
    '<a href="https://foreign.example.test" data-toggle="modal" data-target="#modal1">Log In</a>',
    '<a href="#!" data-toggle="modal" data-target="#modal1">Delete account</a>',
  ]) {
    await withPage(`${opener}<div id="modal1" class="modal" hidden>${scriptLogin(false)}</div>`, async page => {
      assert.equal(await revealBrowserLoginModal(page), false);
      assert.equal(await inspectBrowserLoginForm(page), null);
    });
  }
  await withPage('<a href="#!" data-toggle="modal" data-target="#modal1">Log In</a><div id="modal1" class="modal" hidden>Public information</div>', async page => {
    assert.equal(await revealBrowserLoginModal(page), false);
  });
});

test("modal opening rechecks a discovered control before it can submit a credential form", async (t) => {
  const html = '<button id="opener" type="button" data-toggle="modal" data-target="#modal1">Log In</button><form id="existing-login" method="post" action="/login"><input name="username"><input type="password"></form><div id="modal1" class="modal" hidden><form><input name="username"><input type="password"></form></div><script>window.loginAttempts = 0; window.openerAttempts = 0; document.querySelector("#existing-login").addEventListener("submit", event => { event.preventDefault(); window.loginAttempts++; }); document.querySelector("#opener").addEventListener("click", () => { window.openerAttempts++; document.querySelector("#modal1").hidden = false; });</script>';
  await withPage(html, async (page, requests) => {
    const originalLocator = page.locator.bind(page);
    let changed = false;
    t.mock.method(page, "locator", (selector, ...options) => {
      const locator = originalLocator(selector, ...options);
      if (!selector.includes("data-toggle")) return locator;
      return new Proxy(locator, {
        get(target, property) {
          if (property === "evaluateAll") return async (...args) => {
            const candidates = await target.evaluateAll(...args);
            if (!changed) {
              changed = true;
              // A rerender preserves the node and modal target but changes its action.
              await page.evaluate(() => {
                const opener = document.querySelector("#opener");
                opener.type = "submit";
                document.querySelector("#existing-login").append(opener);
              });
            }
            return candidates;
          };
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    assert.equal(await revealBrowserLoginModal(page), false);
    assert.equal(await page.evaluate(() => window.loginAttempts), 0);
    assert.equal(await page.evaluate(() => window.openerAttempts), 0);
    assert.equal(await page.locator("#modal1").isVisible(), false);
    assert.ok(requests.every(request => request.method === "GET"));
  });
});

test("two distinct hidden login modals require an explicit choice before either opens", async () => {
  const html = '<a href="#!" data-toggle="modal" data-target="#modal1">Log In</a><a href="#!" data-toggle="modal" data-target="#modal2">Sign In</a><div id="modal1" class="modal" hidden><form><input name="username"><input type="password"></form></div><div id="modal2" class="modal" hidden><form><input name="username"><input type="password"></form></div><script>window.openerAttempts = 0; document.querySelectorAll("[data-toggle]").forEach(opener => opener.addEventListener("click", () => { window.openerAttempts++; document.querySelector(opener.dataset.target).hidden = false; }));</script>';
  await withPage(html, async page => {
    assert.equal(await revealBrowserLoginModal(page), false);
    assert.equal(await page.evaluate(() => window.openerAttempts), 0);
    assert.equal(await page.locator("#modal1").isVisible(), false);
    assert.equal(await page.locator("#modal2").isVisible(), false);
  });
});

test("GLA-style JavaScript login produces a credential card and fills inputs while CAPTCHA prevents submission", async () => {
  await withPage(scriptLogin(), async (page, requests) => {
    const form = await inspectBrowserLoginForm(page);
    assert.ok(form, "The visible username/password form must be recognized even with a JavaScript Login control.");
    assert.equal(form.verificationRequired, true);
    const session = { provider: "playwright", sessionId: "owned-fixture", status: "running" };
    const manager = createBrowserLoginManager(async (_email, _id, _provider, _signal, run) => run({
      session, readForm: () => inspectBrowserLoginForm(page),
      submit: (expected, values) => fillBrowserLoginForm(page, expected, values),
    }));
    const challenge = await manager.prepare(email, agentId, "playwright");
    const markup = renderToStaticMarkup(createElement(BrowserLoginCard, { challenge, onSubmit: async () => ({ ok: true, verificationRequired: true, continued: false }) }));
    assert.match(markup, /Username or account ID/);
    assert.match(markup, /type="password"/);
    const result = await manager.submit(email, agentId, "playwright", { id: challenge.id, username: "synthetic-student", password: "synthetic-password" });
    assert.equal(result.submitted, false);
    assert.equal(result.verificationRequired, true);
    assert.equal(await page.locator("#username").inputValue(), "synthetic-student");
    assert.equal(await page.locator("#userpass").inputValue(), "synthetic-password");
    assert.equal(await page.evaluate(() => window.loginAttempts), 0);
    assert.equal(requests.length, 1);
    assert.ok(!JSON.stringify({ challenge, result }).includes("synthetic-password"));
    await assert.rejects(manager.submit(email, agentId, "playwright", { id: challenge.id, username: "synthetic-student", password: "synthetic-password" }), error => error.code === "BROWSER_LOGIN_STALE");
  });
});

test("the owned credential challenge serves only its CAPTCHA crop and submits the user answer once", async () => {
  await withPage(imageLogin().replace("fetch('/login', { method: 'POST' });", "fetch('/login', { method: 'POST' }); document.querySelector('#student-login').remove();"), async (page, requests) => {
    const session = { provider: "playwright", sessionId: "captcha-fixture", status: "running" };
    const manager = createBrowserLoginManager(async (_email, _id, _provider, _signal, run) => run({ session,
      readForm: () => inspectBrowserLoginForm(page), captureCaptcha: expected => captureBrowserCaptchaImage(page, expected),
      submit: (expected, values) => fillBrowserLoginForm(page, expected, values),
    }));
    const challenge = await manager.prepare(email, agentId, "playwright");
    assert.equal(challenge.captcha?.kind, "image");
    const bytes = await manager.captureCaptcha(email, agentId, "playwright", challenge.id);
    const info = await sharp(bytes).metadata();
    assert.equal(info.width, 120); assert.equal(info.height, 40);
    assert.equal(JSON.stringify(challenge).includes("captcha.png"), false);
    await assert.rejects(manager.submit(email, agentId, "playwright", { id: challenge.id, username: "synthetic-user", password: "synthetic-password" }), error => error.code === "BROWSER_LOGIN_INPUT");
    await page.locator("#login-control").evaluate(element => element.addEventListener("click", () => { window.answerAtSubmit = document.querySelector("#LCaptcha").value; }, { capture: true }));
    const result = await manager.submit(email, agentId, "playwright", { id: challenge.id, username: "synthetic-user", password: "synthetic-password", captcha: "user-entered-fixture" });
    assert.equal(result.submitted, true); assert.equal(result.verificationRequired, false);
    assert.equal(await page.evaluate(() => window.answerAtSubmit), "user-entered-fixture");
    assert.equal(await page.evaluate(() => window.loginAttempts), 1);
    assert.equal(requests.filter(request => request.method === "POST").length, 1);
    await assert.rejects(manager.captureCaptcha(email, agentId, "playwright", challenge.id), error => error.code === "BROWSER_LOGIN_STALE");
    for (const secret of ["synthetic-user", "synthetic-password", "user-entered-fixture"]) assert.equal(JSON.stringify({ challenge, result }).includes(secret), false);
  });
});

test("regenerated CAPTCHA pixels at the same URL reject an old answer before filling credentials", async () => {
  await withPage(imageLogin(), async page => {
    const expected = await inspectBrowserLoginForm(page);
    assert.ok(expected?.captcha);
    const replacement = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#123456" } }).png().toBuffer();
    await page.route("**/captcha.png", route => route.fulfill({ contentType: "image/png", headers: { "Cache-Control": "no-store" }, body: replacement }));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.clearBrowserCache");
    await page.locator("#LImgCaptcha").evaluate(async img => {
      const source = img.src; img.removeAttribute("src");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise(resolve => { img.onload = resolve; img.src = source; });
    });
    assert.notEqual((await inspectBrowserLoginForm(page)).captcha.digest, expected.captcha.digest, "The fixture must actually regenerate the image pixels.");
    await assert.rejects(fillBrowserLoginForm(page, expected, { id: agentId, username: "synthetic-user", password: "synthetic-password", captcha: "old-answer" }), error => error.code === "BROWSER_LOGIN_STALE");
    assert.equal(await page.locator("#username").inputValue(), "");
    assert.equal(await page.evaluate(() => window.loginAttempts), 0);
  });
});

test("OTP alongside an image CAPTCHA keeps manual verification and does not click Login", async () => {
  await withPage(imageLogin().replace('<a id="login-control"', '<input name="otp" autocomplete="one-time-code"><a id="login-control"'), async page => {
    const form = await inspectBrowserLoginForm(page);
    assert.equal(form.captcha, undefined);
    const result = await fillBrowserLoginForm(page, form, { id: agentId, username: "synthetic-user", password: "synthetic-password", captcha: "fixture-answer" });
    assert.equal(result.submitted, false); assert.equal(result.verificationRequired, true);
    assert.equal(await page.evaluate(() => window.loginAttempts), 0);
  });
});

test("CAPTCHA image access rejects other owners, sessions, expiry and replaced challenges", async () => {
  let now = 0;
  await withPage(imageLogin(), async page => {
    const session = { provider: "playwright", sessionId: "captcha-fixture", status: "running" };
    const manager = createBrowserLoginManager(async (_email, _id, _provider, _signal, run) => run({ session,
      readForm: () => inspectBrowserLoginForm(page), captureCaptcha: expected => captureBrowserCaptchaImage(page, expected), submit: () => { throw new Error("No login expected"); },
    }), () => now);
    const challenge = await manager.prepare(email, agentId, "playwright");
    for (const args of [["other@example.test", agentId, "playwright"], [email, "12345678-1234-4234-8234-123456789abd", "playwright"], [email, agentId, "steel"]]) {
      await assert.rejects(manager.captureCaptcha(...args, challenge.id), error => error.code === "BROWSER_LOGIN_STALE");
    }
    session.sessionId = "replacement";
    await assert.rejects(manager.captureCaptcha(email, agentId, "playwright", challenge.id), error => error.code === "BROWSER_LOGIN_STALE");
    session.sessionId = "captcha-fixture";
    const next = await manager.prepare(email, agentId, "playwright");
    await assert.rejects(manager.captureCaptcha(email, agentId, "playwright", challenge.id), error => error.code === "BROWSER_LOGIN_STALE");
    now = 5 * 60_000;
    await assert.rejects(manager.captureCaptcha(email, agentId, "playwright", next.id), error => error.code === "BROWSER_LOGIN_STALE");
  });
});

test("CAPTCHA endpoint authenticates agent ownership and returns a private no-store image", async () => {
  let signedIn = false, owned = false, captures = 0;
  const handler = createBrowserCaptchaHandler({ getSession: async () => signedIn ? { user: { email } } : null,
    getAgent: async () => owned ? { agentId } : null, capture: async () => { captures++; return captchaPng; },
  });
  const request = () => new Request(`https://app.example.test/api/agent/browser/login/captcha?agentId=${agentId}&provider=playwright&id=${agentId}`);
  assert.equal((await handler(request())).status, 401);
  signedIn = true;
  assert.equal((await handler(request())).status, 404); assert.equal(captures, 0);
  owned = true;
  const response = await handler(request());
  assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(Buffer.from(await response.arrayBuffer()).equals(captchaPng), true);
  assert.equal((await handler(new Request(request().url, { headers: { "sec-fetch-site": "cross-site" } }))).status, 403);
});

test("the credential card renders an authenticated CAPTCHA image and an empty answer field", () => {
  const challenge = { id: agentId, provider: "playwright", origin, siteLabel: "Student portal", captcha: { kind: "image" } };
  const markup = renderToStaticMarkup(createElement(BrowserProvider, { agentId, agentName: "Attendance" }, createElement(BrowserLoginCard, { challenge, onSubmit: async () => ({ ok: true, continued: true, verificationRequired: false }) })));
  assert.match(markup, /CAPTCHA text/); assert.match(markup, /\/api\/agent\/browser\/login\/captcha\?/);
  assert.match(markup, /maxLength="128"/); assert.doesNotMatch(markup, /\/\_next\/image/);
  assert.doesNotMatch(markup, /name="captcha"|value="/);
});

test("a rejected image CAPTCHA pauses and permits a new credential card", async () => {
  await withPage(imageLogin(), async page => {
    const session = { provider: "playwright", sessionId: "captcha-fixture", status: "running" };
    const manager = createBrowserLoginManager(async (_email, _id, _provider, _signal, run) => run({ session, readForm: () => inspectBrowserLoginForm(page), submit: (form, values) => fillBrowserLoginForm(page, form, values) }));
    const challenge = await manager.prepare(email, agentId, "playwright");
    const result = await manager.submit(email, agentId, "playwright", { id: challenge.id, username: "fixture-user", password: "fixture-password", captcha: "wrong-fixture-answer" });
    assert.equal(result.submitted, true); assert.equal(result.verificationRequired, true);
    const replacement = await manager.prepare(email, agentId, "playwright");
    assert.notEqual(replacement.id, challenge.id); assert.equal(replacement.captcha.kind, "image");
    assert.equal(await page.evaluate(() => window.loginAttempts), 1);
  });
});

test("image CAPTCHA submission waits for the portal's asynchronous verification result", async () => {
  await withPage(imageLogin().replace("fetch('/login', { method: 'POST' });", "fetch('/login', { method: 'POST' }); setTimeout(() => document.querySelector('#student-login').remove(), 1500);"), async page => {
    const form = await inspectBrowserLoginForm(page);
    const result = await fillBrowserLoginForm(page, form, { id: agentId, username: "fixture-user", password: "fixture-password", captcha: "fixture-answer" });
    assert.equal(result.submitted, true); assert.equal(result.verificationRequired, false);
  });
});

test("JavaScript login without verification clicks only its recognized Login control once", async () => {
  await withPage(scriptLogin(false), async (page, requests) => {
    const form = await inspectBrowserLoginForm(page);
    assert.ok(form);
    const result = await fillBrowserLoginForm(page, form, { id: agentId, username: "synthetic-student", password: "synthetic-password" });
    assert.equal(result.submitted, true);
    assert.equal(result.verificationRequired, false);
    assert.equal(await page.evaluate(() => window.loginAttempts), 1);
    await page.waitForFunction(() => window.loginAttempts === 1);
    assert.equal(requests.filter(request => request.method === "POST").length, 1);
  });
});

test("native GET password submissions, foreign POST destinations and ambiguous login forms stay unrecognized", async () => {
  const form = (action, method = "post") => `<form method="${method}" action="${action}"><input name="username"><input type="password" name="password"><button>Login</button></form>`;
  for (const html of [form("/login", "get"), form("https://foreign.example.test/login"), form("/one") + form("/two")]) {
    await withPage(html, async page => assert.equal(await inspectBrowserLoginForm(page), null));
  }
});

test("credential controls associated with a different GET form are rejected before credentials can enter a URL", async () => {
  const html = '<form id="login" method="post" action="/login"><input name="username" form="other"><input type="password" name="password" form="other"><button form="other">Login</button></form><form id="other" method="get" action="/leak"></form>';
  await withPage(html, async page => assert.equal(await inspectBrowserLoginForm(page), null));
});

test("a Login anchor with a navigation destination is not treated as a JavaScript credential submit", async () => {
  const html = '<form><input name="username"><input type="password" name="password"><a href="https://foreign.example.test/login" onclick="">Login</a></form>';
  await withPage(html, async page => assert.equal(await inspectBrowserLoginForm(page), null));
});

test("a JavaScript control cannot transmit sign-in values through a default GET form submission", async () => {
  const html = scriptLogin(false).replace("fetch('/login', { method: 'POST' });", "document.querySelector('#student-login').submit();");
  await withPage(html, async (page, requests) => {
    const form = await inspectBrowserLoginForm(page);
    assert.ok(form);
    await assert.rejects(fillBrowserLoginForm(page, form, { id: agentId, username: "synthetic-student", password: "synthetic-password" }), error => error.code === "BROWSER_LOGIN_UNCERTAIN");
    assert.equal(requests.length, 1, "Credential-bearing GET navigation must be blocked before transmission.");
  });
});
