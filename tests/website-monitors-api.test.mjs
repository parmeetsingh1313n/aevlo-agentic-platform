import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const agentId = "11111111-1111-4111-8111-111111111111";
const monitorId = "22222222-2222-4222-8222-222222222222";
const version = "33333333-3333-4333-8333-333333333333";
const config = { name: "Issue watch", provider: "steel", targetUrl: "https://example.com/issues", timezone: "UTC", intervalMinutes: 60,
  activeDays: [0, 1, 2, 3, 4, 5, 6], extraction: { rootSelector: "main", recordSelector: ".issue", fields: [{ name: "id", selector: ".id", kind: "text" }], identityField: "id" },
  watch: { type: "new-records" }, evaluation: { mode: "fixed" }, notification: { tools: [] }, limits: { timeoutSeconds: 60, maxRecords: 100 } };
const snapshot = { observedAt: "2030-01-07T09:00:00.000Z", url: config.targetUrl, records: [{ id: "issue-1", values: { id: "issue-1" } }], complete: true, authenticationVerified: true };
const monitor = { monitorId, routineId: null, agentId, name: config.name, config, version, isActive: false, nextCheckAt: null, previewReady: false, baseline: null, lastCheck: null };
const request = (method, body, query = `agentId=${agentId}`) => new Request(`https://workspace.test/api/agent/monitors?${query}`, {
  method, ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
});
function fixture(overrides = {}) {
  const { createWebsiteMonitorsHandlers } = loadModule("lib/website-monitors-api.ts");
  const calls = [];
  const handlers = createWebsiteMonitorsHandlers({
    getSession: async () => ({ user: { email: " OWNER@EXAMPLE.TEST " } }),
    getAgent: async () => ({ agentId }),
    list: async (...args) => { calls.push(["list", ...args]); return [monitor]; },
    get: async (...args) => { calls.push(["get", ...args]); return monitor; },
    create: async (...args) => { calls.push(["create", ...args]); return monitor; },
    update: async (...args) => { calls.push(["update", ...args]); return { ...monitor, config: args[4], version: "44444444-4444-4444-8444-444444444444" }; },
    preview: async (...args) => { calls.push(["preview", ...args]); return { ...monitor, previewReady: true, baseline: args[4][1] }; },
    active: async (...args) => { calls.push(["active", ...args]); return { ...monitor, isActive: args[4] }; },
    remove: async (...args) => { calls.push(["remove", ...args]); return { monitorId }; },
    checks: async (...args) => { calls.push(["checks", ...args]); return []; },
    enqueue: async (...args) => { calls.push(["enqueue", ...args]); return { checkId: monitorId, status: "queued" }; },
    publish: async (...args) => { calls.push(["publish", ...args]); },
    collect: async (...args) => { calls.push(["collect", ...args]); return { ...snapshot, observedAt: calls.filter(([name]) => name === "collect").length === 1 ? snapshot.observedAt : "2030-01-07T09:01:00.000Z" }; },
    ...overrides,
  });
  return { handlers, calls };
}

test("monitor methods authenticate before parsing bodies or reaching owned storage", async () => {
  const f = fixture({ getSession: async () => null });
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    assert.equal((await f.handlers[method](request(method, { snapshots: [snapshot] }))).status, 401);
  }
  assert.deepEqual(f.calls, []);
});

test("monitor lists and history use both normalized owner and agent identity", async () => {
  const f = fixture();
  const response = await f.handlers.GET(request("GET"));
  assert.equal(response.status, 200); assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal((await response.json()).monitors[0].monitorId, monitorId);
  assert.deepEqual(f.calls[0], ["list", "owner@example.test", agentId]);
  const history = await f.handlers.GET(request("GET", undefined, `agentId=${agentId}&monitorId=${monitorId}`));
  assert.deepEqual((await history.json()).checks, []);
  assert.ok(f.calls.some(call => call[0] === "checks" && call[1] === "owner@example.test" && call[3] === monitorId));
});

test("missing owned agents or monitors never collect, mutate or load private history", async () => {
  const absentAgent = fixture({ getAgent: async () => null });
  assert.equal((await absentAgent.handlers.POST(request("POST", { agentId, config }))).status, 404);
  assert.deepEqual(absentAgent.calls, []);
  const absentMonitor = fixture({ get: async () => null });
  assert.equal((await absentMonitor.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "preview" }))).status, 404);
  assert.ok(!absentMonitor.calls.some(([name]) => ["collect", "preview"].includes(name)));
  assert.equal((await absentMonitor.handlers.GET(request("GET", undefined, `agentId=${agentId}&monitorId=${monitorId}`))).status, 404);
});

test("create validates reviewed configuration and conversion supplies the original routine identity/version", async () => {
  const f = fixture();
  assert.equal((await f.handlers.POST(request("POST", { agentId, config }))).status, 201);
  const created = f.calls.find(([name]) => name === "create");
  assert.equal(created[1], "owner@example.test"); assert.equal(created[2], agentId); assert.equal(created[3].watch.type, "new-records");
  const converted = await f.handlers.POST(request("POST", { agentId, config, routineId: monitorId, expectedVersion: "42" }));
  assert.equal(converted.status, 201);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.filter(([name]) => name === "create")[1][4])), { routineId: monitorId, expectedVersion: "42" });
  for (const invalid of [{ ...config, intervalMinutes: 4 }, { ...config, watch: { type: "arbitrary-script" } }]) {
    assert.equal((await f.handlers.POST(request("POST", { agentId, config: invalid }))).status, 400);
  }
});

test("preview accepts no client snapshots and saves two fresh server reads from the current version", async () => {
  const f = fixture();
  const body = { agentId, monitorId, expectedVersion: version, action: "preview" };
  assert.equal((await f.handlers.PATCH(request("PATCH", { ...body, snapshots: [snapshot, snapshot] }))).status, 400);
  const response = await f.handlers.PATCH(request("PATCH", body));
  assert.equal(response.status, 200); assert.equal((await response.json()).monitor.previewReady, true);
  const reads = f.calls.filter(([name]) => name === "collect");
  assert.equal(reads.length, 2); assert.equal(reads[0][1].userEmail, "owner@example.test"); assert.equal(reads[0][1].agentId, agentId);
  const saved = f.calls.find(([name]) => name === "preview");
  assert.equal(saved[5].length, 2); assert.notEqual(saved[5][0].observedAt, saved[5][1].observedAt);
});

test("stale preview versions and collector failure never save preview readiness", async () => {
  const stale = fixture({ get: async () => ({ ...monitor, version: "55555555-5555-4555-8555-555555555555" }) });
  assert.equal((await stale.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "preview" }))).status, 409);
  assert.ok(!stale.calls.some(([name]) => ["collect", "preview"].includes(name)));
  const broken = fixture({ collect: async () => { throw new Error("private-provider-secret"); } });
  const response = await broken.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "preview" }));
  assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("private-provider-secret"));
  assert.ok(!broken.calls.some(([name]) => name === "preview"));
});

test("check-now returns a durable accepted check even when publication fails", async () => {
  const f = fixture({ publish: async () => { throw new Error("offline"); } });
  const response = await f.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "check-now" }));
  assert.equal(response.status, 202); assert.equal((await response.json()).check.checkId, monitorId);
  assert.ok(f.calls.some(([name]) => name === "enqueue"));
});

test("unknown actions, extra credentials, invalid versions and oversized bodies cannot mutate monitors", async () => {
  const f = fixture();
  for (const body of [{ agentId, monitorId, expectedVersion: version, action: "click" },
    { agentId, monitorId, expectedVersion: version, action: "pause", token: "private" },
    { agentId, monitorId, expectedVersion: "42", action: "activate" }]) {
    assert.equal((await f.handlers.PATCH(request("PATCH", body))).status, 400);
  }
  const huge = request("POST", { agentId, config, padding: "x".repeat(400_000) });
  assert.equal((await f.handlers.POST(huge)).status, 413);
  assert.ok(!f.calls.some(([name]) => ["create", "update", "active", "remove", "enqueue"].includes(name)));
});

test("edit, activation, pause and deletion pass only owned current revisions to storage", async () => {
  const f = fixture();
  const body = { agentId, monitorId, expectedVersion: version };
  const edited = await f.handlers.PATCH(request("PATCH", { ...body, action: "edit", config: { ...config, name: "Reviewed issues" } }));
  assert.equal(edited.status, 200); assert.equal((await edited.json()).monitor.config.name, "Reviewed issues");
  for (const action of ["activate", "pause"]) {
    const response = await f.handlers.PATCH(request("PATCH", { ...body, action }));
    assert.equal(response.status, 200); assert.equal((await response.json()).monitor.isActive, action === "activate");
  }
  const deleted = await f.handlers.DELETE(request("DELETE", body));
  assert.deepEqual(await deleted.json(), { deleted: true, monitorId });
  for (const method of ["PATCH", "DELETE"]) {
    const stale = await f.handlers[method](request(method, { ...body, expectedVersion: "44444444-4444-4444-8444-444444444444", action: "pause" }));
    assert.equal(stale.status, method === "DELETE" ? 400 : 409);
  }
  for (const name of ["update", "active", "remove"]) {
    const call = f.calls.find(([kind]) => kind === name);
    assert.deepEqual(call.slice(1, 5), ["owner@example.test", agentId, monitorId, version]);
  }
});

test("a version change between fresh reads stops preview without collecting again or saving", async () => {
  let reads = 0;
  const f = fixture({
    get: async () => ({ ...monitor, version: reads ? "55555555-5555-4555-8555-555555555555" : version }),
    collect: async () => { reads++; return snapshot; },
  });
  const response = await f.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "preview" }));
  assert.equal(response.status, 409); assert.equal(reads, 1);
  assert.ok(!f.calls.some(([name]) => name === "preview"));
});

test("typed storage errors expose safe recovery codes while unexpected failures hide internals", async () => {
  const failure = Object.assign(new Error("Preview the current configuration before activation."), { name: "MonitorError", status: 409, code: "MONITOR_PREVIEW_REQUIRED" });
  const f = fixture({ active: async () => { throw failure; } });
  const response = await f.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "activate" }));
  assert.equal(response.status, 409); assert.equal((await response.json()).code, "MONITOR_PREVIEW_REQUIRED");
  const broken = fixture({ active: async () => { throw Object.assign(new Error("database-password"), { status: 409, code: "MONITOR_CONFLICT" }); } });
  const hidden = await broken.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "pause" }));
  assert.equal(hidden.status, 503); assert.ok(!(await hidden.text()).includes("database-password"));
});

test("each fresh preview read has a 450-second cap even for a 900-second scheduled definition", async t => {
  const durations = [], original = AbortSignal.timeout;
  AbortSignal.timeout = duration => { durations.push(duration); return new AbortController().signal; };
  t.after(() => { AbortSignal.timeout = original; });
  const longConfig = { ...config, limits: { ...config.limits, timeoutSeconds: 900 } };
  const f = fixture({ get: async () => ({ ...monitor, config: longConfig }) });
  const response = await f.handlers.PATCH(request("PATCH", { agentId, monitorId, expectedVersion: version, action: "preview" }));
  assert.equal(response.status, 200);
  assert.deepEqual(durations, [450_000, 450_000]);
  const reads = f.calls.filter(([name]) => name === "collect");
  assert.equal(reads.length, 2); assert.ok(reads.every(([, input]) => input.config.limits.timeoutSeconds === 900));
});
