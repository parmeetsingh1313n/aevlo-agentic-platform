import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { chromium } from "playwright";
import sharp from "sharp";
import { loadModule } from "./helpers/load-ts-module.mjs";

function reload(cached, store = {}, loginModule = loadModule("lib/browser-login.ts")) {
  const filename = resolve("lib/browser-runtime.ts");
  const nativeRequire = createRequire(filename);
  const target = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  const globals = {
    module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout, AbortController, AbortSignal, Error,
    ...cached,
    require(name) {
      if (name === "server-only") return {};
      if (name === "@/db/agent-browsers") return { agentBrowserStore: store };
      if (name === "./browser-login") return loginModule;
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  };
  runInNewContext(compiled.outputText, globals, { filename });
  return { exports: target.exports, cached: globals };
}

test("reloading after an older browser runtime cannot export missing credential handoff functions", async () => {
  const old = { getBrowserSession: async () => ({ status: "running", sessionId: "preserved-browser" }) };
  const current = reload({ aevloBrowserRuntime: old });
  assert.equal(typeof current.exports.prepareBrowserLogin, "function");
  assert.equal(typeof current.exports.submitBrowserLogin, "function");
  await assert.rejects(current.exports.prepareBrowserLogin("", "invalid", "playwright"), error => error.code === "BROWSER_AGENT_NOT_FOUND");
});

test("a compatible reload keeps the same runtime and pending credential challenges", () => {
  const first = reload({});
  const second = reload({ aevloBrowserRuntime: first.cached.aevloBrowserRuntime, aevloBrowserRuntimeVersion: first.cached.aevloBrowserRuntimeVersion,
    aevloBrowserLoginImplementation: first.cached.aevloBrowserLoginImplementation });
  assert.equal(second.exports.prepareBrowserLogin, first.exports.prepareBrowserLogin);
  assert.equal(second.exports.submitBrowserLogin, first.exports.submitBrowserLogin);
  assert.equal(second.exports.startBrowserSession, first.exports.startBrowserSession);
});

test("a same-version reload uses the updated CAPTCHA detector and preserves the local browser", async (t) => {
  const original = process.env.BROWSER_LOCAL_ENABLED;
  process.env.BROWSER_LOCAL_ENABLED = "1";
  t.after(() => { if (original === undefined) delete process.env.BROWSER_LOCAL_ENABLED; else process.env.BROWSER_LOCAL_ENABLED = original; });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const captcha = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#bf563a" } }).png().toBuffer();
  await context.route("https://reload.example.test/", route => route.fulfill({ contentType: "text/html", body:
    `<form method="post"><input name="username"><input type="password" name="password"><input id="LCaptcha"><img id="LImgCaptcha" src="data:image/png;base64,${captcha.toString("base64")}" width="120" height="40"><button>Login</button></form>` }));
  await page.goto("https://reload.example.test/");
  const loginModule = loadModule("lib/browser-login.ts");
  const olderLoginModule = { ...loginModule, inspectBrowserLoginForm: async target => {
    const form = await loginModule.inspectBrowserLoginForm(target);
    if (form) delete form.captcha;
    return form;
  } };
  const email = "reload-fixture@example.test", agentId = "12345678-1234-4234-8234-123456789abc", sessionId = "local-captcha-reload-fixture";
  let record = { agentId, userEmail: email, provider: "playwright", profileId: "preserved-profile", sessionId, status: "running", creationKey: null, startedAt: new Date(), lastActivityAt: new Date() };
  const store = {
    read: async () => record,
    acquire: async () => ({ leaseId: "fixture-lease", record }),
    save: async (_email, _id, _provider, _lease, patch) => (record = { ...record, ...patch }),
    release: async () => {},
  };
  const entry = { context, metadata: {}, startedAt: record.startedAt };
  const first = reload({ aevloBrowserConnections: new Map([[sessionId, entry]]) }, store, olderLoginModule);
  entry.metadata = { app: "aevlo-browser", owner: first.exports.browserOwnerKey(email, agentId) };
  let second = first;
  try {
    await first.exports.startBrowserSession(email, agentId, "playwright");
    const olderCard = await first.exports.prepareBrowserLogin(email, agentId, "playwright");
    assert.equal(olderCard.captcha, undefined, "The retained old detector reproduces the missing CAPTCHA card.");
    second = reload({ aevloBrowserRuntime: first.cached.aevloBrowserRuntime,
      aevloBrowserRuntimeVersion: first.cached.aevloBrowserRuntimeVersion,
      aevloBrowserLoginImplementation: first.cached.aevloBrowserLoginImplementation,
      aevloBrowserConnections: first.cached.aevloBrowserConnections }, store, loginModule);
    const resumed = await second.exports.startBrowserSession(email, agentId, "playwright");
    assert.equal(resumed.sessionId, sessionId);
    assert.equal(record.profileId, "preserved-profile");
    assert.equal(context.pages()[0], page);
    const currentCard = await second.exports.prepareBrowserLogin(email, agentId, "playwright");
    assert.equal(currentCard.captcha?.kind, "image", "Hot reload must use the new detector instead of the cached provider closure.");
    const bytes = await second.exports.captureBrowserLoginCaptcha(email, agentId, "playwright", currentCard.id);
    assert.ok(bytes.byteLength > 0);
  } finally {
    await second.exports.closeBrowserSession(email, agentId, "playwright");
    if (second !== first) await first.exports.closeBrowserSession(email, agentId, "playwright");
  }
});

test("runtime replacement reconnects an existing local context without relaunching its locked profile", async (t) => {
  const original = process.env.BROWSER_LOCAL_ENABLED;
  process.env.BROWSER_LOCAL_ENABLED = "1";
  t.after(() => { if (original === undefined) delete process.env.BROWSER_LOCAL_ENABLED; else process.env.BROWSER_LOCAL_ENABLED = original; });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const captcha = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#bf563a" } }).png().toBuffer();
  await page.setContent(`<form method="post"><input name="username"><input type="password" name="password"><button>Login</button></form><img id="fixture-captcha" alt="CAPTCHA" src="data:image/png;base64,${captcha.toString("base64")}" style="position:absolute;left:40px;top:60px">`);
  const email = "reload-fixture@example.test", agentId = "12345678-1234-4234-8234-123456789abc", sessionId = "local-preserved-fixture";
  let record = { agentId, userEmail: email, provider: "playwright", profileId: "preserved-profile", sessionId, status: "running", creationKey: null, startedAt: new Date(), lastActivityAt: new Date() };
  const store = {
    read: async () => record,
    acquire: async () => ({ leaseId: "fixture-lease", record }),
    save: async (_email, _id, _provider, _lease, patch) => (record = { ...record, ...patch }),
    release: async () => {},
  };
  const entry = { context, metadata: {}, startedAt: record.startedAt };
  const current = reload({ aevloBrowserRuntime: {}, aevloBrowserConnections: new Map([[sessionId, entry]]) }, store);
  entry.metadata = { app: "aevlo-browser", owner: current.exports.browserOwnerKey(email, agentId) };
  const resumed = await current.exports.startBrowserSession(email, agentId, "playwright");
  assert.equal(resumed.sessionId, sessionId);
  assert.equal(record.profileId, "preserved-profile");
  assert.equal(context.pages()[0], page);
  const preview = await current.exports.captureBrowserPreview(email, agentId, "playwright");
  const { data, info } = await sharp(preview).raw().toBuffer({ resolveWithObject: true });
  const pixel = (70 * info.width + 50) * info.channels;
  assert.ok(data[pixel] > 200 && data[pixel + 1] < 50 && data[pixel + 2] > 200, "Model-facing screenshot masks CAPTCHA image pixels.");
  await current.exports.closeBrowserSession(email, agentId, "playwright");
});
