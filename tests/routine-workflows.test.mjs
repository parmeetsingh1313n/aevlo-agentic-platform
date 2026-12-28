import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createRoutineWorkflows, routineRunEvent } = loadModule("lib/inngest/routine-workflows.ts");
const { executeRoutineRun, scheduleRoutineRuns, executeWebsiteMonitorCheck, deliverWebsiteMonitorEvent } = loadModule("lib/inngest/functions.ts");
const { NonRetriableError } = createRequire(import.meta.url)("inngest");
const runId = "11111111-1111-4111-8111-111111111111";
const secondRunId = "22222222-2222-4222-8222-222222222222";
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/** Simulate Inngest durable JSON step results, excluding callbacks that fail. */
function durableSteps({ publish = async () => ({ ids: [] }) } = {}) {
  const cache = new Map(); const executions = []; const publications = [];
  const step = {
    run: async (id, callback) => {
      if (cache.has(id)) return clone(cache.get(id));
      executions.push(id); const result = await callback();
      cache.set(id, clone(result)); return clone(result);
    },
    sendEvent: async (id, events) => {
      if (cache.has(id)) return clone(cache.get(id));
      publications.push(clone(events)); const result = await publish(events);
      cache.set(id, clone(result)); return clone(result);
    },
  }; return { step, cache, executions, publications };
}

function fixture(overrides = {}) {
  const calls = []; const state = { status: "queued", dispatched: false };
  const deps = {
    reserve: async (now) => { calls.push(["reserve", now]); return []; },
    queued: async () => { calls.push(["queued"]); return [{ runId }]; },
    claim: async (id) => {
      calls.push(["claim", id]); if (state.status !== "queued") return null;
      state.status = "running"; return { runId: id, routineId: secondRunId, userEmail: "owner@example.com" };
    },
    execute: async (_claim, signal) => { calls.push(["execute", signal]); state.dispatched = true; return { status: "succeeded", response: "Fixture task completed." }; },
    finish: async (id, outcome) => {
      calls.push(["finish", id, clone(outcome)]); if (state.status !== "running") return null;
      state.status = outcome.status; return { runId: id, status: state.status };
    },
    recover: async (id) => {
      calls.push(["recover", id]); if (state.status !== "running") return null;
      state.status = state.dispatched ? "uncertain" : "failed"; return { runId: id, status: state.status };
    },
    recoverInterrupted: async (id) => {
      calls.push(["recoverInterrupted", id]); if (state.status !== "running") return null;
      state.status = state.dispatched ? "uncertain" : "failed"; return { runId: id, status: state.status };
    }, ...overrides,
  };
  return { workflows: createRoutineWorkflows(deps), calls, state, deps };
}

test("an empty due scan reserves occurrences without publishing an empty event batch", async () => {
  const f = fixture({ queued: async () => [] }); const d = durableSteps({ publish: () => assert.fail("An empty outbox must not publish.") });
  const result = await f.workflows.scan(d.step);
  assert.equal(result.queued, 0); assert.equal(f.calls[0][0], "reserve");
  assert.ok(Number.isFinite(f.calls[0][1].getTime())); assert.equal(d.publications.length, 0);
});

test("a failed publish retries the durable outbox snapshot with stable event IDs", async () => {
  let queuedReads = 0; let reservations = 0; let publishes = 0;
  const delivered = new Set();
  const f = fixture({ reserve: async () => { reservations++; return [{ runId }]; },
    queued: async () => { queuedReads++; return [{ runId }, { runId: secondRunId }]; } });
  const d = durableSteps({ publish: async (events) => {
    publishes++; for (const event of events) delivered.add(event.id);
    if (publishes === 1) throw new Error("Publish acknowledgement was lost after acceptance.");
    return { ids: events.map(({ id }) => id) };
  } });
  await assert.rejects(() => f.workflows.scan(d.step), /acknowledgement/);
  const result = await f.workflows.scan(d.step);
  assert.equal(result.queued, 2); assert.equal(reservations, 1); assert.equal(queuedReads, 1); assert.equal(publishes, 2);
  assert.equal(delivered.size, 2); assert.deepEqual(d.publications[0], d.publications[1]);
  assert.deepEqual(d.publications[0].map(({ id }) => id), [runId, secondRunId]);
  for (const event of d.publications[0]) {
    assert.deepEqual(Object.keys(event.data), ["runId"]); assert.equal(event.name, "aevlo/routine.run");
    assert.ok(!JSON.stringify(event).includes("owner@example.com"));
  }
});

test("a claimed occurrence executes once and stores its actual terminal receipt", async () => {
  const f = fixture(); const d = durableSteps();
  const result = await f.workflows.run(runId, d.step);
  assert.equal(result.status, "succeeded"); assert.equal(f.state.status, "succeeded");
  assert.deepEqual(f.calls.map(([name]) => name), ["claim", "execute", "finish"]);
  const execute = f.calls.find(([name]) => name === "execute");
  assert.equal(execute[1].aborted, false); assert.equal(typeof execute[1].addEventListener, "function");
  const replay = await f.workflows.run(runId, d.step);
  assert.equal(replay.status, "succeeded"); assert.equal(f.calls.filter(([name]) => name === "execute").length, 1);
});

test("worker dispatch budgets cover the saved browser duration, cleanup and configured delivery", async (t) => {
  const budgets = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds) => { budgets.push(milliseconds); return new AbortController().signal; });
  for (const [routine, wanted] of [[undefined, 50_000], [{ tools: [] }, 50_000], [{ browser: null, tools: ["slack"] }, 50_000],
    [{ browser: { provider: "steel", timeoutSeconds: 180, maxActions: 28 }, tools: [] }, 225_000],
    [{ browser: { provider: "steel", timeoutSeconds: 180, maxActions: 28 }, tools: ["slack"] }, 345_000],
    [{ browser: { provider: "playwright", timeoutSeconds: 600, maxActions: 60 }, tools: ["slack"] }, 765_000],
    [{ browser: { provider: "steel", timeoutSeconds: 900, maxActions: 28 }, tools: ["slack"] }, 1_065_000],
    [{ browser: { provider: "steel", timeoutSeconds: 999_999, maxActions: 28 }, tools: ["slack"] }, 1_065_000],
    [{ browser: { provider: "steel", timeoutSeconds: NaN, maxActions: 28 }, tools: [] }, 345_000]]) {
    const f = fixture({ claim: async () => ({ runId, routine }), execute: async (_claim, signal) => {
      assert.equal(signal.aborted, false); return { status: "blocked", error: "Controlled fixture" };
    } });
    await f.workflows.run(runId, durableSteps().step);
    assert.equal(budgets.at(-1), wanted);
  }
});

test("a duplicate terminal event with a new step history cannot reopen its occurrence", async () => {
  const f = fixture(); await f.workflows.run(runId, durableSteps().step);
  const duplicate = await f.workflows.run(runId, durableSteps().step);
  assert.equal(duplicate.skipped, true); assert.equal(f.state.status, "succeeded");
  assert.equal(f.calls.filter(([name]) => name === "execute").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "finish").length, 1);
});

test("a reference arriving before a queued occurrence is due does not fail or dispatch it", async () => {
  const f = fixture({ claim: async () => null, execute: () => assert.fail("An occurrence rejected as not due cannot execute."),
    recover: () => assert.fail("The terminal-failure hook must not run for an ordinary missing claim.") });
  const result = await f.workflows.run(runId, durableSteps().step);
  assert.equal(result.skipped, true); assert.equal(f.state.status, "queued");
});

test("an unfinished dispatch loses its durable step result and recovers as uncertain without replay", async () => {
  let executions = 0;
  const f = fixture({ execute: async () => { executions++; f.state.dispatched = true; throw new Error("The external action reply was lost."); } });
  const d = durableSteps();
  await assert.rejects(() => f.workflows.run(runId, d.step), /reply was lost/);
  assert.equal(f.state.status, "running"); assert.equal(d.cache.has("claim-and-execute-routine"), false);
  const retried = await f.workflows.run(runId, d.step);
  assert.equal(retried.skipped, true); assert.equal(f.state.status, "uncertain"); assert.equal(executions, 1);
  assert.equal(f.calls.filter(([name]) => name === "claim").length, 2);
  assert.equal(f.calls.filter(([name]) => name === "finish").length, 0);
});

test("a lost claim acknowledgement fails before dispatch and does not execute on its retry", async () => {
  let claims = 0;
  const f = fixture({ claim: async () => {
    claims++; if (claims === 1) { f.state.status = "running"; throw new Error("Claim commit acknowledgement lost."); }
    return null;
  }, execute: () => assert.fail("An unacknowledged claim cannot dispatch.") });
  const d = durableSteps();
  await assert.rejects(() => f.workflows.run(runId, d.step), /acknowledgement lost/);
  assert.equal((await f.workflows.run(runId, d.step)).skipped, true); assert.equal(f.state.status, "failed");
});

test("failed persistence retries only the cached outcome and never reexecutes the completed action", async () => {
  let finishes = 0;
  const f = fixture({ finish: async (id, outcome) => {
    finishes++; if (finishes === 1) throw new Error("The database is temporarily unavailable.");
    f.state.status = outcome.status; return { runId: id, status: outcome.status };
  } });
  const d = durableSteps();
  await assert.rejects(() => f.workflows.run(runId, d.step), /database/);
  assert.equal(d.cache.has("claim-and-execute-routine"), true); assert.equal(d.cache.has("record-routine-outcome"), false);
  const result = await f.workflows.run(runId, d.step);
  assert.equal(result.status, "succeeded"); assert.equal(finishes, 2);
  assert.equal(f.calls.filter(([name]) => name === "claim").length, 1); assert.equal(f.calls.filter(([name]) => name === "execute").length, 1);
});

test("the durable execution result carries its claim fence to every finish retry", async () => {
  const executionId = '33333333-3333-4333-8333-333333333333';
  const tokens = []; let finishes = 0; let executions = 0;
  const f = fixture({ claim: async () => ({ runId, executionId }), execute: async () => {
    executions++; return { status: 'succeeded', response: 'Verified result' };
  }, finish: async (id, outcome, token) => {
    tokens.push(token); assert.equal(id, runId); assert.equal(outcome.response, 'Verified result');
    if (++finishes === 1) throw new Error('Persistence interruption');
    return { runId, status: outcome.status };
  } });
  const d = durableSteps();
  await assert.rejects(() => f.workflows.run(runId, d.step), /Persistence interruption/);
  assert.equal((await f.workflows.run(runId, d.step)).status, 'succeeded');
  assert.deepEqual(tokens, [executionId, executionId]); assert.equal(executions, 1);
  assert.equal(d.cache.get('claim-and-execute-routine').executionId, executionId);
});

test("a missing terminal storage receipt cannot be reported as confirmed success", async () => {
  const f = fixture({ finish: async () => { f.state.status = "uncertain"; return null; } });
  const result = await f.workflows.run(runId, durableSteps().step);
  assert.notEqual(result.status, "succeeded"); assert.equal(f.state.status, "uncertain");
});

test("saved routine events accept only a UUID reference and reject task instructions or ownership data", () => {
  const f = fixture();
  assert.equal(f.workflows.validEvent({ runId }), true);
  for (const value of [null, undefined, {}, [], runId, { runId: "not-an-id" }, { runId: 1 },
    { runId, instructions: "Send a different message." }, { runId, userEmail: "other@example.com" }, { runId, routineId: secondRunId }]) {
    assert.equal(f.workflows.validEvent(value), false);
  }
  assert.deepEqual(clone(routineRunEvent(runId)), { id: runId, name: "aevlo/routine.run", data: { runId } });
});

test("registered executor rejects malformed events as nonretriable before any workflow step", async () => {
  const step = { run: () => assert.fail("Invalid events must never claim database work.") };
  for (const data of [{}, { runId: "invalid" }, { runId, instructions: "Unreviewed task" }]) {
    await assert.rejects(() => executeRoutineRun.fn({ event: { data }, step }), NonRetriableError);
  }
  await executeRoutineRun.opts.onFailure({ event: { data: { event: { data: { runId: "invalid" } } } }, step });
});

test("only one routine scan runs at a time", () => {
  assert.equal(scheduleRoutineRuns.opts.concurrency, 1);
});

for (const [fn, key] of [
  [executeRoutineRun, "event.data.runId"],
  [executeWebsiteMonitorCheck, "event.data.checkId"],
  [deliverWebsiteMonitorEvent, "event.data.eventId"],
]) {
  test(`${fn.opts.name} stays within the five-step plan and serializes duplicate IDs`, () => {
    const limits = fn.opts.concurrency;
    assert.equal(limits.find((rule) => rule.key === key)?.limit, 1);
    assert.equal(limits.find((rule) => !rule.key)?.limit, 5);
  });
}
