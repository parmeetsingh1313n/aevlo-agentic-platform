import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const agentId = "6d1e14a9-a5f4-46ea-bb9b-027f15721bc2";
const otherId = "3d5f01a9-a5f4-46ea-bb9b-027f15721bc2";
const stored = { agentId, userEmail: "owner@example.test", name: "GLA Attendance", description: "Read my university attendance." };
const starters = [
  { title: "Check attendance", prompt: "Check my attendance by course." },
  { title: "Create a routine", prompt: "Help me schedule attendance checks." },
  { title: "Understand my report", prompt: "Explain my attendance report." },
];
function request(body, signal) {
  return new Request("https://app.example.test/api/agent/starters", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
}
function fixture(options = {}) {
  const { createAgentStartersHandler } = loadModule("lib/agent-starters-api.ts");
  const snapshot = structuredClone(stored);
  return { snapshot, post: createAgentStartersHandler({
    getSession: async () => ({ user: { email: " Owner@Example.test " } }),
    get: async (email, id) => email === snapshot.userEmail && id === snapshot.agentId ? snapshot : null,
    generate: async () => ({ starters, source: "model" }),
    ...options,
  }) };
}

test("starter endpoint uses owner-scoped saved details and performs no agent mutation", async () => {
  let generatedDetails;
  const f = fixture({ generate: async (details, signal) => {
    generatedDetails = details;
    assert.equal(signal.aborted, false);
    return { starters, source: "model" };
  } });
  const response = await f.post(request({ agentId: ` ${agentId.toUpperCase()} `, name: "Attacker name", description: "Attacker instructions", userEmail: "other@example.test" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { starters, source: "model" });
  assert.deepEqual(JSON.parse(JSON.stringify(generatedDetails)), { name: stored.name, description: stored.description });
  assert.deepEqual(f.snapshot, stored);
});

test("anonymous, malformed and unavailable-agent requests do not generate suggestions", async () => {
  const noModel = async () => { throw new Error("Must not call the provider."); };
  for (const session of [null, { user: {} }, { user: { email: " " } }]) {
    const response = await fixture({ getSession: async () => session, generate: noModel }).post(request({ agentId }));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  for (const body of [null, [], {}, { agentId: "invalid" }, { agentId: 1 }]) {
    assert.equal((await fixture({ generate: noModel }).post(request(body))).status, 400);
  }
  const invalidJSON = new Request("https://app.example.test/api/agent/starters", { method: "POST", body: "{" });
  assert.equal((await fixture({ generate: noModel }).post(invalidJSON)).status, 400);
  assert.equal((await fixture({ generate: noModel }).post(request({ agentId: otherId }))).status, 404);
  assert.equal((await fixture({ getSession: async () => ({ user: { email: "other@example.test" } }), generate: noModel }).post(request({ agentId }))).status, 404);
});

test("generic saved agents and provider failures still return safe default suggestions", async () => {
  const { DEFAULT_AGENT_STARTERS } = loadModule("lib/agent-starters.ts");
  const expected = { starters: JSON.parse(JSON.stringify(DEFAULT_AGENT_STARTERS)), source: "fallback" };
  const generic = fixture({ get: async () => ({ ...stored, name: "Agent", description: null }),
    generate: async () => { throw new Error("Generic agents must skip generation."); } });
  assert.deepEqual(await (await generic.post(request({ agentId }))).json(), expected);
  const failed = fixture({ generate: async () => { throw new Error("private-provider-content"); } });
  const response = await failed.post(request({ agentId }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), expected);
  const unavailable = fixture({ generate: async () => expected });
  assert.deepEqual(await (await unavailable.post(request({ agentId }))).json(), expected,
    "Provider fallback must preserve the established default composer prompts.");
});

test("request cancellation returns a stopped response and cannot turn into successful starters", async () => {
  const controller = new AbortController();
  const f = fixture({ generate: async () => { controller.abort(); return { starters, source: "model" }; } });
  const response = await f.post(request({ agentId }, controller.signal));
  assert.equal(response.status, 499);
  assert.deepEqual(Object.keys(await response.json()), ["error"]);
});

test("database failures return a private-safe error without claiming generation succeeded", async () => {
  const response = await fixture({ get: async () => { throw new Error("private-database-content"); } }).post(request({ agentId }));
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(JSON.stringify(await response.json()), /private-database-content/);
});
