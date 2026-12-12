import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { loadModule } from "./helpers/load-ts-module.mjs";

const schema = loadModule("db/schema.ts");
const runs = loadModule("db/routine-runs.ts");
const checkpoints = loadModule("db/routine-browser-checkpoints.ts");
const contract = loadModule("lib/routine-browser-checkpoint.ts");
const now = new Date("2030-01-07T09:00:00Z");
const receipt = { provider: "steel", resultType: "completed", response: "Verified fixture confirmation", actions: 1,
  evidence: [{ url: "https://example.com/confirmation", detail: "Fixture confirmation is visible" }] };

function fixture(options = {}) {
  const id = randomUUID(), executionId = randomUUID(), taskLeaseId = randomUUID();
  const definition = { name: "Fixture", goal: "Review fixture", instructions: "Verify fixture", tools: [],
    browser: { provider: "steel", maxActions: 28, timeoutSeconds: 300 },
    schedule: { frequency: "daily", startDate: "2030-01-01", time: "09:00", timezone: "UTC", days: [], monthDay: null } };
  const claim = { runId: id, routineId: id, agentId: id, userEmail: "owner@example.invalid", executionId, trigger: "manual", scheduledFor: now,
    routine: { ...definition, routineId: id, agentId: id, version: "42", isActive: false, nextRunAt: null, createdAt: now } };
  const run = { runId: id, routineId: id, agentId: id, userEmail: claim.userEmail, executionId, executionLeaseExpiresAt: new Date(now.getTime() + 1_200_000),
    trigger: "manual", schedule: definition.schedule, scheduledFor: now, status: "running", definition, createdAt: now, startedAt: now,
    actionStartedAt: null, cancelRequested: false, finishedAt: null, browserCheckpoint: null, details: null, ...options.run };
  const queries = [], writes = [];
  const history = { agentId: id, userEmail: claim.userEmail, revision: randomUUID(), messages: [], error: "", retryable: true, updatedAt: now };
  let failWrite = options.failWrite;
  const database = drizzle(async (query, parameters) => {
    queries.push(query);
    if (query.startsWith("select") && query.includes('from "routineRuns"')) {
      return { rows: [Object.values(getTableColumns(schema.routineRuns)).map(column => {
        const value = run[column.name] ?? null; return value instanceof Date ? value.toISOString() : value;
      })] };
    }
    if (query.startsWith("select") && query.includes('from "routines"')) {
      const current = { ...definition, ...options.definition };
      return { rows: [[id, id, claim.userEmail, current.name, current.goal, current.instructions, current.schedule, current.tools,
        false, null, now.toISOString(), "42", current.browser, options.agentTools ?? []]] };
    }
    if (query.startsWith("select") && query.includes('from "agentBrowsers"')) {
      return { rows: [[options.taskLeaseId ?? taskLeaseId, (options.taskExpiresAt ?? new Date(now.getTime() + 90_000)).toISOString()]] };
    }
    if (query.startsWith("select") && query.includes('from "agentConfig"')) return { rows: [[id]] };
    if (query.startsWith("select") && query.includes('from "agentChatHistory"')) return { rows: [Object.values(getTableColumns(schema.agentChatHistory)).map(column => {
      const value = history[column.name] ?? null; return value instanceof Date ? value.toISOString() : value;
    })] };
    if (query.startsWith('update "agentChatHistory"')) {
      for (const match of (query.match(/ set (.*?) where /)?.[1] ?? "").matchAll(/"([^"]+)" = \$(\d+)/g)) {
        let value = parameters[Number(match[2]) - 1]; if (match[1] === "messages" && typeof value === "string") value = JSON.parse(value); history[match[1]] = value;
      }
      return { rows: [Object.values(getTableColumns(schema.agentChatHistory)).map(column => history[column.name] ?? null)] };
    }
    if (query.startsWith('update "routineRuns"')) {
      if (failWrite) { failWrite = false; throw new Error("Checkpoint commit acknowledgment lost"); }
      const set = query.match(/ set (.*?) where /)?.[1] ?? "";
      for (const match of set.matchAll(/"([^"]+)" = \$(\d+)/g)) {
        let value = parameters[Number(match[2]) - 1];
        if (["browserCheckpoint", "details", "definition"].includes(match[1]) && typeof value === "string") value = JSON.parse(value);
        run[match[1]] = value;
      }
      writes.push(query);
      return { rows: query.includes("returning") ? [[run.runId, run.status]] : [] };
    }
    return { rows: [] };
  });
  database.transaction = async operation => operation(database);
  return { claim, run, taskLeaseId, database, queries, writes,
    callbacks: checkpoints.createRoutineBrowserCheckpointCallbacks(claim, database, () => now) };
}

test("dispatch records commit before callers receive action authority and contain no replay arguments", async () => {
  const f = fixture();
  const actionId = await f.callbacks.beforeDispatch("click", f.taskLeaseId);
  assert.equal(f.writes.length, 1);
  const action = f.run.browserCheckpoint.actions[0];
  assert.equal(action.actionId, actionId); assert.equal(action.state, "dispatching"); assert.equal(action.kind, "click");
  assert.ok(f.run.actionStartedAt); assert.deepEqual(Object.keys(action).sort(), ["actionId", "kind", "startedAt", "state", "taskLeaseId"]);
  assert.ok(f.queries.findIndex(query => query.includes('for update of "routines"')) < f.queries.findIndex(query => query.startsWith('update "routineRuns"')));
});

test("a lost checkpoint commit acknowledgment prevents provider dispatch", async () => {
  const f = fixture({ failWrite: true }); let dispatched = false;
  await assert.rejects(async () => { await f.callbacks.beforeDispatch("click", f.taskLeaseId); dispatched = true; }, error => /acknowledgment lost/.test(error.cause?.message ?? error.message));
  assert.equal(dispatched, false);
});

test("wrong tokens, expired ownership and changed saved authority cannot reserve browser actions", async () => {
  for (const options of [{ run: { executionId: randomUUID() } }, { run: { executionLeaseExpiresAt: now } },
    { run: { cancelRequested: true } }, { definition: { instructions: "Changed fixture" } }, { taskLeaseId: randomUUID() }, { taskExpiresAt: now }]) {
    const f = fixture(options);
    await assert.rejects(() => f.callbacks.beforeDispatch("click", f.taskLeaseId)); assert.equal(f.writes.length, 0);
  }
});

test("an acknowledgment records returned operation without claiming business confirmation or repeating it", async () => {
  const f = fixture(), actionId = await f.callbacks.beforeDispatch("click", f.taskLeaseId);
  await f.callbacks.afterDispatch(actionId, f.taskLeaseId);
  assert.equal(f.run.browserCheckpoint.actions[0].state, "acknowledged"); assert.equal(f.run.browserCheckpoint.receipt, undefined);
  const next = await f.callbacks.beforeDispatch("type_text", f.taskLeaseId);
  assert.notEqual(next, actionId); assert.equal(f.run.browserCheckpoint.actions.length, 2);
  await assert.rejects(() => f.callbacks.afterDispatch(actionId, randomUUID()));
});

test("verified receipts survive cancellation and require live task ownership through cleanup", async () => {
  const f = fixture(), actionId = await f.callbacks.beforeDispatch("click", f.taskLeaseId);
  await f.callbacks.afterDispatch(actionId, f.taskLeaseId); f.run.cancelRequested = true;
  await f.callbacks.saveReceipt(receipt, "pending", f.taskLeaseId);
  assert.equal(f.run.browserCheckpoint.cleanupState, "pending"); assert.equal(f.run.browserCheckpoint.receipt.response, receipt.response);
  await f.callbacks.saveReceipt(receipt, "confirmed", f.taskLeaseId); assert.equal(f.run.browserCheckpoint.cleanupState, "confirmed");
});

test("checkpoint contract rejects forged completion, private URLs, replay data and oversized journals", () => {
  const base = { version: 1, provider: "steel", actions: [], cleanupState: "pending" };
  assert.ok(contract.parseRoutineBrowserCheckpoint({ ...base, receipt, receiptSavedAt: now.toISOString() }));
  for (const value of [{ ...base, arguments: { text: "secret" } }, { ...base, receipt: { ...receipt, evidence: [] }, receiptSavedAt: now.toISOString() },
    { ...base, receipt: { ...receipt, evidence: [{ url: "http://127.0.0.1/private", detail: "private" }] }, receiptSavedAt: now.toISOString() },
    { ...base, actions: Array.from({ length: 65 }, () => ({ actionId: randomUUID(), taskLeaseId: randomUUID(), kind: "click", state: "dispatching", startedAt: now.toISOString() })) }]) {
    assert.equal(contract.parseRoutineBrowserCheckpoint(value), null);
  }
});

test("a completed receipt cannot override an unacknowledged stored browser action", () => {
  const action = { actionId: randomUUID(), taskLeaseId: randomUUID(), kind: "click", state: "dispatching", startedAt: now.toISOString() };
  const checkpoint = { version: 1, provider: "steel", actions: [action], receipt, receiptSavedAt: now.toISOString(), cleanupState: "confirmed" };
  assert.equal(contract.parseRoutineBrowserCheckpoint(checkpoint), null);
  assert.ok(contract.parseRoutineBrowserCheckpoint({ ...checkpoint, receipt: { ...receipt, resultType: "uncertain" } }));
});

test("missing execution token cannot authorize or finish a running occurrence", async () => {
  const f = fixture();
  assert.equal(await runs.authorizeRoutineRunDispatch(f.claim.runId, now, "external", undefined, f.database), false);
  assert.equal(await runs.finishRoutineRun(f.claim.runId, { status: "succeeded", response: "Fixture" }, now, undefined, f.database), null);
  assert.equal(f.writes.length, 0);
});

test("live execution leases remain busy during duplicate event failure recovery", async () => {
  const f = fixture();
  assert.equal(await runs.recoverInterruptedRoutineRun(f.claim.runId, "Duplicate step", now, f.database), null);
  assert.equal(await runs.recoverRoutineRunFailure(f.claim.runId, "Failure hook", now, f.database), null);
  assert.equal(f.writes.length, 0);
});

test("expired browser-only receipts settle once without reopening a browser or replaying actions", async () => {
  const f = fixture({ taskExpiresAt: now, run: { executionLeaseExpiresAt: now, browserCheckpoint: { version: 1, provider: "steel", actions: [],
    receipt, receiptSavedAt: now.toISOString(), cleanupState: "confirmed" } } });
  const result = await runs.recoverInterruptedRoutineRun(f.claim.runId, "Worker stopped", now, f.database);
  assert.equal(result.status, "succeeded"); assert.match(f.run.response, /Verified fixture/);
  assert.equal(f.run.details.recovery.status, "receipt-restored");
  assert.equal(await runs.recoverInterruptedRoutineRun(f.claim.runId, "Duplicate", now, f.database), null);
  assert.ok(f.queries.every(query => !query.startsWith('update "agentBrowsers"')));
});

test("expired receipts retain evidence while distinguishing unstarted delivery from uncertain delivery and cleanup", async () => {
  for (const [cleanupState, deliveryStartedAt, tools, wanted] of [["confirmed", undefined, ["slack"], "blocked"],
    ["confirmed", now.toISOString(), ["slack"], "uncertain"], ["pending", undefined, [], "uncertain"], ["uncertain", undefined, [], "uncertain"]]) {
    const f = fixture({ taskExpiresAt: now }); f.run.definition.tools = tools; f.run.executionLeaseExpiresAt = now;
    f.run.browserCheckpoint = { version: 1, provider: "steel", actions: [], receipt, receiptSavedAt: now.toISOString(), cleanupState,
      ...(deliveryStartedAt ? { deliveryStartedAt } : {}) };
    const result = await runs.recoverRoutineRunFailure(f.claim.runId, "Interrupted", now, f.database);
    assert.equal(result.status, wanted); assert.match(f.run.response, /confirmation/);
  }
});

test("a retained session cannot turn a completed browser receipt into recovered success", async () => {
  const f = fixture({ taskExpiresAt: now, run: { executionLeaseExpiresAt: now, browserCheckpoint: { version: 1, provider: "steel", actions: [],
    receipt, receiptSavedAt: now.toISOString(), cleanupState: "retained" } } });
  const result = await runs.recoverRoutineRunFailure(f.claim.runId, "Worker stopped", now, f.database);
  assert.equal(result.status, "uncertain");
  assert.match(f.run.response, /Verified fixture/);
  const handoff = fixture({ taskExpiresAt: now, run: { executionLeaseExpiresAt: now, browserCheckpoint: { version: 1, provider: "steel", actions: [],
    receipt: { ...receipt, resultType: "blocked", needsLogin: true }, receiptSavedAt: now.toISOString(), cleanupState: "retained" } } });
  assert.equal((await runs.recoverRoutineRunFailure(handoff.claim.runId, "Worker stopped", now, handoff.database)).status, "blocked");
});

test("pending mutations prevent another reservation and recover uncertain after execution expiry", async () => {
  const f = fixture(); await f.callbacks.beforeDispatch("click", f.taskLeaseId);
  await assert.rejects(() => f.callbacks.beforeDispatch("click", f.taskLeaseId), /unconfirmed/i);
  f.run.executionLeaseExpiresAt = now;
  const result = await runs.recoverInterruptedRoutineRun(f.claim.runId, "Worker lost", new Date(now.getTime() + 90_000), f.database);
  assert.equal(result.status, "uncertain"); assert.equal(f.run.details.recovery.status, "interrupted");
});

test("expired execution stays busy while a live browser task still owns the provider", async () => {
  const f = fixture({ run: { executionLeaseExpiresAt: now } });
  assert.equal(await runs.recoverRoutineRunFailure(f.claim.runId, "Worker expired", now, f.database), null);
  assert.equal(f.writes.length, 0);
});

test("late cancelled success retains evidence but records cancellation rather than the old success code", async () => {
  const f = fixture({ run: { cancelRequested: true } });
  const result = await runs.finishRoutineRun(f.claim.runId, { status: "succeeded", response: "Confirmed earlier work", code: "ROUTINE_OK" }, now, f.claim.executionId, f.database);
  assert.equal(result.status, "blocked"); assert.equal(f.run.code, "ROUTINE_CANCELLED"); assert.equal(f.run.response, "Confirmed earlier work");
});
