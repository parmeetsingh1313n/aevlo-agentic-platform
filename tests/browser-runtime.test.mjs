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
    if (name === "@/db/browser-session-cookies") return { sessionCookieSnapshotStore: { read: async () => null, write: async () => {}, delete: async () => {} } };
    if (name === "@/db/browser-session-cookies") return { sessionCookieSnapshotStore: {} };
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
    const handle = { sessionId: id, viewer: async () => { calls.push(["viewer", provider, id]); return provider === "steel" ? "https://hangar.steel.dev/live#owned" : null; },
      screenshot: async () => { calls.push(["screenshot", provider, id]); return Buffer.from("source"); },
      read: async () => { calls.push(["read_page", provider, id]); return { url: "https://example.com/", title: "Example", text: "Available" }; },
      action: async action => { calls.push(["action", provider, id, action]); }, observeActivity: async callback => { handle.activity = callback; } };
    handles.set(id, handle); return handle;
  };
  const providers = Object.fromEntries(["playwright", "steel"].map(provider => [provider, {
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
    renew: async (owner, id, provider, leaseId) => { assert.equal(leaseId, `lease-${provider}`); calls.push(["renew", provider]); if (!leases.has(provider)) throw new Error("BROWSER_LEASE_LOST"); },
    release: async (owner, id, provider, leaseId) => { assert.equal(leaseId, `lease-${provider}`); calls.push(["release", provider]); leases.delete(provider); },
  };
  const runtime = () => createBrowserRuntime({ store, providers, now: () => time, compress: options.compress ?? (async () => preview), resolveHost: async () => ["93.184.216.34"],
    schedule: (callback, delay) => { const timer = { unref() {} }; timers.set(timer, { callback, delay }); return timer; }, unschedule: timer => timers.delete(timer) });
  return { calls, records, providers, infos, handles, store, leases, timers, runtime, setTime: value => { time = value; } };
}
const mutationNames = new Set(["acquire", "profile", "create", "connect", "close", "delete_profile", "save", "action"]);

test("Steel live view is available from a fresh web runtime while the scheduled worker owns browser actions", async () => {
  const f = fixture(), worker = f.runtime();
  const started = await worker.startBrowserSession(email, agentId, "steel");
  const viewerUrl = "https://api.steel.dev/v1/sessions/c1876bc5-6d4d-4e32-a270-1565b9f91281/player/owned-viewer";
  f.infos.get(started.sessionId).viewerUrl = viewerUrl;
  const record = { ...f.records.get("steel") }, timers = [...f.timers.keys()];
  f.leases.add("steel"); f.calls.length = 0;
  const web = f.runtime();
  for (const operation of ["getBrowserSession", "reconnectBrowserSession"]) {
    const viewed = await web[operation](email, agentId, "steel");
    assert.equal(viewed.status, "running"); assert.equal(viewed.sessionId, started.sessionId);
    assert.equal(viewed.viewerUrl, viewerUrl);
  }
  assert.ok(f.calls.every(([name]) => !mutationNames.has(name) && name !== "renew"));
  assert.deepEqual(f.records.get("steel"), record); assert.deepEqual([...f.timers.keys()], timers);
  assert.equal(f.leases.has("steel"), true);
});

test("current page observation works while browser actions are leased without changing activity", async () => {
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const f = fixture(), runtime = f.runtime(), stop = new AbortController();
  const started = await runtime.startBrowserSession(email, agentId, "steel");
  const timer = [...f.timers.keys()][0], activity = f.records.get("steel").lastActivityAt;
  f.leases.add("steel"); f.calls.length = 0;
  f.handles.get(started.sessionId).read = async signal => {
    assert.equal(signal, stop.signal); f.calls.push(["read_page", "steel", started.sessionId]);
    return { url: "https://example.com/report?token=private#session", title: "Student Corner", text: "Attendance " + "x".repeat(2400) };
  };
  const page = await runWithBrowserTaskContext({ ownerEmail: email, agentId, provider: "steel", taskLeaseId: "active-task", signal: stop.signal, assertLease() {} },
    () => runtime.observeCurrentBrowserPage(email, agentId, "steel", stop.signal));
  assert.equal(page.url, "https://example.com/report"); assert.equal(page.title, "Student Corner");
  assert.ok(page.text.length <= 2000); assert.equal(page.observedAt, timestamp.toISOString());
  assert.ok(f.calls.every(([name]) => !mutationNames.has(name) && name !== "renew"));
  assert.equal([...f.timers.keys()][0], timer); assert.equal(f.records.get("steel").lastActivityAt, activity);
  assert.equal(f.leases.has("steel"), true);
});

test("a live preview cannot show a previous session after a replacement in another runtime", async () => {
  const f = fixture(), web = f.runtime(), worker = f.runtime();
  const original = await web.startBrowserSession(email, agentId, "playwright");
  await worker.closeBrowserSession(email, agentId, "playwright");
  const replacement = await worker.startBrowserSession(email, agentId, "playwright");
  assert.notEqual(replacement.sessionId, original.sessionId);
  f.calls.length = 0;
  assert.equal(await web.captureBrowserPreview(email, agentId, "playwright"), null);
  assert.equal(f.calls.some(([name]) => name === "screenshot"), false);
  await web.startBrowserSession(email, agentId, "playwright", undefined, replacement.sessionId);
  assert.ok(await web.captureBrowserPreview(email, agentId, "playwright"));
  assert.equal(f.calls.find(([name]) => name === "screenshot")[2], replacement.sessionId);
});

test("the live preview is discarded when the session closes during screenshot capture", async () => {
  const f = fixture(), runtime = f.runtime();
  const started = await runtime.startBrowserSession(email, agentId, "playwright");
  f.handles.get(started.sessionId).screenshot = async () => {
    await runtime.closeBrowserSession(email, agentId, "playwright");
    return Buffer.from("stale image");
  };
  assert.equal(await runtime.captureBrowserPreview(email, agentId, "playwright"), null);
});

test("delayed live browser commands cannot reopen a closed session or close its replacement", async () => {
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(), runtime = f.runtime();
    const started = await runtime.startBrowserSession(email, agentId, provider);
    const args = [email, agentId, provider, undefined, started.sessionId];
    await runtime.closeBrowserSession(...args);
    const changed = error => error.code === "BROWSER_SESSION_CHANGED";
    await assert.rejects(runtime.startBrowserSession(...args), changed);
    assert.equal(f.records.get(provider).sessionId, null);
    const replacement = await runtime.startBrowserSession(email, agentId, provider);
    f.calls.length = 0;
    await assert.rejects(runtime.startBrowserSession(...args), changed);
    await assert.rejects(runtime.closeBrowserSession(...args), changed);
    await assert.rejects(runtime.performBrowserAction(email, agentId, provider,
      { type: "open_url", url: "https://example.com/" }, undefined, undefined, started.sessionId), changed);
    assert.ok(f.calls.every(([name]) => ["acquire", "release"].includes(name)));
    assert.equal(f.records.get(provider).sessionId, replacement.sessionId);
  }
});

for (const provider of ["playwright", "steel"]) {
  test(`${provider} reset checks the displayed session before touching a replacement or deleting its profile`, async () => {
    const f = fixture(), runtime = f.runtime();
    const scope = [email, agentId, provider];
    const old = await runtime.startBrowserSession(...scope);
    await runtime.closeBrowserSession(...scope);
    const reset = expected => runtime.resetBrowserSession(...scope, undefined, expected);
    const changed = error => error.code === "BROWSER_SESSION_CHANGED" && error.status === 409;
    f.calls.length = 0;
    await assert.rejects(reset(old.sessionId), changed);
    assert.deepEqual(f.calls.map(([name]) => name), ["acquire", "release"]);
    const replacement = await runtime.startBrowserSession(...scope);
    const profile = f.records.get(provider).profileId;
    f.calls.length = 0;
    for (const expected of [old.sessionId, null]) await assert.rejects(reset(expected), changed);
    assert.ok(f.calls.every(([name]) => ["acquire", "release"].includes(name)));
    assert.equal(f.records.get(provider).sessionId, replacement.sessionId);
    assert.equal(f.records.get(provider).profileId, profile);
    assert.equal((await reset(replacement.sessionId)).status, "stopped");
    assert.equal(f.records.get(provider).profileId, null);
    assert.equal(f.calls.find(([name]) => name === "close")[2], replacement.sessionId);
    assert.equal(f.calls.find(([name]) => name === "delete_profile")[2], profile);
  });

  test(`${provider} reset from an idle panel refuses a pending start and accepts a stopped browser`, async () => {
    const f = fixture(), runtime = f.runtime();
    const scope = [email, agentId, provider];
    await runtime.startBrowserSession(...scope);
    await runtime.closeBrowserSession(...scope);
    const idle = f.records.get(provider);
    const reset = () => runtime.resetBrowserSession(...scope, undefined, null);
    f.records.set(provider, { ...idle, status: "starting", creationKey: "pending" });
    f.calls.length = 0;
    await assert.rejects(reset(), error => error.code === "BROWSER_SESSION_CHANGED" && error.status === 409);
    assert.deepEqual(f.calls.map(([name]) => name), ["acquire", "release"]);
    f.records.set(provider, idle);
    assert.equal((await reset()).status, "stopped");
    assert.equal(f.records.get(provider).profileId, null);
    assert.equal(f.calls.find(([name]) => name === "delete_profile")[2], idle.profileId);
  });
}

test("current page observation rejects a changed session instead of reporting stale page content", async () => {
  for (const change of ["record", "provider"]) {
    const f = fixture(), runtime = f.runtime(); const started = await runtime.startBrowserSession(email, agentId, "steel");
    f.handles.get(started.sessionId).read = async () => {
      if (change === "record") f.records.set("steel", { ...f.records.get("steel"), sessionId: "replacement" });
      else f.infos.get(started.sessionId).state = "stopped";
      return { url: "https://example.com/", title: "Stale", text: "Old page" };
    };
    f.calls.length = 0;
    assert.equal(await runtime.observeCurrentBrowserPage(email, agentId, "steel"), null);
    assert.ok(f.calls.every(([name]) => !mutationNames.has(name)));
  }
});

test("current page observation never connects or creates a missing browser handle", async () => {
  const f = fixture(), runtime = f.runtime(); await runtime.startBrowserSession(email, agentId, "steel");
  f.calls.length = 0;
  assert.equal(await f.runtime().observeCurrentBrowserPage(email, agentId, "steel"), null);
  assert.ok(f.calls.every(([name]) => !mutationNames.has(name)));
  f.records.get("steel").sessionId = null;
  assert.equal(await runtime.observeCurrentBrowserPage(email, agentId, "steel"), null);
});

test("current page observation verifies ownership and propagates cancellation", async () => {
  const f = fixture(), runtime = f.runtime(); const started = await runtime.startBrowserSession(email, agentId, "steel");
  f.infos.get(started.sessionId).metadata.owner = "other-owner"; f.calls.length = 0;
  await assert.rejects(runtime.observeCurrentBrowserPage(email, agentId, "steel"), error => error.code === "BROWSER_OWNER_MISMATCH");
  assert.equal(f.calls.some(([name]) => name === "read_page"), false);
  const stop = new AbortController(); stop.abort(); f.calls.length = 0;
  await assert.rejects(runtime.observeCurrentBrowserPage(email, agentId, "steel", stop.signal), error => error.code === "BROWSER_CANCELLED");
  assert.equal(f.calls.length, 0);
});

test("read_page passes cancellation to its provider handle", async () => {
  const f = fixture(), runtime = f.runtime(), stop = new AbortController();
  await runtime.startBrowserSession(email, agentId, "steel");
  const handle = f.handles.get(f.records.get("steel").sessionId);
  handle.read = async signal => {
    assert.equal(signal, stop.signal);
    return { url: "https://example.com/", title: "Example", text: "Available" };
  };
  await runtime.performBrowserAction(email, agentId, "steel", { type: "read_page" }, stop.signal);
});

test("confirmation verification forwards the saved binding under an owned lease and returns only a public receipt", async () => {
  const f = fixture(), runtime = f.runtime(), stop = new AbortController();
  const started = await runtime.startBrowserSession(email, agentId, "steel");
  const binding = { websiteUrl: "https://example.com/report?date=2027-01-02", allowedOrigins: ["https://example.com"], scope: "Read report", inputs: {},
    confirmation: { text: "Report ready", url: "https://example.com/report?date=2027-01-02" } };
  f.handles.get(started.sessionId).read = async (signal, receivedBinding) => {
    assert.equal(signal, stop.signal); assert.equal(receivedBinding, binding); assert.equal(f.leases.has("steel"), true);
    return { url: "https://example.com/report?date=2027-01-02&token=private-token", title: "Report", text: "Report ready", confirmationVerified: true };
  };
  const result = await runtime.verifyBrowserConfirmation(email, agentId, "steel", binding, stop.signal);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { verified: true, url: "https://example.com/report" });
  assert.doesNotMatch(JSON.stringify(result), /date=|private-token|Report ready/);
  assert.equal(f.leases.size, 0);
  f.handles.get(started.sessionId).read = async () => ({ url: "https://example.com/report", title: "Report", text: "Report ready" });
  assert.equal((await runtime.verifyBrowserConfirmation(email, agentId, "steel", binding)).verified, false, "A provider without internal verification fails closed.");
});

test("confirmation verification rejects foreign or replaced provider sessions before reading", async () => {
  for (const change of ["owner", "provider", "handle"]) {
    const f = fixture(), runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, "steel");
    const binding = { websiteUrl: "https://example.com/", allowedOrigins: ["https://example.com"], scope: "Read", inputs: {}, confirmation: { text: "Available" } };
    if (change === "owner") f.infos.get(started.sessionId).metadata.owner = "foreign-owner";
    if (change === "provider") f.infos.get(started.sessionId).sessionId = "replacement";
    if (change === "handle") f.handles.get(started.sessionId).sessionId = "replacement";
    f.calls.length = 0;
    await assert.rejects(runtime.verifyBrowserConfirmation(email, agentId, "steel", binding), error =>
      error.code === (change === "owner" ? "BROWSER_OWNER_MISMATCH" : "BROWSER_RECONNECT_REQUIRED"));
    assert.equal(f.calls.some(([name]) => name === "read_page"), false);
    assert.equal(f.leases.size, 0);
  }
});

test("confirmation verification honors cancellation before and after its page read", async () => {
  const f = fixture(), runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, "steel");
  const binding = { websiteUrl: "https://example.com/", allowedOrigins: ["https://example.com"], scope: "Read", inputs: {}, confirmation: { text: "Available" } };
  const stopped = new AbortController(); stopped.abort(); f.calls.length = 0;
  await assert.rejects(runtime.verifyBrowserConfirmation(email, agentId, "steel", binding, stopped.signal), error => error.code === "BROWSER_CANCELLED");
  assert.equal(f.calls.length, 0);
  const duringRead = new AbortController();
  f.handles.get(started.sessionId).read = async signal => {
    assert.equal(signal, duringRead.signal); duringRead.abort();
    return { url: "https://example.com/", title: "Report", text: "Available", confirmationVerified: true };
  };
  f.calls.length = 0;
  await assert.rejects(runtime.verifyBrowserConfirmation(email, agentId, "steel", binding, duringRead.signal), error => error.code === "BROWSER_CANCELLED");
  assert.equal(f.calls.some(([name]) => name === "save"), false);
  assert.equal(f.leases.size, 0);
});

test("expired task contexts cannot reach browser storage or provider operations", async () => {
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const f = fixture();
  await runWithBrowserTaskContext({ ownerEmail: email, agentId, provider: "steel", taskLeaseId: "expired-task",
    signal: new AbortController().signal, assertLease() { throw new BrowserRuntimeError("Lost", 409, "BROWSER_TASK_LEASE_LOST"); } }, async () => {
    await assert.rejects(f.runtime().startBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_TASK_LEASE_LOST");
    assert.deepEqual(f.calls, []);
  });
});

test("idle browser cleanup leaves the initiating task context before acquiring its own operation", async () => {
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  let active = true;
  const context = { ownerEmail: email, agentId, provider: "steel", taskLeaseId: "finished-task", signal: new AbortController().signal,
    assertLease() { if (!active) throw new BrowserRuntimeError("Lost", 409, "BROWSER_TASK_LEASE_LOST"); } };
  const f = fixture(); const runtime = f.runtime();
  await runWithBrowserTaskContext(context, () => runtime.startBrowserSession(email, agentId, "steel"));
  active = false;
  f.setTime(new Date(timestamp.getTime() + (BROWSER_IDLE_SECONDS + 1) * 1000));
  const timer = [...f.timers.values()][0];
  runWithBrowserTaskContext(context, () => timer.callback());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.records.get("steel").status, "stopped");
  assert.equal(f.calls.filter(([name]) => name === "close").length, 1);
});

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

test("Close forwards its independent cleanup signal through inspection, recovery and paid release", async () => {
  for (const recovery of [false, true]) {
    const f = fixture(), runtime = f.runtime(), stop = new AbortController(); await runtime.startBrowserSession(email, agentId, "steel");
    const sessionId = f.records.get("steel").sessionId, inspect = f.providers.steel.inspect, close = f.providers.steel.close, find = f.providers.steel.find;
    if (recovery) f.records.get("steel").sessionId = null;
    f.providers.steel.find = async (metadata, intent, signal) => { assert.equal(intent, "close"); assert.equal(signal, stop.signal); return find(metadata); };
    f.providers.steel.inspect = async (id, signal) => { assert.equal(signal, stop.signal); return inspect(id); };
    f.providers.steel.close = async (id, owner, signal) => { assert.equal(id, sessionId); assert.equal(owner, browserOwnerKey(email, agentId)); assert.equal(signal, stop.signal); await close(id); return { profileSaved: true }; };
    assert.equal((await runtime.closeBrowserSession(email, agentId, "steel", stop.signal)).status, "stopped");
  }
});

test("cleanup cancellation holds the operation lease until the provider mutation settles", async () => {
  const f = fixture(), runtime = f.runtime(), stop = new AbortController(); await runtime.startBrowserSession(email, agentId, "steel");
  let started, finish, requestSignal, settled = false;
  const ready = new Promise(resolve => { started = resolve; }), mutation = new Promise(resolve => { finish = resolve; });
  f.providers.steel.close = async (_id, _owner, signal) => { requestSignal = signal; started(); await mutation; throw new BrowserRuntimeError("Close pending", 409, "BROWSER_CLOSE_PENDING"); };
  const outcome = runtime.closeBrowserSession(email, agentId, "steel", stop.signal).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
  await ready; stop.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); assert.equal(f.leases.has("steel"), true); finish();
  const result = await outcome;
  assert.equal(requestSignal, stop.signal); assert.equal(result.error?.code, "BROWSER_CLOSE_PENDING");
  assert.equal(f.leases.has("steel"), false); assert.ok(f.records.get("steel").sessionId);
});

test("first start saves profile and recovery marker before provider creation and session before viewer", async () => {
  const f = fixture(); const runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "steel");
  assert.equal(session.status, "running"); assert.equal(session.provider, "steel"); assert.ok(session.viewerUrl);
  const creation = f.calls.findIndex(([name]) => name === "create"); const marker = f.calls.findIndex(([name, , patch]) => name === "save" && patch.creationKey);
  const identity = f.calls.findIndex(([name, , patch]) => name === "save" && patch.sessionId); const viewer = f.calls.findIndex(([name]) => name === "viewer");
  assert.ok(marker < creation && creation < identity && identity < viewer);
  await runtime.startBrowserSession(email, agentId, "steel"); assert.equal(f.calls.filter(([name]) => name === "create").length, 1);
});

test("Steel's first session persists its generated profile before connecting the viewer", async () => {
  const f = fixture();
  f.providers.steel.createProfile = async () => null;
  const create = f.providers.steel.create;
  f.providers.steel.create = async (profile, metadata) => {
    assert.equal(profile, null);
    const handle = await create(profile, metadata);
    handle.profileId = "steel-generated-profile";
    return handle;
  };
  const runtime = f.runtime();
  const result = await runtime.startBrowserSession(email, agentId, "steel");
  assert.equal(result.status, "running");
  assert.equal(f.records.get("steel").profileId, "steel-generated-profile");
  const persisted = f.calls.findIndex(([name, , patch]) => name === "save" && patch.profileId === "steel-generated-profile");
  const viewer = f.calls.findIndex(([name]) => name === "viewer");
  assert.ok(persisted >= 0 && persisted < viewer);
});

test("recovery persists a Steel-generated profile when creation succeeded before its ACK was lost", async () => {
  const f = fixture();
  f.providers.steel.createProfile = async () => null;
  const create = f.providers.steel.create;
  f.providers.steel.create = async (profile, metadata) => {
    const handle = await create(profile, metadata);
    f.infos.get(handle.sessionId).profileId = "recovered-steel-profile";
    throw new Error("Lost creation acknowledgement");
  };
  const runtime = f.runtime();
  await assert.rejects(runtime.startBrowserSession(email, agentId, "steel"));
  const recovered = await runtime.startBrowserSession(email, agentId, "steel");
  assert.equal(recovered.status, "running");
  assert.equal(f.records.get("steel").profileId, "recovered-steel-profile");
  assert.equal(f.calls.filter(([name]) => name === "create").length, 1);
});

test("local/cloud profiles and handles remain distinct and actions bind to selected provider", async () => {
  const f = fixture(); const runtime = f.runtime();
  for (const provider of ["playwright", "steel"]) await runtime.startBrowserSession(email, agentId, provider);
  assert.notEqual(f.records.get("playwright").profileId, f.records.get("steel").profileId);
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

test("provider throttling preserves the browser and gives a safe wait-and-retry message", async () => {
  const f = fixture(), runtime = f.runtime();
  const started = await runtime.startBrowserSession(email, agentId, "steel");
  const previousRecord = { ...f.records.get("steel") };
  const inspect = f.providers.steel.inspect;
  f.providers.steel.inspect = async () => { throw Object.assign(new Error("private provider body token=secret"), { status: 429 }); };
  f.calls.length = 0;
  await assert.rejects(runtime.getBrowserSession(email, agentId, "steel"), error => {
    assert.equal(error.status, 429); assert.equal(error.code, "BROWSER_LIMIT_REACHED");
    assert.match(error.message, /wait.*minute.*retry/i);
    assert.doesNotMatch(error.message, /private|secret|credits|dashboard/);
    return true;
  });
  assert.deepEqual(f.records.get("steel"), previousRecord);
  assert.ok(!f.calls.some(([name]) => mutationNames.has(name)));
  f.providers.steel.inspect = inspect;
  const recovered = await runtime.getBrowserSession(email, agentId, "steel");
  assert.equal(recovered.status, "running"); assert.equal(recovered.sessionId, started.sessionId);
});

test("explicit Steel close can release a session during listing throttles with durable owner verification", async () => {
  for (const foreign of [false, true]) {
    const f = fixture(), runtime = f.runtime();
    const started = await runtime.startBrowserSession(email, agentId, "steel"), profile = f.records.get("steel").profileId;
    const close = f.providers.steel.close;
    f.providers.steel.inspect = async () => { throw Object.assign(new Error("private listing rejection"), { status: 429 }); };
    f.providers.steel.close = async (id, ownerKey) => {
      assert.equal(id, started.sessionId);
      const durableOwner = foreign ? "foreign-owner" : browserOwnerKey(email, agentId);
      if (durableOwner !== ownerKey) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
      await close(id);
    };
    f.calls.length = 0;
    if (foreign) {
      await assert.rejects(runtime.closeBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_OWNER_MISMATCH");
      assert.ok(!f.calls.some(([name]) => name === "close")); assert.equal(f.records.get("steel").status, "running");
    } else {
      assert.equal((await runtime.closeBrowserSession(email, agentId, "steel")).status, "stopped");
      assert.equal(f.calls.filter(([name]) => name === "close").length, 1);
      assert.equal(f.records.get("steel").profileId, profile);
    }
  }
});

test("an insufficient-credit rejection releases the creation marker and keeps its profile for retry", async () => {
  const f = fixture(), runtime = f.runtime(), create = f.providers.steel.create;
  f.providers.steel.create = async () => { throw Object.assign(new Error("private provider body token=secret"), { status: 402 }); };
  await assert.rejects(runtime.startBrowserSession(email, agentId, "steel"), error => {
    assert.equal(error.status, 402); assert.equal(error.code, "BROWSER_CREDITS_REQUIRED");
    assert.match(error.message, /insufficient credits/i); assert.match(error.message, /Playwright/);
    assert.doesNotMatch(error.message, /private|secret/); return true;
  });
  const record = f.records.get("steel"), profile = record.profileId;
  assert.equal(record.creationKey, null); assert.equal(record.status, "stopped"); assert.ok(profile);
  f.providers.steel.create = create;
  assert.equal((await runtime.startBrowserSession(email, agentId, "steel")).status, "running");
  assert.equal(f.records.get("steel").profileId, profile);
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

test("closing an already stopped browser keeps its profile and performs no provider creation or deletion", async () => {
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(); const runtime = f.runtime();
    await runtime.startBrowserSession(email, agentId, provider);
    const profile = f.records.get(provider).profileId;
    await runtime.closeBrowserSession(email, agentId, provider);
    f.calls.length = 0;
    const result = await runtime.closeBrowserSession(email, agentId, provider);
    assert.equal(result.status, "stopped"); assert.equal(result.sessionId, null);
    assert.match(result.message, /already closed/); assert.doesNotMatch(result.message, /did not confirm/);
    assert.equal(f.records.get(provider).profileId, profile);
    assert.ok(!f.calls.some(([name]) => ["profile", "create", "connect", "close", "delete_profile"].includes(name)));
  }
});

test("uncertain provider creation is recovered instead of creating a second session", async () => {
  const f = fixture(); const actual = f.providers.steel.create; let failed = false;
  f.providers.steel.create = async (...args) => { const handle = await actual(...args); if (!failed) { failed = true; throw new Error("private network failure after billable creation"); } return handle; };
  const runtime = f.runtime(); await assert.rejects(runtime.startBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_PROVIDER_ERROR");
  assert.ok(f.records.get("steel").creationKey); const recovered = await runtime.startBrowserSession(email, agentId, "steel");
  assert.equal(recovered.status, "running"); assert.equal(f.calls.filter(([name]) => name === "create").length, 1); assert.equal(f.records.get("steel").creationKey, null);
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

test("idle closure identity and reason survive a fresh web runtime without polling activity", async () => {
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(), runtime = f.runtime(); const started = await runtime.startBrowserSession(email, agentId, provider);
    const timer = [...f.timers.values()][0]; f.setTime(new Date(timestamp.getTime() + 600_001)); timer.callback();
    await new Promise(resolve => setImmediate(resolve)); f.calls.length = 0;
    const closed = await f.runtime().getBrowserSession(email, agentId, provider);
    assert.equal(closed.status, "stopped"); assert.equal(closed.sessionId, null);
    assert.equal(closed.closedSessionId, started.sessionId); assert.equal(closed.closeReason, "inactivity");
    assert.match(closed.message, /10 minutes without activity/);
    assert.ok(f.calls.every(([name]) => !mutationNames.has(name)));
  }
});

test("fixed deadline closure is distinct from idle and explicitly closed sessions", async () => {
  const f = fixture(), create = f.providers.steel.create;
  f.providers.steel.create = async (...args) => { const handle = await create(...args); handle.closeAt = new Date(timestamp.getTime() + 120_000); return handle; };
  const runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, "steel");
  const timer = [...f.timers.values()][0]; f.setTime(new Date(timestamp.getTime() + 120_001)); timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  const closed = await f.runtime().getBrowserSession(email, agentId, "steel");
  assert.equal(closed.closedSessionId, started.sessionId); assert.equal(closed.closeReason, "timeout");
  assert.match(closed.message, /fixed session deadline/); assert.doesNotMatch(closed.message, /without activity/);
  const next = await runtime.startBrowserSession(email, agentId, "steel");
  assert.equal(next.closedSessionId, undefined); assert.equal(next.closeReason, undefined);
  const stopped = await runtime.closeBrowserSession(email, agentId, "steel");
  assert.equal(stopped.closedSessionId, next.sessionId); assert.equal(stopped.closeReason, "closed");
  assert.equal((await f.runtime().getBrowserSession(email, agentId, "steel")).closeReason, "closed");
});

test("external closes defer the summary while a final task receipt is pending without claiming the action lease", async () => {
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(), runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, provider);
    if (provider === "playwright") f.infos.delete(started.sessionId);
    else f.infos.get(started.sessionId).state = "stopped";
    const observations = [];
    f.store.observeClosed = async (...args) => { observations.push(args); return observations.length > 1; };
    f.calls.length = 0;
    for (let i = 0; i < 2; i++) assert.equal((await runtime.getBrowserSession(email, agentId, provider)).closedSessionId, started.sessionId);
    assert.deepEqual(observations, [[email, agentId, provider, started.sessionId]]);
    assert.equal(f.timers.size, 1);
    await [...f.timers.values()][0].callback();
    assert.deepEqual(observations[1], observations[0]);
    assert.ok(f.calls.every(([name]) => !mutationNames.has(name)));
  }
});

test("provider-ended sessions report matching terminal identity without guessing inactivity or mutating storage", async () => {
  for (const missing of [false, true]) {
    const f = fixture(), runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, "steel");
    f.setTime(new Date(timestamp.getTime() + 700_000));
    if (missing) f.infos.delete(started.sessionId); else f.infos.get(started.sessionId).state = "stopped";
    const original = { ...f.records.get("steel") }; f.calls.length = 0;
    const closed = await runtime.getBrowserSession(email, agentId, "steel");
    assert.equal(closed.status, "stopped"); assert.equal(closed.sessionId, null); assert.equal(closed.viewerUrl, null);
    assert.equal(closed.closedSessionId, started.sessionId); assert.equal(closed.closeReason, "unknown");
    assert.deepEqual(f.records.get("steel"), original); assert.ok(f.calls.every(([name]) => !mutationNames.has(name)));
  }
});

test("a stale provider closure preserves a replacement browser's connection and idle timer", async () => {
  for (const expired of [false, true]) {
    const f = fixture(), runtime = f.runtime(), started = await runtime.startBrowserSession(email, agentId, "steel");
    const inspect = f.providers.steel.inspect;
    let finishInspection, inspectionStarted;
    const inspecting = new Promise(resolve => { inspectionStarted = resolve; });
    f.providers.steel.inspect = async id => {
      assert.equal(id, started.sessionId);
      inspectionStarted();
      return new Promise((resolve, reject) => { finishInspection = () => expired
        ? reject(new BrowserRuntimeError("Closed", 410, "BROWSER_EXPIRED"))
        : resolve({ ...f.infos.get(id), state: "stopped" }); });
    };
    const statusRequest = runtime.getBrowserSession(email, agentId, "steel");
    await inspecting;
    f.providers.steel.inspect = inspect;
    await runtime.closeBrowserSession(email, agentId, "steel");
    const replacement = await runtime.startBrowserSession(email, agentId, "steel");
    const timer = [...f.timers.keys()][0];
    finishInspection();
    const status = await statusRequest;
    assert.equal(status.status, "running"); assert.equal(status.sessionId, replacement.sessionId);
    assert.equal(status.closedSessionId, undefined);
    assert.equal(f.timers.has(timer), true, "An old provider response must keep the replacement's idle timer.");
    const action = await runtime.performBrowserAction(email, agentId, "steel", { type: "heartbeat" });
    assert.equal(action.session.sessionId, replacement.sessionId, "The replacement remains connected for browser actions.");
  }
});

test("login handoff stays available beyond two minutes and manual activity renews the ten-minute deadline", async () => {
  for (const provider of ["playwright", "steel"]) {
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


test("long browser action renews the durable operation fence before its expiry", async () => {
  const f = fixture(), runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "playwright");
  let finish; f.handles.get(session.sessionId).action = async () => new Promise(resolve => { finish = resolve; });
  const action = runtime.performBrowserAction(email, agentId, "playwright", { type: "click", x: 1, y: 1 }); await new Promise(resolve => setImmediate(resolve));
  const renewal = [...f.timers.values()].find(timer => timer.delay === 60_000); assert.ok(renewal, "Every long operation has a lease renewal timer."); for (const [key, timer] of f.timers) if (timer === renewal) f.timers.delete(key); renewal.callback(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.calls.some(([op]) => op === "renew")); finish(); assert.equal((await action).session.status, "running"); assert.ok(![...f.timers.values()].some(timer => timer.delay === 60_000));
});

test("a lost lease during a long action blocks activity writes and subsequent provider work", async () => {
  const f = fixture(), runtime = f.runtime(); const session = await runtime.startBrowserSession(email, agentId, "playwright"); let finish;
  f.handles.get(session.sessionId).action = async () => new Promise(resolve => { finish = resolve; });
  const action = runtime.performBrowserAction(email, agentId, "playwright", { type: "click", x: 1, y: 1 }); await new Promise(resolve => setImmediate(resolve));
  const renewal = [...f.timers.values()].find(timer => timer.delay === 60_000); assert.ok(renewal); f.store.renew = async () => { throw new Error("BROWSER_LEASE_LOST"); }; for (const [key, timer] of f.timers) if (timer === renewal) f.timers.delete(key); renewal.callback(); await new Promise(resolve => setImmediate(resolve));
  f.calls.length = 0; finish(); await assert.rejects(action, error => error.code === "BROWSER_BUSY"); assert.ok(!f.calls.some(([op]) => op === "save"));
});

test("a definitive Steel create rejection clears its marker so a corrected request can start", async () => {
  const f = fixture(), runtime = f.runtime(); const actual = f.providers.steel.create;
  f.providers.steel.create = async () => { throw new BrowserRuntimeError("Rejected", 409, "BROWSER_CREATE_REJECTED"); };
  await assert.rejects(runtime.startBrowserSession(email, agentId, "steel")); assert.equal(f.records.get("steel").creationKey, null);
  f.providers.steel.create = actual; assert.equal((await runtime.startBrowserSession(email, agentId, "steel")).status, "running");
});

test("Steel app timer explicitly closes before absolute TTL even after recent trusted activity", async () => {
  const f = fixture(); const create = f.providers.steel.create;
  f.providers.steel.create = async (...args) => { const h = await create(...args); h.closeAt = new Date(timestamp.getTime()+1620_000); f.infos.get(h.sessionId).closeAt = h.closeAt; return h; };
  const runtime = f.runtime(), session = await runtime.startBrowserSession(email,agentId,"steel");
  assert.equal([...f.timers.values()][0].delay,600_000);
  f.setTime(new Date(timestamp.getTime()+1500_000)); await runtime.performBrowserAction(email,agentId,"steel",{type:"heartbeat"});
  const timer = [...f.timers.values()][0]; assert.equal(timer.delay,120_000); f.setTime(new Date(timestamp.getTime()+1620_000)); timer.callback(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.records.get("steel").status,"stopped"); assert.ok(f.calls.some(([op,,id])=>op==="close" && id===session.sessionId));
});

test("Steel explicit close retries an expired session and reports unconfirmed profile save honestly", async () => {
  const f = fixture(), runtime = f.runtime(), s = await runtime.startBrowserSession(email,agentId,"steel"); f.infos.get(s.sessionId).state="stopped";
  f.providers.steel.close = async id => { f.calls.push(["close","steel",id]); return { profileSaved:false }; };
  const result = await runtime.closeBrowserSession(email,agentId,"steel"); assert.ok(f.calls.some(([op,,id])=>op==="close" && id===s.sessionId)); assert.doesNotMatch(result.message,/profile is saved/); assert.match(result.message,/did not confirm/);
});

test("Steel pending close blocks cached and restarted work until an explicit close retry succeeds", async () => {
  for (const restarted of [false, true]) {
    const f = fixture(); let runtime = f.runtime();
    const session = await runtime.startBrowserSession(email, agentId, "steel");
    const profile = f.records.get("steel").profileId;
    const inspect = f.providers.steel.inspect;
    let pendingClose = false; let deleteFailed = false;
    f.providers.steel.inspect = async id => {
      if (pendingClose) throw new BrowserRuntimeError("Retry Close before continuing.", 409, "BROWSER_CLOSE_PENDING");
      return inspect(id);
    };
    f.providers.steel.close = async (id, owner) => {
      assert.equal(owner, browserOwnerKey(email, agentId));
      f.calls.push(["close", "steel", id]); pendingClose = true;
      if (!deleteFailed) { deleteFailed = true; throw new Error("Unconfirmed provider delete"); }
      pendingClose = false; f.infos.get(id).state = "stopped";
      return { profileSaved: true };
    };
    await assert.rejects(runtime.closeBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_PROVIDER_ERROR");
    assert.equal(f.records.get("steel").sessionId, session.sessionId);
    if (restarted) runtime = f.runtime();
    const pendingStatus = await runtime.getBrowserSession(email, agentId, "steel");
    assert.equal(pendingStatus.status, "error"); assert.equal(pendingStatus.sessionId, session.sessionId); assert.equal(pendingStatus.viewerUrl, null); assert.match(pendingStatus.message, /Close/);
    for (const operation of ["startBrowserSession", "reconnectBrowserSession", "performBrowserAction", "captureBrowserPreview"]) {
      f.calls.length = 0;
      const args = operation === "performBrowserAction" ? [{ type: "click", x: 10, y: 10 }] : [];
      await assert.rejects(runtime[operation](email, agentId, "steel", ...args), error => error.code === "BROWSER_CLOSE_PENDING" && error.status === 409);
      assert.ok(!f.calls.some(([name]) => ["create", "connect", "action", "save", "close"].includes(name)), operation);
      assert.equal(f.leases.size, 0);
    }
    const closed = await runtime.closeBrowserSession(email, agentId, "steel");
    assert.equal(closed.status, "stopped"); assert.match(closed.message, /profile is saved/);
    assert.equal(f.records.get("steel").sessionId, null);
    const reopened = await runtime.startBrowserSession(email, agentId, "steel");
    assert.equal(reopened.status, "running"); assert.notEqual(reopened.sessionId, session.sessionId);
    assert.equal(f.records.get("steel").profileId, profile);
  }
});

test("creation-only Steel Close and Reset recover its generated profile and pending exact release after a failed acknowledgement write", async () => {
  for (const operation of ["closeBrowserSession", "resetBrowserSession"]) {
    const f = fixture(), rows = new Map(), sessions = new Map(), profiles = new Map(); let serial = 0; let acknowledgementFailed = false; let releaseAttempts = 0;
    const sessionIds = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    const profileIds = ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    const registry = {
      begin: async row => { rows.set(row.creationKey, row); return row; },
      byCreation: async creation => rows.get(creation) ?? null,
      bySession: async id => [...rows.values()].find(row => row.sessionId === id) ?? null,
      byProfile: async id => [...rows.values()].reverse().find(row => row.profileId === id) ?? null,
      update: async (creation, patch) => {
        if (patch.sessionId && patch.state === "running" && !acknowledgementFailed) { acknowledgementFailed = true; throw new Error("Acknowledgement write failed"); }
        const row = { ...rows.get(creation), ...patch }; rows.set(creation, row); return row;
      },
      pendingCleanup: async () => [],
    };
    const client = { sessions: {
      create: async args => {
        const index = serial++;
        const item = { id: sessionIds[index], status: "live", createdAt: timestamp.toISOString(), timeout: 900000, metadata: args.metadata, profileId: args.profileId ?? profileIds[index], websocketUrl: `wss://connect.steel.dev/?sessionId=${sessionIds[index]}&token=synthetic`, debugUrl: `https://api.steel.dev/v1/sessions/${sessionIds[index]}/player/synthetic` };
        sessions.set(item.id, item); f.calls.push(["paid_create", args]);
        profiles.set(item.profileId, { id: item.profileId, status: "UPLOADING", sourceSessionId: item.id });
        return item;
      },
      retrieve: async id => sessions.get(id),
      list: async () => ({ sessions: [...sessions.values()] }),
      release: async id => {
        f.calls.push(["paid_release", id]);
        if (++releaseAttempts <= 2) return { success: false };
        const item = sessions.get(id); item.status = "released";
        profiles.set(item.profileId, { id: item.profileId, status: "READY", sourceSessionId: id });
        return { success: true };
      },
    }, profiles: { get: async id => profiles.get(id), delete: async id => ({ id, status: "DELETING" }) } };
    const connect = f.providers.steel.connect;
    f.providers.steel = loadModule("lib/steel-browser.ts").createSteelBrowserProvider({ registry, client: () => client, configured: () => true,
      connect: async item => ({ ...await connect(item.id), viewer: async () => item.debugUrl }), disconnect: async () => {}, now: () => timestamp, sleep: async () => {} });
    const runtime = f.runtime();
    await assert.rejects(runtime.startBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_PROVIDER_ERROR");
    const record = f.records.get("steel"), creation = record.creationKey, profile = rows.get(creation).profileId;
    assert.equal(record.sessionId, null); assert.equal(rows.get(creation).sessionId, sessionIds[0]); assert.equal(rows.get(creation).state, "closing");
    await assert.rejects(runtime.startBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_CLOSE_PENDING");
    await assert.rejects(f.providers.steel.connect(sessionIds[0]), error => error.code === "BROWSER_CLOSE_PENDING");
    await assert.rejects(runtime.reconnectBrowserSession(email, agentId, "steel"), error => error.code === "BROWSER_NOT_STARTED");
    assert.equal(f.calls.filter(([name]) => name === "paid_create").length, 1);
    const list = client.sessions.list; client.sessions.list = async () => { throw new Error("Closing recovery must not list account sessions."); };
    await assert.rejects(runtime[operation](email, agentId, "steel"), error => error.code === "BROWSER_PROVIDER_ERROR");
    assert.equal(f.records.get("steel").creationKey, creation); assert.equal(f.records.get("steel").sessionId, sessionIds[0]); assert.equal(f.records.get("steel").profileId, profile);
    assert.equal(rows.get(creation).state, "closing");
    const closed = await runtime[operation](email, agentId, "steel");
    assert.equal(closed.status, "stopped"); assert.equal(rows.get(creation).state, "closed");
    assert.equal(f.records.get("steel").creationKey, null); assert.equal(f.records.get("steel").sessionId, null);
    assert.deepEqual(f.calls.filter(([name]) => name === "paid_release").map(([, id]) => id), [sessionIds[0], sessionIds[0], sessionIds[0]]);
    client.sessions.list = list;
    const reopened = await runtime.startBrowserSession(email, agentId, "steel");
    assert.equal(reopened.sessionId, sessionIds[1]);
    if (operation === "closeBrowserSession") assert.equal(f.records.get("steel").profileId, profile);
    else assert.notEqual(f.records.get("steel").profileId, profile);
  }
});
