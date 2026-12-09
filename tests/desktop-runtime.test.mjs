import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import sharp from "sharp";
import { AuthenticationError, SandboxNotFoundError } from "@e2b/desktop";
import { loadModule } from "./helpers/load-ts-module.mjs";

const filename = resolve("lib/desktop-runtime.ts");
const nativeRequire = createRequire(filename);
const target = { exports: {} };
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename });
runInNewContext(compiled.outputText, { module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout,
  require(name) {
    if (name === "server-only") return {};
    if (name === "@/db/agent-desktops") return { agentDesktopStore: {} };
    if (name === "./desktop-types") return loadModule("lib/desktop-types.ts");
    return nativeRequire(name);
  },
}, { filename });
const { createDesktopRuntime, desktopOwnerKey, validateDesktopUrl, compressDesktopScreenshot, isPublicDesktopAddress } = target.exports;
const { DesktopRuntimeError, desktopActionSchema } = loadModule("lib/desktop-types.ts");
const email = "desktop-owner@example.test";
const agentId = "12345678-1234-4234-8234-123456789abc";
const timestamp = new Date("2026-12-01T10:00:00Z");
const preview = await sharp({ create: { width: 640, height: 400, channels: 3, background: "#615448" } }).jpeg().toBuffer();

function fixture({ configured = true, record = null, compress = async () => preview } = {}) {
  let saved = record;
  let lease = null;
  const calls = [];
  const infos = new Map();
  const handles = new Map();
  let viewerGeneration = 0;
  const provider = {
    async inspect(id) { calls.push(["inspect", id]); if (!infos.has(id)) throw new SandboxNotFoundError("private provider body"); return infos.get(id); },
    async find(metadata) { calls.push(["find", metadata]); return [...infos.values()].filter(info => Object.entries(metadata).every(([key, value]) => info.metadata[key] === value)); },
    async create(metadata) { const id = `vm-${infos.size + 1}`; calls.push(["create", metadata]); infos.set(id, { sessionId: id, state: "running", metadata, startedAt: timestamp }); return handle(id); },
    async connect(id) { calls.push(["connect", id]); const info = await this.inspect(id); info.state = "running"; return handle(id); },
    async pause(id) { calls.push(["pause", id]); infos.get(id).state = "paused"; },
    async kill(id) { calls.push(["kill", id]); infos.delete(id); },
  };
  const handle = (id) => {
    const value = {
      sessionId: id,
      async setTimeout(ms) { calls.push(["timeout", id, ms]); },
      async viewer() { calls.push(["viewer", id]); return `https://6080-${id}.e2b.app/vnc.html?password=fixture-viewer-${++viewerGeneration}`; },
      async screenshot() { calls.push(["screenshot", id]); return Buffer.from("fixture-source"); },
      async action(action) { calls.push(["action", id, action]); },
    };
    handles.set(id, value); return value;
  };
  const store = {
    async read(owner, id) { calls.push(["read", owner, id]); return saved; },
    async acquire(owner, id) {
      calls.push(["acquire", owner, id]); if (lease) return null;
      lease = "lease-fixture";
      saved ??= { userEmail: owner, agentId: id, sessionId: null, status: "stopped", creationKey: null, startedAt: null, lastActivityAt: null };
      return { leaseId: lease, record: { ...saved } };
    },
    async save(owner, id, leaseId, patch) { assert.equal(leaseId, lease); saved = { ...saved, ...patch }; calls.push(["save", patch]); return { ...saved }; },
    async release(owner, id, leaseId) { assert.equal(leaseId, lease); calls.push(["release"]); lease = null; },
  };
  const runtime = () => createDesktopRuntime({ store, provider, configured: () => configured, now: () => timestamp,
    compress, resolveHost: async () => ["93.184.216.34"] });
  return { calls, provider, store, infos, handles, runtime, get record() { return saved; }, set record(value) { saved = value; } };
}

test("desktop ownership metadata is normalized and does not disclose email or agent IDs", () => {
  const key = desktopOwnerKey(email, agentId);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, desktopOwnerKey(`  ${email.toUpperCase()} `, agentId));
  assert.notEqual(key, desktopOwnerKey("another@example.test", agentId));
});

test("unconfigured status requires no database/provider calls and start is safely refused", async () => {
  const f = fixture({ configured: false }); const runtime = f.runtime();
  assert.equal((await runtime.getDesktopSession(email, agentId)).status, "not_configured");
  await assert.rejects(runtime.startDesktopSession(email, agentId), error => error instanceof DesktopRuntimeError && error.code === "DESKTOP_NOT_CONFIGURED");
  assert.equal(f.calls.length, 0);
});

test("first start persists recovery identity before create and returns one authenticated viewer", async () => {
  const f = fixture(); const runtime = f.runtime();
  const initial = await runtime.startDesktopSession(email, agentId);
  assert.equal(initial.status, "running"); assert.equal(initial.sessionId, "vm-1"); assert.match(initial.viewerUrl, /password=/);
  const saving = f.calls.findIndex(call => call[0] === "save" && call[1].creationKey);
  const creating = f.calls.findIndex(call => call[0] === "create"); assert.ok(saving < creating);
  assert.equal(f.record.lastActivityAt.toISOString(), timestamp.toISOString());
  await runtime.startDesktopSession(email, agentId);
  assert.equal(f.calls.filter(call => call[0] === "create").length, 1);
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 1);
  assert.ok(f.calls.filter(call => call[0] === "timeout").every(call => call[2] === 120_000));
});

test("deletion closure kills the owned desktop and does not create a replacement", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId); f.calls.length = 0;
  const closed = await runtime.closeDesktopSession(email, agentId);
  assert.equal(closed.status, "stopped"); assert.equal(closed.sessionId, null);
  assert.equal(f.record.creationKey, null);
  assert.equal(f.calls.filter(call => call[0] === "kill").length, 1);
  assert.equal(f.calls.filter(call => ["create", "connect", "viewer", "timeout"].includes(call[0])).length, 0);
  f.calls.length = 0; await runtime.closeDesktopSession(email, agentId);
  assert.equal(f.calls.filter(call => call[0] === "kill").length, 0);
});

test("status and thumbnail reads never connect, resume, rotate the stream, or extend timeout", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId);
  f.calls.length = 0;
  assert.equal((await runtime.getDesktopSession(email, agentId)).status, "running");
  assert.equal((await runtime.captureDesktopPreview(email, agentId)).length, preview.length);
  assert.deepEqual(f.calls.map(call => call[0]), ["read", "inspect", "read", "inspect", "screenshot"]);
  f.calls.length = 0;
  const restarted = f.runtime();
  assert.equal((await restarted.getDesktopSession(email, agentId)).viewerUrl, null);
  assert.equal(await restarted.captureDesktopPreview(email, agentId), null);
  assert.ok(f.calls.every(call => ["read", "inspect"].includes(call[0])));
});

test("provider auto-pause is observed accurately and explicit resume preserves the existing identity", async () => {
  const f = fixture(); const runtime = f.runtime(); const original = await runtime.startDesktopSession(email, agentId);
  f.infos.get("vm-1").state = "paused"; f.calls.length = 0;
  const paused = await runtime.getDesktopSession(email, agentId); assert.equal(paused.status, "paused"); assert.equal(paused.viewerUrl, null);
  assert.equal(await runtime.captureDesktopPreview(email, agentId), null);
  await assert.rejects(runtime.performDesktopAction(email, agentId, { type: "click", x: 100, y: 100 }), error => error.code === "DESKTOP_PAUSED");
  const resumed = await runtime.startDesktopSession(email, agentId);
  assert.equal(resumed.sessionId, "vm-1"); assert.equal(resumed.status, "running");
  assert.notEqual(resumed.viewerUrl, original.viewerUrl);
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 1);
  assert.equal(f.calls.filter(call => call[0] === "create").length, 0);
});

test("explicit reconnect rotates the cached viewer on the same VM while ordinary start and GET reuse it", async () => {
  const f = fixture(); const runtime = f.runtime(); const original = await runtime.startDesktopSession(email, agentId);
  const repeated = await runtime.startDesktopSession(email, agentId); const inspected = await runtime.getDesktopSession(email, agentId);
  assert.equal(repeated.viewerUrl, original.viewerUrl); assert.equal(inspected.viewerUrl, original.viewerUrl);
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 1); f.calls.length = 0;
  const reconnected = await runtime.reconnectDesktopSession(email, agentId);
  assert.equal(reconnected.sessionId, original.sessionId); assert.notEqual(reconnected.viewerUrl, original.viewerUrl);
  assert.equal(f.calls.filter(call => call[0] === "connect").length, 1);
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 1);
  assert.equal(f.calls.filter(call => ["create", "kill"].includes(call[0])).length, 0);
});

test("resuming an auto-paused VM invalidates its viewer even without a preceding GET", async () => {
  const f = fixture(); const runtime = f.runtime(); const original = await runtime.startDesktopSession(email, agentId);
  f.infos.get(original.sessionId).state = "paused";
  const resumed = await runtime.startDesktopSession(email, agentId);
  assert.equal(resumed.sessionId, original.sessionId); assert.notEqual(resumed.viewerUrl, original.viewerUrl);
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 2);
});

test("reconnect cannot create a new VM for an agent that has not activated one", async () => {
  const f = fixture(); const runtime = f.runtime();
  await assert.rejects(runtime.reconnectDesktopSession(email, agentId), error => error.code === "DESKTOP_NOT_STARTED");
  assert.equal(f.calls.filter(call => ["create", "connect", "viewer"].includes(call[0])).length, 0);
});

test("pause confirms provider state; expired sessions are never silently replaced", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId);
  assert.equal((await runtime.pauseDesktopSession(email, agentId)).status, "paused");
  f.infos.clear(); f.calls.length = 0;
  assert.equal((await runtime.getDesktopSession(email, agentId)).status, "expired");
  await assert.rejects(runtime.startDesktopSession(email, agentId), error => error.code === "DESKTOP_EXPIRED");
  assert.equal(f.calls.filter(call => call[0] === "create").length, 0);
});

test("uncertain create is recovered by persisted metadata; unresolved outcomes refuse new creation or reset", async () => {
  const f = fixture(); const runtime = f.runtime();
  const realCreate = f.provider.create.bind(f.provider);
  f.provider.create = async metadata => { await realCreate(metadata); throw new Error("private upstream timeout/key"); };
  await assert.rejects(runtime.startDesktopSession(email, agentId), error => error.code === "DESKTOP_PROVIDER_ERROR" && !error.message.includes("private"));
  assert.ok(f.record.creationKey); assert.equal(f.record.sessionId, null);
  const recovered = await runtime.startDesktopSession(email, agentId); assert.equal(recovered.sessionId, "vm-1");
  assert.equal(f.calls.filter(call => call[0] === "create").length, 1);
  const uncertain = fixture(); uncertain.provider.create = async () => { throw new Error("unknown response"); }; const pending = uncertain.runtime();
  await assert.rejects(pending.startDesktopSession(email, agentId));
  await assert.rejects(pending.startDesktopSession(email, agentId), error => error.code === "DESKTOP_CREATE_UNCERTAIN");
  await assert.rejects(pending.resetDesktopSession(email, agentId), error => error.code === "DESKTOP_CREATE_UNCERTAIN");
});

test("a definitive authentication refusal clears only the creation reservation and does not leak provider text", async () => {
  const f = fixture(); f.provider.create = async () => { throw new AuthenticationError("secret-api-key-fixture"); };
  await assert.rejects(f.runtime().startDesktopSession(email, agentId), error => error.code === "DESKTOP_AUTH_FAILED" && !error.message.includes("secret-api"));
  assert.equal(f.record.creationKey, null); assert.equal(f.record.status, "stopped");
});

test("provider metadata mismatch rejects saved-session access before connect, actions, or reset", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId);
  f.infos.get("vm-1").metadata.owner = desktopOwnerKey("other@example.test", agentId); f.calls.length = 0;
  await assert.rejects(runtime.getDesktopSession(email, agentId), error => error.code === "DESKTOP_OWNER_MISMATCH");
  await assert.rejects(runtime.resetDesktopSession(email, agentId), error => error.code === "DESKTOP_OWNER_MISMATCH");
  assert.equal(f.calls.filter(call => ["kill", "connect", "action"].includes(call[0])).length, 0);
});

test("actions validate boundaries before dispatch; screenshots and heartbeats renew only the running session", async () => {
  const f = fixture(); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId); f.calls.length = 0;
  await assert.rejects(runtime.performDesktopAction(email, agentId, { type: "click", x: 1280, y: 0 }), error => error.code === "DESKTOP_INVALID_ACTION");
  await assert.rejects(runtime.performDesktopAction(email, agentId, { type: "press_key", key: "Return; echo unsafe" }), error => error.code === "DESKTOP_INVALID_ACTION");
  assert.equal(f.calls.length, 0);
  const result = await runtime.performDesktopAction(email, agentId, { type: "screenshot" }); assert.equal(result.image.mimeType, "image/jpeg");
  assert.equal(result.image.width, 640); assert.equal(result.image.height, 400);
  assert.deepEqual(Buffer.from(result.image.data, "base64"), preview);
  await runtime.performDesktopAction(email, agentId, { type: "heartbeat" });
  await runtime.performDesktopAction(email, agentId, { type: "type_text", text: "typed content" });
  assert.equal(f.calls.filter(call => call[0] === "viewer").length, 0);
  assert.equal(f.calls.filter(call => call[0] === "action").length, 1);
  assert.equal(desktopActionSchema.safeParse({ type: "scroll", direction: "down", amount: 11 }).success, false);
});

test("concurrent starts are serialized by the persistent operation lease", async () => {
  const f = fixture(); const runtime = f.runtime(); const anotherServer = f.runtime();
  const realCreate = f.provider.create.bind(f.provider); let finish;
  const barrier = new Promise(resolve => { finish = resolve; });
  f.provider.create = async metadata => { await barrier; return realCreate(metadata); };
  const first = runtime.startDesktopSession(email, agentId);
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(anotherServer.startDesktopSession(email, agentId), error => error.code === "DESKTOP_BUSY");
  finish(); await first;
  assert.equal(f.calls.filter(call => call[0] === "create").length, 1);
});

test("reset recovers every matching owned creation before replacing the desktop", async () => {
  const f = fixture({ record: { userEmail: email, agentId, sessionId: null, creationKey: "earlier-creation", status: "error", startedAt: null, lastActivityAt: null } });
  const metadata = { app: "aevlo-desktop", owner: desktopOwnerKey(email, agentId), creation: "earlier-creation" };
  for (const id of ["recovered-1", "recovered-2"]) f.infos.set(id, { sessionId: id, state: "paused", metadata: { ...metadata }, startedAt: timestamp });
  f.infos.set("foreign", { sessionId: "foreign", state: "running", metadata: { ...metadata, owner: desktopOwnerKey("other@example.test", agentId) }, startedAt: timestamp });
  const runtime = f.runtime();
  await assert.rejects(runtime.startDesktopSession(email, agentId), error => error.code === "DESKTOP_CREATE_UNCERTAIN");
  const result = await runtime.resetDesktopSession(email, agentId);
  assert.equal(result.status, "running"); assert.deepEqual(f.calls.filter(call => call[0] === "kill").map(call => call[1]), ["recovered-1", "recovered-2"]);
  assert.ok(f.infos.has("foreign")); assert.notEqual(f.record.creationKey, "earlier-creation");
  assert.equal(f.calls.filter(call => call[0] === "create").length, 1);
});

test("recovery metadata returned by a provider is checked again before connect or reset", async () => {
  const f = fixture({ record: { userEmail: email, agentId, sessionId: null, creationKey: "earlier-creation", status: "error", startedAt: null, lastActivityAt: null } });
  f.provider.find = async () => [{ sessionId: "foreign", state: "paused", metadata: { app: "aevlo-desktop", owner: "foreign-owner", creation: "earlier-creation" }, startedAt: timestamp }];
  const runtime = f.runtime();
  await assert.rejects(runtime.startDesktopSession(email, agentId), error => error.code === "DESKTOP_OWNER_MISMATCH");
  await assert.rejects(runtime.resetDesktopSession(email, agentId), error => error.code === "DESKTOP_OWNER_MISMATCH");
  assert.equal(f.calls.filter(call => ["connect", "kill", "create"].includes(call[0])).length, 0);
  assert.equal(f.record.creationKey, "earlier-creation");
});

test("screenshots reject compressor output exceeding byte or dimension bounds", async () => {
  const tooWide = await sharp({ create: { width: 1281, height: 200, channels: 3, background: "#615448" } }).jpeg().toBuffer();
  for (const image of [Buffer.concat([preview, Buffer.alloc(128 * 1024)]), tooWide]) {
    const f = fixture({ compress: async () => image }); const runtime = f.runtime(); await runtime.startDesktopSession(email, agentId); f.calls.length = 0;
    await assert.rejects(runtime.performDesktopAction(email, agentId, { type: "screenshot" }), error => error.code === "DESKTOP_SCREENSHOT_INVALID");
    assert.equal(f.calls.filter(call => call[0] === "save").length, 0);
    assert.equal(f.calls.at(-1)[0], "release");
  }
});

test("cancelled work dispatches nothing and reset kills the previous identity before creating the new one", async () => {
  const f = fixture(); const runtime = f.runtime(); const controller = new AbortController(); controller.abort();
  await assert.rejects(runtime.startDesktopSession(email, agentId, controller.signal), error => error.code === "DESKTOP_CANCELLED"); assert.equal(f.calls.length, 0);
  await runtime.startDesktopSession(email, agentId); f.calls.length = 0;
  await runtime.resetDesktopSession(email, agentId);
  const kill = f.calls.findIndex(call => call[0] === "kill"); const create = f.calls.findIndex(call => call[0] === "create"); assert.ok(kill >= 0 && kill < create);
});

test("website validation blocks private addresses, mixed DNS responses, credentials, unsafe schemes, and arbitrary ports", async () => {
  const publicDns = async () => ["93.184.216.34"];
  for (const url of ["file:///etc/passwd", "https://localhost", "http://127.1", "http://2130706433", "http://[::1]", "https://10.0.0.5", "https://example.com:9222", "https://user:password@example.com"]) await assert.rejects(validateDesktopUrl(url, publicDns));
  await assert.rejects(validateDesktopUrl("https://example.com", async () => ["93.184.216.34", "169.254.169.254"]));
  assert.equal(await validateDesktopUrl("https://example.com/search?q=%24%28test%29", publicDns), "https://example.com/search?q=%24%28test%29");
  assert.equal(isPublicDesktopAddress("192.168.0.1"), false); assert.equal(isPublicDesktopAddress("100.64.1.1"), false); assert.equal(isPublicDesktopAddress("fc00::1"), false);
});

test("real screenshot compression produces JPEG within the byte/dimension budget and rejects oversized inputs", async () => {
  const source = await sharp({ create: { width: 2560, height: 1600, channels: 3, background: "#615448" } }).png().toBuffer();
  const preview = await compressDesktopScreenshot(source);
  assert.ok(preview.length <= 128 * 1024); const info = await sharp(preview).metadata();
  assert.equal(info.format, "jpeg"); assert.ok(info.width <= 1280 && info.height <= 800);
  await assert.rejects(compressDesktopScreenshot(Buffer.alloc(8 * 1024 * 1024 + 1)), error => error.code === "DESKTOP_SCREENSHOT_INVALID");
});
