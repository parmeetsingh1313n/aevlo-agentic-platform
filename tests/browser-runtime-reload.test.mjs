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

function reload(cached, store = {}, loginModule = loadModule("lib/browser-login.ts"), source, steelModule, dependencies = {}) {
  const filename = resolve("lib/browser-runtime.ts");
  const nativeRequire = createRequire(filename);
  const target = { exports: {} };
  const compiled = ts.transpileModule(source ?? readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  const globals = {
    module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout, AbortController, AbortSignal, Error,
    ...cached,
    require(name) {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      if (name === "server-only") return {};
      if (name === "@/db/agent-browsers") return { agentBrowserStore: store };
      if (name === "@/db/browser-session-cookies") return { sessionCookieSnapshotStore: { read: async () => null, write: async () => {}, delete: async () => {} } };
      if (name === "./browser-login") return loginModule;
      if (name === "./steel-browser" && steelModule) return steelModule;
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  };
  runInNewContext(compiled.outputText, globals, { filename });
  return { exports: target.exports, cached: globals };
}

function independentLoginModule(source) {
  const filename = resolve("lib/browser-login.ts"), nativeRequire = createRequire(filename), target = { exports: {} };
  const compiled = ts.transpileModule(source ?? readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process, URL, Buffer, AbortController, AbortSignal,
    require(name) {
      if (name === "server-only") return {};
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      if (name.startsWith("@/")) return loadModule(`${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  }, { filename });
  return target.exports;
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
  assert.equal(second.exports.verifyBrowserConfirmation, first.exports.verifyBrowserConfirmation);
});

test("durable Steel reconciliation records the triggering closure and never closes replacement metadata", async () => {
  for (const reason of ["inactivity", "timeout", "unknown", "replacement"]) {
    const time = Date.now(), oldSessionId = "owned-old-steel-session";
    let record = { agentId: "12345678-1234-4234-8234-123456789abc", userEmail: "closure-fixture@example.test", provider: "steel", profileId: "owned-profile",
      sessionId: reason === "replacement" ? "replacement-session" : oldSessionId, status: "running", creationKey: null,
      startedAt: new Date(time - 1_000_000), lastActivityAt: new Date(time - (reason === "inactivity" ? 600_001 : 1000)) };
    const row = { ...record, sessionId: oldSessionId, state: reason === "unknown" ? "closing" : "running", createdAt: record.startedAt,
      expiresAt: new Date(time + (reason === "timeout" ? 60_000 : 600_000)) };
    let cleanup, releases = 0, saves = 0, closures = 0;
    const store = { acquire: async () => ({ leaseId: "cleanup-lease", record }), read: async () => record,
      save: async (_email, _agent, _provider, _lease, patch) => { saves++; record = { ...record, ...patch }; return record; }, release: async () => { releases++; } };
    reload({}, store, undefined, undefined, { ...loadModule("lib/steel-browser.ts"), createSteelBrowserProvider: options => { cleanup = options.withCleanupLease; return { deleteProfile: async () => {} }; } });
    assert.equal(await cleanup(row, async () => { closures++; }), true);
    assert.equal(closures, 1); assert.equal(releases, 1);
    if (reason === "replacement") { assert.equal(saves, 0); assert.equal(record.sessionId, "replacement-session"); continue; }
    assert.equal(record.sessionId, null); assert.equal(record.closedSessionId, oldSessionId); assert.equal(record.closeReason, reason);
  }
});

test("equivalent route bundles retain the pending credential challenge for its CAPTCHA request", async t => {
  const original = process.env.BROWSER_LOCAL_ENABLED;
  process.env.BROWSER_LOCAL_ENABLED = "1";
  t.after(() => { if (original === undefined) delete process.env.BROWSER_LOCAL_ENABLED; else process.env.BROWSER_LOCAL_ENABLED = original; });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  const captcha = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#bf563a" } }).png().toBuffer();
  await context.route("https://route-bundle.example.test/", route => route.fulfill({ contentType: "text/html", body:
    `<form method="post"><input name="username"><input type="password" name="password"><input id="LCaptcha"><img id="LImgCaptcha" src="data:image/png;base64,${captcha.toString("base64")}" width="120" height="40"><button>Login</button></form>` }));
  await page.goto("https://route-bundle.example.test/");
  const firstLogin = independentLoginModule(), secondLogin = independentLoginModule();
  assert.notEqual(firstLogin.createBrowserLoginManager, secondLogin.createBrowserLoginManager, "Separate route bundles have new function identities.");
  assert.equal(firstLogin.createBrowserLoginManager.toString(), secondLogin.createBrowserLoginManager.toString(), "Their compiled implementations are equivalent.");
  const email = "route-bundle-fixture@example.test", agentId = "12345678-1234-4234-8234-123456789abc", sessionId = "local-route-bundle-fixture";
  let record = { agentId, userEmail: email, provider: "playwright", profileId: "preserved-profile", sessionId, status: "running", creationKey: null, startedAt: new Date(), lastActivityAt: new Date() };
  const store = {
    read: async () => record, acquire: async () => ({ leaseId: "fixture-lease", record }),
    save: async (_email, _id, _provider, _lease, patch) => (record = { ...record, ...patch }), release: async () => {},
  };
  const entry = { context, metadata: {}, startedAt: record.startedAt };
  const first = reload({ aevloBrowserConnections: new Map([[sessionId, entry]]) }, store, firstLogin);
  entry.metadata = { app: "aevlo-browser", owner: first.exports.browserOwnerKey(email, agentId) };
  let second = first;
  try {
    await first.exports.startBrowserSession(email, agentId, "playwright");
    const card = await first.exports.prepareBrowserLogin(email, agentId, "playwright");
    assert.equal(card.captcha?.kind, "image");
    second = reload({ aevloBrowserRuntime: first.cached.aevloBrowserRuntime,
      aevloBrowserRuntimeVersion: first.cached.aevloBrowserRuntimeVersion,
      aevloBrowserLoginImplementation: first.cached.aevloBrowserLoginImplementation,
      aevloBrowserConnections: first.cached.aevloBrowserConnections }, store, secondLogin);
    const bytes = await second.exports.captureBrowserLoginCaptcha(email, agentId, "playwright", card.id);
    assert.ok(bytes.byteLength > 0, "CAPTCHA can be fetched from the original unexpired challenge after loading another route bundle.");
  } finally {
    await second.exports.closeBrowserSession(email, agentId, "playwright");
    if (second !== first) await first.exports.closeBrowserSession(email, agentId, "playwright");
  }
});

test("a same-version reload updates a private challenge lifetime and keeps its browser", async t => {
  const original = process.env.BROWSER_LOCAL_ENABLED;
  process.env.BROWSER_LOCAL_ENABLED = "1";
  t.after(() => { if (original === undefined) delete process.env.BROWSER_LOCAL_ENABLED; else process.env.BROWSER_LOCAL_ENABLED = original; });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  const captcha = await sharp({ create: { width: 120, height: 40, channels: 3, background: "#bf563a" } }).png().toBuffer();
  await context.route("https://policy-reload.example.test/", route => route.fulfill({ contentType: "text/html", body:
    `<form method="post"><input name="username"><input type="password" name="password"><input id="LCaptcha"><img id="LImgCaptcha" src="data:image/png;base64,${captcha.toString("base64")}" width="120" height="40"><button>Login</button></form>` }));
  await page.goto("https://policy-reload.example.test/");
  const oldLogin = independentLoginModule(readFileSync(resolve("lib/browser-login.ts"), "utf8").replace("const CHALLENGE_TTL_MS = 5 * 60_000;", "const CHALLENGE_TTL_MS = 0;"));
  const currentLogin = independentLoginModule();
  assert.equal(oldLogin.createBrowserLoginManager.toString(), currentLogin.createBrowserLoginManager.toString(), "An updated private constant does not change exported function bodies.");
  const email = "policy-reload-fixture@example.test", agentId = "12345678-1234-4234-8234-123456789abc", sessionId = "local-policy-reload-fixture";
  let record = { agentId, userEmail: email, provider: "playwright", profileId: "preserved-profile", sessionId, status: "running", creationKey: null, startedAt: new Date(), lastActivityAt: new Date() };
  const store = {
    read: async () => record, acquire: async () => ({ leaseId: "fixture-lease", record }),
    save: async (_email, _id, _provider, _lease, patch) => (record = { ...record, ...patch }), release: async () => {},
  };
  const entry = { context, metadata: {}, startedAt: record.startedAt };
  const first = reload({ aevloBrowserConnections: new Map([[sessionId, entry]]) }, store, oldLogin);
  entry.metadata = { app: "aevlo-browser", owner: first.exports.browserOwnerKey(email, agentId) };
  let second = first;
  try {
    await first.exports.startBrowserSession(email, agentId, "playwright");
    const expiredCard = await first.exports.prepareBrowserLogin(email, agentId, "playwright");
    await assert.rejects(first.exports.captureBrowserLoginCaptcha(email, agentId, "playwright", expiredCard.id), error => error.code === "BROWSER_LOGIN_STALE");
    second = reload({ aevloBrowserRuntime: first.cached.aevloBrowserRuntime,
      aevloBrowserRuntimeVersion: first.cached.aevloBrowserRuntimeVersion,
      aevloBrowserLoginImplementation: first.cached.aevloBrowserLoginImplementation,
      aevloBrowserConnections: first.cached.aevloBrowserConnections }, store, currentLogin);
    await second.exports.startBrowserSession(email, agentId, "playwright");
    const card = await second.exports.prepareBrowserLogin(email, agentId, "playwright");
    const bytes = await second.exports.captureBrowserLoginCaptcha(email, agentId, "playwright", card.id);
    assert.ok(bytes.byteLength > 0, "The new card uses the updated challenge lifetime.");
    assert.equal(context.pages()[0], page, "Updating login policy does not relaunch or replace the browser.");
  } finally {
    await second.exports.closeBrowserSession(email, agentId, "playwright");
    if (second !== first) await first.exports.closeBrowserSession(email, agentId, "playwright");
  }
});

test("a native Playwright close records the session even with no open workspace to poll its status", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.newPage();
  const email = "browser-close@example.test", agentId = "12345678-1234-4234-8234-123456789abc", sessionId = "local-native-close";
  let record = { agentId, userEmail: email, provider: "playwright", profileId: "owned-profile", sessionId, status: "running",
    creationKey: null, startedAt: new Date(), lastActivityAt: new Date() };
  const closures = [];
  const store = {
    acquire: async () => ({ leaseId: "fixture-lease", record }),
    save: async (_email, _id, _provider, _lease, patch) => (record = { ...record, ...patch }),
    release: async () => {},
    observeClosed: async (...args) => { closures.push(args); return true; },
  };
  const entry = { context, metadata: {}, startedAt: record.startedAt };
  const { exports: runtime } = reload({ aevloBrowserConnections: new Map([[sessionId, entry]]) }, store);
  entry.metadata = { app: "aevlo-browser", owner: runtime.browserOwnerKey(email, agentId) };
  runtime.localPlaywrightProvider.configured = () => true;
  await runtime.startBrowserSession(email, agentId, "playwright");
  await runtime.reconnectBrowserSession(email, agentId, "playwright");
  await context.close();
  assert.deepEqual(closures, [[email, agentId, "playwright", sessionId]]);
});

test("version twenty-nine replaces cached runtimes with older reset, observation and confirmation policies", () => {
  const loginModule = loadModule("lib/browser-login.ts");
  for (let legacyVersion = 4; legacyVersion < 29; legacyVersion++) {
    const legacySource = readFileSync(resolve("lib/browser-runtime.ts"), "utf8").replace(/const RUNTIME_VERSION = \d+;/, `const RUNTIME_VERSION = ${legacyVersion};`);
    const first = reload({}, {}, loginModule, legacySource);
    delete first.cached.aevloBrowserRuntime.observeCurrentBrowserPage;
    delete first.cached.aevloBrowserRuntime.observeMonitorPage;
    const legacyCache = { aevloBrowserRuntime: first.cached.aevloBrowserRuntime, aevloBrowserRuntimeVersion: legacyVersion,
      aevloBrowserLoginImplementation: first.cached.aevloBrowserLoginImplementation };
    const compatible = reload(legacyCache, {}, loginModule, legacySource);
    assert.equal(compatible.exports.startBrowserSession, first.exports.startBrowserSession, "The fixture is a compatible cached runtime.");
    assert.equal(compatible.exports.observeCurrentBrowserPage, undefined, "Older retained runtimes do not provide current-page observations.");
    assert.equal(compatible.exports.observeMonitorPage, undefined, "Older retained runtimes do not provide monitored observations.");
    const migrated = reload(legacyCache, {}, loginModule);
    assert.notEqual(migrated.exports.startBrowserSession, first.exports.startBrowserSession, "Current lifecycle and page-observation policies must replace retained browser closures.");
    assert.notEqual(migrated.cached.aevloBrowserRuntime, first.cached.aevloBrowserRuntime);
    assert.equal(migrated.cached.aevloBrowserRuntimeVersion, 29);
    assert.notEqual(migrated.exports.resetBrowserSession, first.exports.resetBrowserSession);
    assert.equal(typeof migrated.exports.revealBrowserLoginForm, "function");
    assert.equal(typeof migrated.exports.observeCurrentBrowserPage, "function");
    assert.equal(typeof migrated.exports.verifyBrowserConfirmation, "function");
    assert.equal(typeof migrated.exports.observeMonitorPage, "function");
  }
});

test("Steel page-flush preparation stays bounded and stops waiting when cleanup is cancelled", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const phase of ["bound", "abort"]) {
    const sessionId = "owned-steel-preparation", stop = new AbortController(); let prepare, finish, settled = false, closes = 0;
    const pageClose = new Promise(resolve => { finish = resolve; });
    const entry = { browser: { isConnected: () => true }, context: { pages: () => [{ close: async () => { closes++; await pageClose; } }] } };
    reload({ aevloBrowserConnections: new Map([[sessionId, entry]]) }, {}, undefined, undefined, {
      ...loadModule("lib/steel-browser.ts"), createSteelBrowserProvider: options => { prepare = options.prepareRelease; return { deleteProfile: async () => {} }; },
    });
    const pending = prepare(sessionId, stop.signal).then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(closes, 1); assert.equal(settled, false);
    if (phase === "bound") { t.mock.timers.tick(9999); await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false); t.mock.timers.tick(1); }
    else stop.abort();
    await new Promise(resolve => setImmediate(resolve));
    const completed = settled; finish(); await pending;
    assert.equal(completed, true, "Preparation cannot prevent paid-release recovery after its bound or cancellation.");
  }
});

test("a cleanup worker captures transient cookies from the exact owned Steel browser after a restart", async t => {
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  await context.addCookies([{ name: "session", value: "synthetic-session", domain: "portal.example.test", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  const record = { sessionId: "11111111-1111-4111-8111-111111111111", profileId: "22222222-2222-4222-8222-222222222222", ownerKey: "a".repeat(64), creationKey: "33333333-3333-4333-8333-333333333333", createdAt: new Date() };
  const item = { id: record.sessionId, profileId: record.profileId, status: "live", websocketUrl: `wss://connect.steel.dev/?sessionId=${record.sessionId}&token=synthetic-token`, metadata: { app: "aevlo-browser", owner: record.ownerKey, creation: record.creationKey } };
  let prepare, connections = 0, disconnects = 0; const saved = [];
  reload({}, {}, undefined, undefined, { ...loadModule("lib/steel-browser.ts"), createSteelBrowserProvider: options => { prepare = options.prepareRelease; return { deleteProfile: async () => {} }; } }, {
    "steel-sdk": class { sessions = { retrieve: async () => item }; },
    "playwright": { chromium: { connectOverCDP: async () => { connections++; return { contexts: () => [context], close: async () => { disconnects++; } }; } } },
    "@/db/browser-session-cookies": { sessionCookieSnapshotStore: { read: async () => { throw new Error("Cleanup must not restore old cookies."); }, write: async (...args) => { saved.push(args); }, delete: async () => {} } },
  });
  await prepare(record.sessionId, undefined, record);
  assert.equal(connections, 1); assert.equal(disconnects, 1); assert.equal(page.isClosed(), true);
  assert.equal(saved[0][0], record.ownerKey); assert.equal(saved[0][1], record.profileId);
  assert.equal(saved[0][2][0].expires, -1); assert.ok(saved[0][3].getTime() <= Date.now());
  item.metadata.owner = "b".repeat(64);
  await prepare(record.sessionId, undefined, record);
  assert.equal(connections, 1, "A foreign response is rejected before CDP attachment.");
});

test("a cleanup attachment that settles after cancellation is disconnected without cookie or page actions", async t => {
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  const record = { sessionId: "11111111-1111-4111-8111-111111111111", profileId: "22222222-2222-4222-8222-222222222222", ownerKey: "a".repeat(64), creationKey: "33333333-3333-4333-8333-333333333333", createdAt: new Date() };
  const item = { id: record.sessionId, profileId: record.profileId, status: "live", websocketUrl: `wss://connect.steel.dev/?sessionId=${record.sessionId}&token=synthetic-token`, metadata: { app: "aevlo-browser", owner: record.ownerKey, creation: record.creationKey } };
  let prepare, finish, disconnects = 0, writes = 0; const stop = new AbortController();
  reload({}, {}, undefined, undefined, { ...loadModule("lib/steel-browser.ts"), createSteelBrowserProvider: options => { prepare = options.prepareRelease; return { deleteProfile: async () => {} }; } }, {
    "steel-sdk": class { sessions = { retrieve: async () => item }; },
    "playwright": { chromium: { connectOverCDP: () => new Promise(resolve => { finish = () => resolve({ contexts: () => [context], close: async () => { disconnects++; } }); }) } },
    "@/db/browser-session-cookies": { sessionCookieSnapshotStore: { read: async () => null, write: async () => { writes++; }, delete: async () => {} } },
  });
  const pending = prepare(record.sessionId, stop.signal, record);
  await new Promise(resolve => setImmediate(resolve)); stop.abort(); await pending;
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(disconnects, 1); assert.equal(writes, 0); assert.equal(page.isClosed(), false);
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
