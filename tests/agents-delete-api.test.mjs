import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentHandlers } = loadModule("lib/agent-api.ts");
const { AgentNotFoundError } = loadModule("lib/agent-validation.ts");
const { AgentDeletionError } = loadModule("lib/agent-deletion-state.ts");
const agentId = randomUUID();
const request = body => new Request("http://localhost/api/agent", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function fixture(overrides = {}) {
  const calls = [];
  const handlers = createAgentHandlers({
    getSession: async () => ({ user: { email: " Owner@Example.test " } }),
    delete: async (email, id) => { calls.push({ email, agentId: id }); return { agentId: id }; },
    ...overrides,
  });
  return { handlers, calls };
}

test("agent deletion authorizes before parsing and returns a no-store 401", async t => {
  for (const session of [null, { user: {} }, { user: { email: "  " } }]) {
    const { handlers, calls } = fixture({ getSession: async () => session });
    const incoming = request({ agentId });
    const parser = t.mock.method(incoming, "json", async () => { assert.fail("Anonymous bodies must not be parsed."); });
    const response = await handlers.DELETE(incoming);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
    assert.equal(parser.mock.callCount(), 0);
    assert.equal(calls.length, 0);
  }
});

test("agent deletion accepts only the normalized UUID and session owner", async () => {
  const { handlers, calls } = fixture();
  const response = await handlers.DELETE(request({ agentId: ` ${agentId.toUpperCase()} `, userEmail: "attacker@example.test", routines: "spoofed" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { deleted: true, agentId });
  assert.deepEqual(calls, [{ email: "owner@example.test", agentId }]);
});

test("malformed or invalid deletion details never reach persistence", async () => {
  const { handlers, calls } = fixture();
  for (const body of [null, [], "secret", {}, { agentId: "invalid" }, { agentId: 2 }]) {
    const response = await handlers.DELETE(request(body));
    assert.equal(response.status, 400);
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
  }
  const malformed = await handlers.DELETE(new Request("http://localhost/api/agent", { method: "DELETE", body: "{" }));
  assert.equal(malformed.status, 400);
  assert.equal(calls.length, 0);
});

test("missing and foreign agents return the same 404 without private details", async () => {
  const { handlers } = fixture({ delete: async () => { throw new AgentNotFoundError(); } });
  const response = await handlers.DELETE(request({ agentId }));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "This agent is unavailable." });
});

test("unexpected deletion failures are controlled and do not expose the exception", async t => {
  t.mock.method(console, "error", () => {});
  const { handlers } = fixture({ delete: async () => { throw new Error("private database details"); } });
  const response = await handlers.DELETE(request({ agentId }));
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.ok(!JSON.stringify(await response.json()).includes("private"));
});

test("active work returns an actionable no-store conflict without deleting the agent", async () => {
  const message = "This agent is still working. Stop its current task and try deleting it again.";
  const { handlers } = fixture({ delete: async () => { throw new AgentDeletionError(message); } });
  const response = await handlers.DELETE(request({ agentId }));
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { error: message });
});
