import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createAgentRoutinesHandlers } = loadModule("lib/agent-routines-api.ts");
const { RoutineError, validateCreateRoutineInput, validateUpdateRoutineInput, validateDeleteRoutineInput, sameRoutineFields } = loadModule("lib/agent-routines-validation.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const routineId = "22222222-2222-4222-8222-222222222222";
const catalog = [{ slug: "github", name: "GitHub", description: "Repository tasks", category: "Development", isActive: true }];
const proposal = { id: routineId, name: "Weekly issue review", goal: "Review open issues", instructions: "Review open repository issues and prepare a summary.",
  schedule: { frequency: "weekly", startDate: "2030-12-01", time: "09:30", timezone: "Asia/Kolkata", days: [1, 3], monthDay: null },
  tools: [{ slug: "github", name: "GitHub", description: "Repository tasks", reason: "Read issues" }] };
const record = { routineId, agentId, ...proposal, id: undefined, tools: ["github"], isActive: false, nextRunAt: new Date("2030-12-02T04:00:00Z"), createdAt: new Date("2026-11-29T09:00:00Z"), version: "42" };
delete record.id;
const request = (method = "GET", body) => new Request(`https://workspace.test/api/agent/routines?agentId=${agentId}`, {
  method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});
function fixture(overrides = {}) {
  const calls = [];
  const handlers = createAgentRoutinesHandlers({
    getSession: async () => ({ user: { email: " OWNER@EXAMPLE.TEST " } }),
    getAgent: async (...args) => { calls.push(["agent", ...args]); return { agentId, tools: ["github"], composioSessionId: "private-session" }; },
    catalog: async () => catalog, list: async (...args) => { calls.push(["list", ...args]); return [record]; },
    get: async (...args) => { calls.push(["get", ...args]); return null; },
    readiness: async (...args) => { calls.push(["readiness", ...args]); return [{ slug: "github", enabled: true, connection: "ready" }]; },
    create: async (...args) => { calls.push(["create", ...args]); return { routine: record, created: true }; },
    update: async (...args) => { calls.push(["update", ...args]); return { ...record, ...(args[0].routine ?? { isActive: args[0].isActive }), nextRunAt: args[2] === undefined ? record.nextRunAt : args[2], version: "43" }; },
    delete: async (...args) => { calls.push(["delete", ...args]); return { routineId }; },
    nextRun: (...args) => { calls.push(["nextRun", ...args]); return new Date("2030-12-02T04:00:00Z"); }, now: () => new Date("2026-11-29T09:00:00Z"),
    ...overrides,
  });
  return { handlers, calls };
}
const writeBodies = { POST: { agentId, routine: proposal }, PATCH: { agentId, routineId, expectedVersion: "42", routine: proposal }, DELETE: { agentId, routineId, expectedVersion: "42" } };

test("routine methods authenticate before parsing bodies, looking up agents or writing", async () => {
  const { handlers, calls } = fixture({ getSession: async () => null });
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) assert.equal((await handlers[method](request(method, writeBodies[method]))).status, 401);
  assert.deepEqual(calls, []);
});
test("routine list is agent/owner scoped and exposes catalog display data, ISO dates and edit versions", async () => {
  const { handlers, calls } = fixture(); const response = await handlers.GET(request()); const body = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(calls.find(([name]) => name === "list"), ["list", "owner@example.test", agentId]);
  assert.equal(body.routines[0].version, "42"); assert.equal(body.routines[0].createdAt, "2026-11-29T09:00:00.000Z");
  assert.equal(body.routines[0].tools[0].name, "GitHub"); assert.equal(body.routines[0].isActive, false);
  assert.ok(!JSON.stringify(body).includes("private-session")); assert.ok(!JSON.stringify(body).includes("owner@example.test"));
});
test("another owner's or unavailable agent never reaches routine storage", async () => {
  const { handlers, calls } = fixture({ getAgent: async () => null });
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) assert.equal((await handlers[method](request(method, writeBodies[method]))).status, 404);
  assert.deepEqual(calls, []);
});
test("create saves a complete inactive draft once with its stable proposal ID and computed next-run preview", async () => {
  const { handlers, calls } = fixture(); const response = await handlers.POST(request("POST", writeBodies.POST));
  assert.equal(response.status, 201); const body = await response.json(); assert.equal(body.created, true); assert.equal(body.routine.isActive, false);
  const saved = calls.find(([name]) => name === "create"); assert.equal(saved[1].routineId, routineId); assert.equal(saved[2], "owner@example.test");
  assert.equal(saved[3].toISOString(), "2030-12-02T04:00:00.000Z"); assert.deepEqual(JSON.parse(JSON.stringify(saved[1].tools)), ["github"]);
  assert.ok(calls.some(([name]) => name === "readiness"));
});
test("an identical create replay returns persisted state without rechecking disconnected tools or rewriting it", async () => {
  const { handlers, calls } = fixture({ get: async () => ({ ...record, isActive: true }) });
  const body = await (await handlers.POST(request("POST", writeBodies.POST))).json();
  assert.equal(body.created, false); assert.equal(body.routine.isActive, true);
  assert.ok(!calls.some(([name]) => ["create", "readiness", "nextRun"].includes(name)));
  const conflict = fixture({ get: async () => ({ ...record, name: "Changed saved routine" }) });
  assert.equal((await conflict.handlers.POST(request("POST", writeBodies.POST))).status, 409);
});
test("create, content update and activation require verified selected account access; deactivation remains available", async () => {
  for (const state of [{ slug: "github", enabled: true, connection: "not_connected" }, { slug: "github", enabled: true, connection: "unavailable" },
    { slug: "github", enabled: false, connection: "ready" }]) {
    for (const method of ["POST", "PATCH"]) {
      const { handlers, calls } = fixture({ get: async () => method === "POST" ? null : record, readiness: async () => [state] });
      const body = method === "PATCH" ? { ...writeBodies.PATCH, routine: { ...proposal, name: "Changed routine draft" } } : writeBodies[method];
      const response = await handlers[method](request(method, body)); assert.equal(response.status, 409);
      assert.ok(!calls.some(([name]) => ["create", "update"].includes(name)));
    }
  }
  const off = fixture({ get: async () => ({ ...record, isActive: true }), readiness: async () => assert.fail("Deactivation must work when tools are disconnected.") });
  const body = await (await off.handlers.PATCH(request("PATCH", { agentId, routineId, expectedVersion: "42", isActive: false }))).json();
  assert.equal(body.routine.isActive, false); assert.equal(body.routine.nextRunAt, null);
  const on = fixture({ get: async () => record });
  const activated = await (await on.handlers.PATCH(request("PATCH", { agentId, routineId, expectedVersion: "42", isActive: true }))).json();
  assert.equal(activated.routine.isActive, true); assert.ok(activated.routine.nextRunAt);
});
test("an identical content update replay returns the saved result without repeating readiness checks or scheduling", async () => {
  const { handlers, calls } = fixture({ get: async () => record, nextRun: () => assert.fail("A replay preserves its next-run preview."),
    readiness: async () => assert.fail("A replay does not need new consent.") });
  const response = await handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, expectedVersion: "0" }));
  assert.equal(response.status, 200); assert.equal((await response.json()).routine.version, "42");
  assert.ok(!calls.some(([name]) => name === "update"));
});
test("missing, duplicate, disabled and inactive catalog requirements cannot be saved", async () => {
  for (const readiness of [[], [{ slug: "github", enabled: true, connection: "ready" }, { slug: "github", enabled: true, connection: "ready" }]]) {
    const { handlers, calls } = fixture({ readiness: async () => readiness });
    assert.equal((await handlers.POST(request("POST", writeBodies.POST))).status, 409); assert.ok(!calls.some(([name]) => name === "create"));
  }
  const disabled = fixture({ getAgent: async () => ({ agentId, tools: [], composioSessionId: null }) });
  assert.equal((await disabled.handlers.POST(request("POST", writeBodies.POST))).status, 409);
  const inactive = fixture({ catalog: async () => [{ ...catalog[0], isActive: false }] });
  assert.equal((await inactive.handlers.POST(request("POST", writeBodies.POST))).status, 400);
});
test("a selection changed while provider status loaded rejects saving and provider failures keep credentials private", async () => {
  let reads = 0;
  const changed = fixture({ getAgent: async () => ({ agentId, tools: ++reads === 1 ? ["github"] : [], composioSessionId: null }) });
  assert.equal((await changed.handlers.POST(request("POST", writeBodies.POST))).status, 409);
  assert.ok(!changed.calls.some(([name]) => name === "create"));
  const failed = fixture({ readiness: async () => { throw new Error("private-api-key"); } });
  const response = await failed.handlers.POST(request("POST", writeBodies.POST)); assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes("private-api-key"));
});
test("an update preserves its target ID and version and deleting acts only on the owned saved target", async () => {
  const { handlers, calls } = fixture({ get: async () => record });
  const changed = { ...proposal, id: "33333333-3333-4333-8333-333333333333", name: "Updated issue review" };
  const updated = await (await handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, routine: changed }))).json(); assert.equal(updated.routine.name, changed.name);
  const saved = calls.find(([name]) => name === "update"); assert.equal(saved[1].routineId, routineId); assert.equal(saved[1].expectedVersion, "42");
  const response = await handlers.DELETE(request("DELETE", writeBodies.DELETE)); assert.deepEqual(await response.json(), { deleted: true, routineId });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([name]) => name === "delete")[1])), writeBodies.DELETE); assert.equal(calls.find(([name]) => name === "delete")[2], "owner@example.test");
  const absent = fixture(); assert.equal((await absent.handlers.DELETE(request("DELETE", writeBodies.DELETE))).status, 404);
});
test("stale writes return a conflict and unexpected persistence failures never claim saved or deleted success", async () => {
  for (const method of ["PATCH", "DELETE"]) {
    const target = method === "PATCH" ? "update" : "delete";
    const { handlers } = fixture({ get: async () => record, [target]: async () => { throw new RoutineError("Reload the saved routine.", 409, "ROUTINE_CONFLICT"); } });
    const body = method === "PATCH" ? { ...writeBodies.PATCH, routine: { ...proposal, name: "Changed draft" } } : writeBodies[method];
    const response = await handlers[method](request(method, body)); assert.equal(response.status, 409); assert.equal((await response.json()).code, "ROUTINE_CONFLICT");
  }
  const failed = fixture({ create: async () => { throw new Error("private database connection"); } });
  const response = await failed.handlers.POST(request("POST", writeBodies.POST)); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("private database"));
});
test("a schedule with no future occurrence cannot create or activate a routine", async () => {
  const { handlers, calls } = fixture({ nextRun: () => null }); assert.equal((await handlers.POST(request("POST", writeBodies.POST))).status, 400);
  assert.ok(!calls.some(([name]) => name === "create"));
  const activate = fixture({ get: async () => record, nextRun: () => null });
  const response = await activate.handlers.PATCH(request("PATCH", { agentId, routineId, expectedVersion: "42", isActive: true }));
  assert.equal(response.status, 400); assert.equal((await response.json()).code, "INVALID_ROUTINE_SCHEDULE");
  assert.ok(!activate.calls.some(([name]) => name === "update"));
});

test("name, goal and instruction edits of elapsed one-time routines preserve activation and persisted next-run state", async () => {
  const once = { ...proposal.schedule, frequency: "once", startDate: "2026-11-01", days: [] };
  for (const isActive of [false, true]) {
    for (const nextRunAt of [null, new Date("2026-11-01T04:00:00Z")]) {
      for (const change of [{ name: "Renamed one-time routine" }, { goal: "Review campaign progress" }, { instructions: "Prepare a campaign summary." }]) {
        const existing = { ...record, schedule: once, isActive, nextRunAt };
        const saved = [];
        const f = fixture({ get: async () => existing, nextRun: () => assert.fail("An unchanged schedule must not be recomputed."),
          update: async (input, email, next) => { saved.push({ input, email, next }); return { ...existing, ...input.routine, version: "43" }; } });
        const response = await f.handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, routine: { ...proposal, schedule: once, ...change } }));
        assert.equal(response.status, 200);
        const result = (await response.json()).routine;
        assert.equal(result.isActive, isActive);
        assert.equal(result.nextRunAt, nextRunAt?.toISOString() ?? null);
        assert.deepEqual(result.schedule, once);
        assert.equal(result.version, "43");
        assert.equal(saved.length, 1); assert.equal(saved[0].next, undefined);
        assert.equal("isActive" in saved[0].input, false);
      }
    }
  }
});

test("content edits preserve a semantically identical schedule despite JSONB key and weekday ordering", async () => {
  const existing = { ...record, isActive: true, nextRunAt: null,
    schedule: { monthDay: null, days: [3, 1], timezone: "Asia/Kolkata", time: "09:30", startDate: "2030-12-01", frequency: "weekly" } };
  const f = fixture({ get: async () => existing, nextRun: () => assert.fail("Weekday order does not change the schedule."),
    update: async (input, _email, next) => { assert.equal(next, undefined); return { ...existing, ...input.routine, version: "43" }; } });
  const response = await f.handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, routine: { ...proposal, name: "Renamed weekly routine" } }));
  assert.equal(response.status, 200); const result = (await response.json()).routine;
  assert.equal(result.isActive, true); assert.equal(result.nextRunAt, null);
});

test("changing a saved schedule still requires and persists a future occurrence without changing activation", async () => {
  for (const isActive of [false, true]) {
    const existing = { ...record, isActive, schedule: { ...proposal.schedule, frequency: "once", startDate: "2026-11-01", days: [] }, nextRunAt: null };
    const changed = { ...proposal, schedule: { ...existing.schedule, startDate: "2030-12-01" } };
    const expired = fixture({ get: async () => existing, nextRun: () => null });
    const response = await expired.handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, routine: changed }));
    assert.equal(response.status, 400); assert.equal((await response.json()).code, "INVALID_ROUTINE_SCHEDULE");
    assert.ok(!expired.calls.some(([name]) => name === "update"));
    const future = new Date("2030-12-01T04:00:00Z");
    const ready = fixture({ get: async () => existing, nextRun: () => future,
      update: async (input, _email, next) => { assert.equal(next, future); return { ...existing, ...input.routine, nextRunAt: next, version: "43" }; } });
    const saved = await ready.handlers.PATCH(request("PATCH", { ...writeBodies.PATCH, routine: changed }));
    assert.equal(saved.status, 200); const result = (await saved.json()).routine;
    assert.equal(result.isActive, isActive); assert.equal(result.nextRunAt, future.toISOString());
  }
});
test("validation rejects forged ownership fields, invalid schedules, duplicate tools and missing optimistic tokens", () => {
  for (const input of [{ ...writeBodies.POST, userEmail: "foreign@example.test" }, { ...writeBodies.POST, routine: { ...proposal, id: "not-a-uuid" } },
    { ...writeBodies.POST, routine: { ...proposal, schedule: { ...proposal.schedule, time: "25:00" } } },
    { ...writeBodies.POST, routine: { ...proposal, tools: [...proposal.tools, ...proposal.tools] } }]) assert.throws(() => validateCreateRoutineInput(input), RoutineError);
  assert.throws(() => validateUpdateRoutineInput({ ...writeBodies.PATCH, expectedVersion: undefined }), RoutineError);
  assert.throws(() => validateUpdateRoutineInput({ ...writeBodies.PATCH, isActive: true }), RoutineError);
  assert.throws(() => validateDeleteRoutineInput({ ...writeBodies.DELETE, connectedAccountId: "foreign" }), RoutineError);
});
test("routine comparison ignores JSONB key order and weekday order without ignoring real changes", () => {
  const reordered = { ...record, schedule: { monthDay: null, days: [3, 1], timezone: "Asia/Kolkata", time: "09:30", startDate: "2030-12-01", frequency: "weekly" } };
  assert.equal(sameRoutineFields(reordered, record), true); assert.equal(sameRoutineFields({ ...reordered, name: "Another" }, record), false);
});
test("routine bodies are bounded even without a trusted Content-Length", async () => {
  const { handlers, calls } = fixture(); const response = await handlers.POST(new Request("https://workspace.test/api/agent/routines", { method: "POST", body: "x".repeat(384 * 1024 + 1) }));
  assert.equal(response.status, 413); assert.ok(!calls.some(([name]) => name === "create"));
});
