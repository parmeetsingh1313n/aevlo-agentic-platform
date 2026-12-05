import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import sharp from "sharp";
import { loadModule } from "./helpers/load-ts-module.mjs";

const filename = resolve("lib/browser-runtime.ts");
const nativeRequire = createRequire(filename);
const target = { exports: {} };
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename });
runInNewContext(compiled.outputText, { module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout, AbortController, AbortSignal, Error,
  require(name) { if (name === "server-only") return {}; if (name === "@/db/agent-browsers") return { agentBrowserStore: {} };
    if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`); return nativeRequire(name); } }, { filename });
const { createBrowserRuntime, browserOwnerKey, validateBrowserUrl, compressBrowserScreenshot, isPublicBrowserAddress } = target.exports;
const { BROWSER_IDLE_SECONDS, BrowserRuntimeError, browserActionSchema } = loadModule("lib/browser-types.ts");
const email = "browser-owner@example.test";
const agentId = "12345678-1234-4234-8234-123456789abc";
const timestamp = new Date("2026-12-02T10:00:00Z");
const preview = await sharp({ create: { width: 640, height: 400, channels: 3, background: "#615448" } }).jpeg().toBuffer();
function fixture(options = {}) {
  const calls = []; const records = new Map(); const leases = new Set(); const infos = new Map(); const handles = new Map(); const timers = new Map();
  let time = timestamp; let serial = 0;
  const makeHandle = (id, provider) => {
    const handle = { sessionId: id, viewer: async () => { calls.push(["viewer", provider, id]); return provider === "browserbase" ? "https://www.browserbase.com/live/owned" : null; },
      screenshot: async () => { calls.push(["screenshot", provider, id]); return Buffer.from("source"); },
      read: async () => { calls.push(["read_page", provider, id]); return { url: "https://example.com/", title: "Example", text: "Available" }; },
      action: async action => { calls.push(["action", provider, id, action]); }, observeActivity: async callback => { handle.activity = callback; } };
    handles.set(id, handle); return handle;
  };
  const providers = Object.fromEntries(["playwright", "browserbase"].map(provider => [provider, {
    configured: () => options.configured !== false, configurationMessage: "Configure this browser first.",
    createProfile: async owner => { calls.push(["profile", provider, owner]); return `${provider}-profile-${++serial}`; },
    deleteProfile: async (id, owner) => { calls.push(["delete_profile", provider, id, owner]); },
    inspect: async id => { calls.push(["inspect", provider, id]); if (!infos.has(id)) throw new BrowserRuntimeError("Closed", 410, "BROWSER_EXPIRED"); return infos.get(id); },
    find: async metadata => { calls.push(["find", provider, metadata]); return [...infos.values()].filter(info => Object.entries(metadata).every(([key, value]) => info.metadata[key] === value)); },
    create: async (profile, metadata) => { const id = `${provider}-${++serial}`; calls.push(["create", provider, profile, metadata]); infos.set(id, { sessionId: id, state: "running", metadata, startedAt: time }); return makeHandle(id, provider); },
    connect: async id => { calls.push(["connect", provider, id]); return makeHandle(id, provider); },
    close: async id => { calls.push(["close", provider, id]); infos.get(id).state = "stopped"; },
  }]));
  const store = {
    read: async (owner, id, provider) => { calls.push(["read", provider, owner, id]); return records.get(provider) ?? null; },
    acquire: async (owner, id, provider) => { calls.push(["acquire", provider]); if (leases.has(provider)) return null; leases.add(provider);
      const record = records.get(provider) ?? { agentId: id, userEmail: owner, provider, profileId: null, sessionId: null, status: "stopped", creationKey: null, startedAt: null, lastActivityAt: null };
      records.set(provider, record); return { leaseId: `lease-${provider}`, record: { ...record } }; },
    save: async (owner, id, provider, leaseId, patch) => { assert.ok(leases.has(provider)); assert.equal(leaseId, `lease-${provider}`); const record = { ...records.get(provider), ...patch }; records.set(provider, record); calls.push(["save", provider, patch]); return record; },
    release: async (owner, id, provider, leaseId) => { assert.equal(leaseId, `lease-${provider}`); calls.push(["release", provider]); leases.delete(provider); },
  };
  const runtime = () => createBrowserRuntime({ store, providers, now: () => time, compress: options.compress ?? (async () => preview), resolveHost: async () => ["93.184.216.34"],
    schedule: (callback, delay) => { const timer = { unref() {} }; timers.set(timer, { callback, delay }); return timer; }, unschedule: timer => timers.delete(timer) });
  return { calls, records, providers, infos, handles, store, leases, timers, runtime, setTime: value => { time = value; } };
}
const mutationNames = new Set(["acquire", "profile", "create", "connect", "close", "delete_profile", "save", "action"]);

test("browser ownership hashes normalize owners and separate agents without exposing identity", () => {
  const key = browserOwnerKey(email, agentId); assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, browserOwnerKey(` ${email.toUpperCase()} `, agentId)); assert.notEqual(key, browserOwnerKey("other@example.test", agentId));
});

test("unconfigured status and cancelled work perform no storage or provider work", async () => {
  const f = fixture({ configured: false }); const runtime = f.runtime();
  assert.equal((await runtime.getBrowserSession(email, agentId, "playwright")).status, "not_configured");
  await assert.rejects(runtime.startBrowserSession(email, agentId, "playwright"), error => error.code === "BROWSER_NOT_CONFIGURED"); assert.deepEqual(f.calls, []);
  const stopped = fixture(); const controller = new AbortController(); controller.abort();
  await assert.rejects(stopped.runtime().startBrowserSession(email, agentId, "playwright", controller.signal), error => error.code === "BROWSER_CANCELLED"); assert.deepEqual(stopped.calls, []);
});

test("first start saves profile and recovery marker before provider creation and session before viewer", async () => {
  const f = fixture(); const runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "browserbase");
  assert.equal(session.status, "running"); assert.equal(session.provider, "browserbase"); assert.ok(session.viewerUrl);
  const creation = f.calls.findIndex(([name]) => name === "create"); const marker = f.calls.findIndex(([name, , patch]) => name === "save" && patch.creationKey);
  const identity = f.calls.findIndex(([name, , patch]) => name === "save" && patch.sessionId); const viewer = f.calls.findIndex(([name]) => name === "viewer");
  assert.ok(marker < creation && creation < identity && identity < viewer);
  await runtime.startBrowserSession(email, agentId, "browserbase"); assert.equal(f.calls.filter(([name]) => name === "create").length, 1);
});

test("local/cloud profiles and handles remain distinct and actions bind to selected provider", async () => {
  const f = fixture(); const runtime = f.runtime();
  for (const provider of ["playwright", "browserbase"]) await runtime.startBrowserSession(email, agentId, provider);
  assert.notEqual(f.records.get("playwright").profileId, f.records.get("browserbase").profileId);
  f.calls.length = 0; await runtime.performBrowserAction(email, agentId, "playwright", { type: "click", x: 12, y: 20 });
  assert.ok(f.calls.every(([, provider]) => provider === "playwright")); assert.equal(f.calls.filter(([name]) => name === "action").length, 1);
});

test("status and thumbnail reads never start, reconnect, save activity or rearm idle timer", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startBrowserSession(email, agentId, "playwright"); f.calls.length = 0;
  const timer = [...f.timers.keys()][0]; const activity = f.records.get("playwright").lastActivityAt;
  assert.equal((await runtime.getBrowserSession(email, agentId, "playwright")).status, "running"); assert.equal((await runtime.captureBrowserPreview(email, agentId, "playwright")).length, preview.length);
  assert.ok(f.calls.every(([name]) => !mutationNames.has(name))); assert.equal([...f.timers.keys()][0], timer); assert.equal(f.records.get("playwright").lastActivityAt, activity);
  const restarted = f.runtime(); assert.equal((await restarted.getBrowserSession(email, agentId, "playwright")).viewerUrl, null); assert.equal(await restarted.captureBrowserPreview(email, agentId, "playwright"), null);
});

test("foreign provider metadata is rejected before connect, action, close or reset", async () => {
  for (const operation of ["getBrowserSession", "startBrowserSession", "closeBrowserSession", "resetBrowserSession", "captureBrowserPreview", "performBrowserAction"]) {
    const f = fixture(); const runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "playwright"); f.infos.get(session.sessionId).metadata.owner = "foreign-owner"; f.calls.length = 0;
    await assert.rejects(runtime[operation](email, agentId, "playwright", ...(operation === "performBrowserAction" ? [{ type: "click", x: 10, y: 10 }] : [])), error => error.code === "BROWSER_OWNER_MISMATCH");
    assert.ok(!f.calls.some(([name]) => ["connect", "action", "close", "delete_profile"].includes(name)));
  }
});

test("close preserves profile, subsequent start reuses it, and reset closes before deleting it", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startBrowserSession(email, agentId, "playwright"); const profile = f.records.get("playwright").profileId;
  f.calls.length = 0; assert.equal((await runtime.closeBrowserSession(email, agentId, "playwright")).status, "stopped"); assert.equal(f.records.get("playwright").profileId, profile); assert.ok(!f.calls.some(([name]) => name === "delete_profile"));
  await runtime.startBrowserSession(email, agentId, "playwright"); assert.equal(f.records.get("playwright").profileId, profile); f.calls.length = 0;
  await runtime.resetBrowserSession(email, agentId, "playwright"); assert.equal(f.records.get("playwright").profileId, null);
  assert.ok(f.calls.findIndex(([name]) => name === "close") < f.calls.findIndex(([name]) => name === "delete_profile"));
});

test("uncertain provider creation is recovered instead of creating a second session", async () => {
  const f = fixture(); const actual = f.providers.browserbase.create; let failed = false;
  f.providers.browserbase.create = async (...args) => { const handle = await actual(...args); if (!failed) { failed = true; throw new Error("private network failure after billable creation"); } return handle; };
  const runtime = f.runtime(); await assert.rejects(runtime.startBrowserSession(email, agentId, "browserbase"), error => error.code === "BROWSER_PROVIDER_ERROR");
  assert.ok(f.records.get("browserbase").creationKey); const recovered = await runtime.startBrowserSession(email, agentId, "browserbase");
  assert.equal(recovered.status, "running"); assert.equal(f.calls.filter(([name]) => name === "create").length, 1); assert.equal(f.records.get("browserbase").creationKey, null);
});

test("busy fence blocks creation and failed action releases its fence without claiming activity", async () => {
  const f = fixture(); const runtime = f.runtime(); f.leases.add("playwright");
  await assert.rejects(runtime.startBrowserSession(email, agentId, "playwright"), error => error.code === "BROWSER_BUSY"); assert.ok(!f.calls.some(([name]) => name === "create")); f.leases.clear();
  const session = await runtime.startBrowserSession(email, agentId, "playwright"); f.handles.get(session.sessionId).action = async () => { throw new Error("private secret"); }; f.calls.length = 0;
  await assert.rejects(runtime.performBrowserAction(email, agentId, "playwright", { type: "click", x: 10, y: 10 }), error => error.code === "BROWSER_PROVIDER_ERROR" && !error.message.includes("private secret"));
  assert.equal(f.leases.size, 0); assert.ok(!f.calls.some(([name]) => name === "save")); assert.equal(f.calls.at(-1)[0], "release");
});

test("idle timeout closes only the existing owned session and keeps its login profile", async () => {
  const f = fixture(); const runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "playwright"); const profile = f.records.get("playwright").profileId;
  const timer = [...f.timers.values()][0]; assert.equal(timer.delay, 600_000); f.setTime(new Date(timestamp.getTime() + BROWSER_IDLE_SECONDS * 1000 + 1)); f.calls.length = 0; timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.records.get("playwright").status, "stopped"); assert.equal(f.records.get("playwright").profileId, profile); assert.deepEqual(f.calls.filter(([name]) => name === "close").map(([, , id]) => id), [session.sessionId]);
});

test("login handoff stays available beyond two minutes and manual activity renews the ten-minute deadline", async () => {
  for (const provider of ["playwright", "browserbase"]) {
    const f = fixture(); const runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, provider);
    const originalTimer = [...f.timers.keys()][0];
    f.setTime(new Date(timestamp.getTime() + 120_001));
    const waiting = await runtime.getBrowserSession(email, agentId, provider);
    assert.equal(waiting.status, "running"); assert.equal(waiting.sessionId, session.sessionId); assert.equal(waiting.idleTimeoutSeconds, 600);
    assert.match(waiting.message, /10 idle minutes/);
    const activityTime = new Date(timestamp.getTime() + 540_000); f.setTime(activityTime); f.handles.get(session.sessionId).activity();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.records.get(provider).lastActivityAt.getTime(), activityTime.getTime()); assert.equal(f.timers.has(originalTimer), false);
    const renewedTimer = [...f.timers.values()][0]; assert.equal(renewedTimer.delay, 600_000);
    f.setTime(new Date(timestamp.getTime() + 600_001));
    assert.equal((await runtime.getBrowserSession(email, agentId, provider)).status, "running");
    f.setTime(new Date(activityTime.getTime() + 600_001)); f.calls.length = 0; renewedTimer.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.records.get(provider).status, "stopped"); assert.deepEqual(f.calls.filter(([name]) => name === "close").map(([, , id]) => id), [session.sessionId]);
  }
});

test("invalid actions, URL schemes, private DNS and arbitrary ports are blocked", async () => {
  for (const action of [{ type: "click", x: 1280, y: 0 }, { type: "type_text", text: "" }, { type: "press_key", key: "Alt+F4" }, { type: "scroll", direction: "down", amount: 11 }, { type: "click", x: 0, y: 0, owner: "foreign" }]) assert.equal(browserActionSchema.safeParse(action).success, false);
  for (const url of ["file:///C:/secret", "http://127.1", "http://2130706433", "http://[::1]", "http://localhost", "https://10.0.0.1", "https://example.com:9222", "https://user:password@example.com"]) await assert.rejects(validateBrowserUrl(url, async () => ["93.184.216.34"]));
  await assert.rejects(validateBrowserUrl("https://example.com", async () => ["93.184.216.34", "169.254.169.254"]));
  assert.equal(isPublicBrowserAddress("192.168.0.1"), false); assert.equal(isPublicBrowserAddress("fc00::1"), false); assert.equal(await validateBrowserUrl("https://example.com/path", async () => ["93.184.216.34"]), "https://example.com/path");
});

test("real screenshot compression returns JPEG within dimensions and byte budget", async () => {
  const source = await sharp({ create: { width: 2560, height: 1600, channels: 3, background: "#615448" } }).png().toBuffer(); const jpeg = await compressBrowserScreenshot(source); const size = await sharp(jpeg).metadata();
  assert.equal(size.format, "jpeg"); assert.ok(jpeg.length <= 128 * 1024 && size.width <= 1280 && size.height <= 800);
  await assert.rejects(compressBrowserScreenshot(Buffer.alloc(8 * 1024 * 1024 + 1)), error => error.code === "BROWSER_SCREENSHOT_INVALID");
  const f = fixture({ compress: async () => Buffer.concat([preview, Buffer.alloc(128 * 1024)]) }); const runtime = f.runtime(); await runtime.startBrowserSession(email, agentId, "playwright");
  await assert.rejects(runtime.performBrowserAction(email, agentId, "playwright", { type: "screenshot" }), error => error.code === "BROWSER_SCREENSHOT_INVALID");
});
