import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { executeScheduledRoutine } = loadModule("lib/routine-execution.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const catalog = [{ slug: "slack", name: "Slack", description: "Messages", category: "Communication", isActive: true }];
const routine = { routineId: "11111111-1111-4111-8111-111111111111", agentId: "22222222-2222-4222-8222-222222222222",
  name: "Morning note", goal: "Send the saved note", instructions: "Send Good morning to the supplied Slack channel general.",
  schedule: { frequency: "daily", time: "09:00", timezone: "Asia/Kolkata", startDate: "2026-11-29", days: [], monthDay: null },
  tools: ["slack"], isActive: true, nextRunAt: "2026-11-30T03:30:00.000Z", createdAt: "2026-11-29T00:00:00.000Z", version: "1" };
const claim = () => ({ runId: "33333333-3333-4333-8333-333333333333", routineId: routine.routineId, agentId: routine.agentId,
  userEmail: "owner@example.com", scheduledFor: new Date("2026-11-29T03:30:00.000Z"), routine: structuredClone(routine), trigger: "scheduled" });
const signal = () => new AbortController().signal;

function fixture(overrides = {}) {
  const calls = []; let policy;
  const deps = {
    getAgent: async (...args) => { calls.push(["agent", ...args]); return { name: "Saved agent", description: "Preserve the assignment." }; },
    getCatalog: async () => { calls.push(["catalog"]); return catalog; },
    getTools: async (email, agentId, incoming, incomingPolicy) => {
      calls.push(["tools", email, agentId, incoming]); policy = incomingPolicy;
      return { tools: [{ type: "function", name: "SLACK_SEND_MESSAGE" }], readiness: [{ slug: "slack", enabled: true, connection: "ready" }] };
    },
    authorize: async (_claim, phase) => { calls.push(["authorize", phase]); return true; },
    execute: async (agent, messages, incoming, tools, planning, context) => {
      calls.push(["execute", agent, messages, incoming, tools, planning, context]);
      await context.beforeExternalAction();
      return { response: "The message was delivered.", executionStatus: "succeeded" };
    }, ...overrides,
  };
  return { deps, calls, policy: () => policy };
}

test("scheduled execution reloads owned agent, catalog and live readiness, then authorizes the saved task", async () => {
  const f = fixture(); const occurrence = claim(); const incoming = signal();
  const result = await executeScheduledRoutine(occurrence, incoming, f.deps);
  assert.equal(result.status, "succeeded"); assert.equal(result.response, "The message was delivered.");
  assert.deepEqual(f.calls.map(([name]) => name), ["agent", "catalog", "tools", "authorize", "execute", "authorize"]);
  assert.deepEqual(f.calls[0].slice(1), ["owner@example.com", occurrence.agentId]);
  const sent = f.calls.find(([name]) => name === "execute");
  assert.deepEqual(JSON.parse(JSON.stringify(sent[2])), [{ role: "user", content: routine.instructions }]);
  assert.equal(sent[5], undefined); assert.equal(sent[6].scheduledFor, "2026-11-29T03:30:00.000Z");
  assert.deepEqual(Array.from(f.policy().allowedToolkits), ["slack"]);
  await f.policy().beforeDispatch(true); await f.policy().beforeDispatch(false);
  assert.deepEqual(f.calls.slice(-2).map((call) => call[1]), ["model", "external"]);
});

test("scheduled execution exposes required integrations without loading the retired desktop provider", async () => {
  const f = fixture({ getDesktopTools: () => assert.fail("The legacy desktop must not be loaded for a routine.") });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, "succeeded");
  const dispatched = f.calls.find(([name]) => name === "execute")[4];
  assert.deepEqual(dispatched.map(tool => tool.name), ["SLACK_SEND_MESSAGE"]);
});

test("default execution forwards the scheduled context through the current SDK binding", async (t) => {
  const sdk = loadModule("lib/agent-sdk.ts"); const f = fixture(); delete f.deps.execute;
  let received;
  t.mock.method(globalThis, "fetch", () => assert.fail("The SDK boundary test must not call a provider."));
  t.mock.method(sdk, "executeAgentChat", async (...args) => {
    received = args; return { response: "Current SDK completion.", executionStatus: "succeeded" };
  });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, "succeeded"); assert.equal(result.response, "Current SDK completion.");
  assert.equal(received.length, 6); assert.equal(received[4], undefined);
  assert.equal(received[5].routineName, routine.name); assert.equal(received[5].timezone, "Asia/Kolkata");
  assert.deepEqual(Array.from(received[5].requiredToolkits), ["slack"]);
  assert.equal(typeof received[5].beforeExternalAction, "function");
});

test("missing, disabled, duplicate or unknown live connection states block before model execution", async () => {
  for (const readiness of [[], [{ slug: "slack", enabled: false, connection: "ready" }],
    [{ slug: "slack", enabled: true, connection: "unavailable" }], [{ slug: "slack", enabled: true, connection: "not_connected" }],
    [{ slug: "slack", enabled: true, connection: "ready" }, { slug: "slack", enabled: true, connection: "ready" }]]) {
    const f = fixture({ getTools: async () => ({ tools: [{ name: "SLACK_SEND_MESSAGE" }], readiness }), execute: () => assert.fail("Blocked tools cannot execute.") });
    const result = await executeScheduledRoutine(claim(), signal(), f.deps);
    assert.equal(result.status, "blocked"); assert.equal(result.code, "ROUTINE_TOOLS_NOT_READY");
  }
});

test("an unavailable required catalog entry, duplicate saved toolkit, or empty executable access blocks", async () => {
  for (const override of [{ getCatalog: async () => [] }, { getCatalog: async () => [{ ...catalog[0], isActive: false }] },
    { getTools: async () => ({ tools: [], readiness: [{ slug: "slack", enabled: true, connection: "ready" }] }) }]) {
    const f = fixture({ ...override, execute: () => assert.fail("Unusable requirements cannot execute.") });
    assert.equal((await executeScheduledRoutine(claim(), signal(), f.deps)).status, "blocked");
  }
  const occurrence = claim(); occurrence.routine.tools.push("slack");
  const f = fixture({ getCatalog: () => assert.fail("Invalid saved requirements must stop before catalog loading.") });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).code, "ROUTINE_TOOLS_INVALID");
});

test("text-only routines do not open unnecessary integration sessions", async () => {
  const occurrence = claim(); occurrence.routine.tools = [];
  const f = fixture({ getCatalog: () => assert.fail("Text-only task must not query tools."), getTools: () => assert.fail("Text-only task must not open a tool session."),
    execute: async (_agent, _messages, _incoming, tools, _planning, context) => {
      assert.equal(tools.length, 0); assert.equal(context.requiredToolkits.length, 0);
      return { response: "The requested summary.", executionStatus: "succeeded" };
    } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).response, "The requested summary.");
});

test("stopped signals, removed agents and stale task authorization never reach dispatch", async () => {
  const stopped = new AbortController(); stopped.abort();
  const f = fixture({ getAgent: () => assert.fail("Stopped occurrence must not load agent.") });
  assert.equal((await executeScheduledRoutine(claim(), stopped.signal, f.deps)).code, "ROUTINE_STOPPED");
  assert.equal((await executeScheduledRoutine(claim(), signal(), fixture({ getAgent: async () => null }).deps)).code, "ROUTINE_AGENT_UNAVAILABLE");
  const stale = fixture({ authorize: async () => false, execute: () => assert.fail("A changed saved task cannot execute.") });
  assert.equal((await executeScheduledRoutine(claim(), signal(), stale.deps)).status, "blocked");
});

test("a task changed after model authorization blocks its external action", async () => {
  let authorizations = 0; let delivered = 0;
  const f = fixture({ authorize: async () => ++authorizations === 1, execute: async (_a, _m, _s, _t, _p, context) => {
    await context.beforeExternalAction(); delivered++;
    return { response: "Sent", executionStatus: "succeeded" };
  } });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, "blocked"); assert.equal(delivered, 0);
});

test("lost external replies are uncertain and this executor never retries their actions", async () => {
  let attempts = 0;
  const f = fixture({ execute: async (_a, _m, _s, _t, _p, context) => {
    await context.beforeExternalAction(); attempts++; throw new AgentChatError("Provider result was lost.", 502, false);
  } });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, "uncertain"); assert.equal(result.code, "ROUTINE_ACTION_UNCERTAIN"); assert.equal(attempts, 1);
  assert.match(result.error, /Check the connected service/);
});

test("failed and uncertain multi-tool receipts preserve useful partial output beyond the short error field", async () => {
  const partial = `Calendar review completed. ${"Evidence-based detail. ".repeat(80)}\nSlack delivery is not confirmed.`;
  for (const status of ["failed", "blocked", "uncertain"]) {
    const result = await executeScheduledRoutine(claim(), signal(), fixture({ execute: async () => ({
      response: partial, executionStatus: status, executionCode: "ROUTINE_ACTION_UNCERTAIN",
    }) }).deps);
    assert.equal(result.status, status); assert.equal(result.response, partial);
    assert.equal(result.error.length, 1000); assert.match(result.response, /Slack delivery is not confirmed/);
  }
});

test("pre-dispatch failure, interactive intake and unknown terminal results cannot claim success", async () => {
  const failing = fixture({ execute: async () => { throw new Error("private upstream credentials and details"); } });
  const failed = await executeScheduledRoutine(claim(), signal(), failing.deps);
  assert.equal(failed.status, "failed"); assert.ok(!failed.error.includes("private upstream"));
  for (const reply of [{ response: "Need more", interaction: {} }, { response: "No terminal outcome" }, { response: "Invalid", executionStatus: "unknown" }]) {
    const result = await executeScheduledRoutine(claim(), signal(), fixture({ execute: async () => reply }).deps);
    assert.notEqual(result.status, "succeeded");
  }
});
