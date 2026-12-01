import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createRoutineRunsHandlers } = loadModule("lib/routine-runs-api.ts");
const { RoutineError } = loadModule("lib/agent-routines-validation.ts");
const agentId = "22222222-2222-4222-8222-222222222222", routineId = "11111111-1111-4111-8111-111111111111", runId = "33333333-3333-4333-8333-333333333333";
const input = { agentId, routineId, runId, expectedVersion: "123" };
const request = (body = input) => new Request("http://localhost/api/agent/routines/run", { method: "POST", body: JSON.stringify(body) });
function fixture(overrides = {}) {
  const calls = [];
  const handlers = createRoutineRunsHandlers({
    getSession: async () => ({ user: { email: " Owner@Example.invalid " } }),
    getAgent: async (owner, id) => { calls.push(["get", owner, id]); return { agentId: id }; },
    enqueue: async (body, owner) => { calls.push(["enqueue", body, owner]); return { runId: body.runId, status: "queued" }; },
    publish: async (id) => { calls.push(["publish", id]); },
    list: async (owner, id) => { calls.push(["list", owner, id]); return []; }, ...overrides,
  });
  return { handlers, calls };
}

test("manual execution is authenticated and owner scoped", async () => {
  const denied = fixture({ getSession: async () => null });
  assert.equal((await denied.handlers.POST(request())).status, 401);
  assert.equal(denied.calls.length, 0);
  const foreign = fixture({ getAgent: async () => null });
  assert.equal((await foreign.handlers.POST(request())).status, 404);
  assert.equal(foreign.calls.length, 0);
  const f = fixture(); const response = await f.handlers.POST(request());
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[1])), ["enqueue", input, "owner@example.invalid"]);
  assert.deepEqual(f.calls[2], ["publish", runId]);
});

test("event publication failure retains an accepted durable queued receipt", async () => {
  const f = fixture({ publish: async () => { throw new Error("broker unavailable"); } });
  const response = await f.handlers.POST(request());
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { run: { runId, status: "queued" } });
});

test("terminal replays return their receipt and never republish", async () => {
  for (const status of ["succeeded", "failed", "uncertain", "cancelled", "blocked"]) {
    const f = fixture({ enqueue: async () => ({ runId, status }) });
    assert.equal((await f.handlers.POST(request())).status, 200);
    assert.equal(f.calls.some(([name]) => name === "publish"), false);
  }
});

test("manual payload rejects task text, owner overrides, missing version, and malformed IDs", async () => {
  for (const body of [{ ...input, instructions: "override" }, { ...input, email: "other" }, { ...input, runId: "not-uuid" }, { ...input, expectedVersion: undefined }]) {
    const f = fixture(); assert.equal((await f.handlers.POST(request(body))).status, 400); assert.equal(f.calls.length, 0);
  }
});

test("conflicts remain conflicts and private infrastructure errors stay generic", async () => {
  const f = fixture({ enqueue: async () => { throw new RoutineError("Reload this changed routine.", 409, "ROUTINE_CONFLICT"); } });
  assert.equal((await f.handlers.POST(request())).status, 409);
  const failed = fixture({ enqueue: async () => { throw new Error("secret database endpoint"); } });
  const response = await failed.handlers.POST(request()); assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /secret database/);
});

test("receipt reads verify owner and agent before listing", async () => {
  const f = fixture();
  const response = await f.handlers.GET(new Request(`http://localhost/api/agent/routines/runs?agentId=${agentId}`));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { runs: [] });
  assert.deepEqual(f.calls[1], ["list", "owner@example.invalid", agentId]);
});
