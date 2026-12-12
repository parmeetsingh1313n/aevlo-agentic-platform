import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const schema = loadModule("db/schema.ts");
const { finishRoutineRun } = loadModule("db/routine-runs.ts");
const { appendRoutineChatResult } = loadModule("db/agent-chat-history.ts");
const { parseChatHistorySnapshot } = loadModule("lib/agent-chat-history.ts");
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const now = new Date("2030-01-10T12:00:00Z");
const challenge = () => ({ id: randomUUID(), origin: "https://student.glauniversity.in", siteLabel: "GLA", provider: "steel", captcha: { kind: "image" } });

// The injected adapter exercises production settlement and nested transactions
// without network access. Existing PostgreSQL fixtures verify SQL locking.
function fixture(provider = "steel", failHistory = false) {
  const agentId = randomUUID(), runId = randomUUID(), routineId = randomUUID(), executionId = randomUUID(), email = "owner@example.test";
  let state = {
    run: { runId, routineId, agentId, userEmail: email, executionId, executionLeaseExpiresAt: new Date(now.getTime() + 1_200_000), status: "running", trigger: "scheduled", schedule: {}, definition: {
      name: "Attendance", browser: { provider }, tools: [],
    } },
    routine: { routineId, agentId, userEmail: email, isActive: true, nextRunAt: null },
    history: { agentId, userEmail: email, revision: randomUUID(), messages: [], pendingRequestId: null, error: "", retryable: true },
  };
  const query = operation => {
    const chain = { from(table) { chain.table = table; return chain; }, innerJoin() { return chain; }, where() { return chain; },
      limit() { return chain; }, for() { return chain; }, returning() { return chain; },
      then(resolve, reject) { return Promise.resolve().then(operation).then(resolve, reject); } };
    return chain;
  };
  const database = {
    select() {
      const chain = query(() => chain.table === schema.routineRuns ? [state.run] : chain.table === schema.routines ? [state.routine] :
        chain.table === schema.agentConfig ? [{ agentId }] : chain.table === schema.agentChatHistory ? [state.history] : []);
      return chain;
    },
    insert(table) { return { values() { return { onConflictDoNothing: async () => { assert.equal(table, schema.agentChatHistory); } }; } }; },
    update(table) {
      return { set(values) {
        return query(() => {
          if (table === schema.agentChatHistory && failHistory) throw new Error("History fixture failed");
          const key = table === schema.routineRuns ? "run" : table === schema.routines ? "routine" : "history";
          state[key] = { ...state[key], ...values }; return [state[key]];
        });
      } };
    },
    async transaction(operation) {
      const before = structuredClone(state);
      try { return await operation(database); }
      catch (error) { state = before; throw error; }
    },
  };
  return { database, agentId, runId, executionId, email, state: () => state };
}

test("blocked matching routine login challenges settle atomically into a display-only credential card", async () => {
  const f = fixture(), browserLogin = challenge();
  const result = await finishRoutineRun(f.runId, { status: "blocked", code: "ROUTINE_BROWSER_LOGIN_REQUIRED", error: "Sign in to continue.", browserLogin }, now, f.executionId, f.database);
  assert.equal(result.status, "blocked");
  const message = f.state().history.messages.at(-1);
  assert.deepEqual(plain(message.browserLogin), browserLogin);
  assert.equal(message.source.runId, f.runId);
  assert.equal(f.state().routine.isActive, false);
  for (const key of ["executionTask", "executionContext", "executionPreference", "executionChoice"]) assert.equal(message[key], undefined);
  assert.ok(parseChatHistorySnapshot({ revision: f.state().history.revision, messages: [message], pending: false, error: "", retryable: true }));
  assert.equal(await finishRoutineRun(f.runId, { status: "blocked", code: "ROUTINE_BROWSER_LOGIN_REQUIRED", browserLogin: challenge() }, now, f.executionId, f.database), null);
  assert.equal(f.state().history.messages.length, 1);
  assert.deepEqual(plain(f.state().history.messages[0].browserLogin), browserLogin);
});

test("routine settlement drops login cards with a different outcome, code, provider or invalid payload", async () => {
  const valid = { status: "blocked", code: "ROUTINE_BROWSER_LOGIN_REQUIRED", browserLogin: challenge() };
  for (const changes of [{ status: "failed" }, { status: "succeeded" }, { code: "ROUTINE_OTHER" }, { code: "ROUTINE_BROWSER_LOGIN_REQUIRED " },
    { browserLogin: { ...valid.browserLogin, provider: "playwright" } }, { browserLogin: { ...valid.browserLogin, password: "must never persist" } },
    { browserLogin: { ...valid.browserLogin, provider: "firecrawl" } }, { browserLogin: { ...valid.browserLogin, id: "bad" } }]) {
    const f = fixture();
    await finishRoutineRun(f.runId, { ...valid, response: "Result", ...changes }, now, f.executionId, f.database);
    assert.equal(f.state().history.messages.length, 1);
    assert.equal(f.state().history.messages[0].browserLogin, undefined);
  }
  const f = fixture("playwright"), browserLogin = { ...challenge(), provider: "playwright" };
  await finishRoutineRun(f.runId, { ...valid, browserLogin }, now, f.executionId, f.database);
  assert.deepEqual(plain(f.state().history.messages[0].browserLogin), browserLogin);
});

test("routine append options validate login cards and deduplicate by exact run ID", async () => {
  const f = fixture(), browserLogin = challenge();
  const first = await appendRoutineChatResult(f.email, f.agentId, f.runId, "Please sign in.", "Attendance", now, f.database, { browserLogin });
  assert.deepEqual(plain(first.messages.at(-1).browserLogin), browserLogin);
  const duplicate = await appendRoutineChatResult(f.email, f.agentId, f.runId, "Duplicate", "Other name", now, f.database, { browserLogin: challenge() });
  assert.equal(duplicate.revision, first.revision);
  assert.deepEqual(plain(duplicate.messages), plain(first.messages));
  const invalid = await appendRoutineChatResult(f.email, f.agentId, randomUUID(), "Invalid payload", "Attendance", now, f.database, { browserLogin: { ...browserLogin, password: "must never persist" } });
  assert.equal(invalid.messages.at(-1).browserLogin, undefined);
  assert.equal(invalid.messages.length, 2);
});

test("a credential-card history failure rolls back terminal run and automatic schedule settlement", async () => {
  const f = fixture("steel", true);
  await assert.rejects(finishRoutineRun(f.runId, { status: "blocked", code: "ROUTINE_BROWSER_LOGIN_REQUIRED", error: "Sign in", browserLogin: challenge() }, now, f.executionId, f.database), /History fixture failed/);
  assert.equal(f.state().run.status, "running");
  assert.equal(f.state().routine.isActive, true);
  assert.equal(f.state().history.messages.length, 0);
});

test("a cancellation recorded before settlement cannot publish a live routine login card", async () => {
  const f = fixture();
  f.state().run.cancelRequested = true;
  await finishRoutineRun(f.runId, { status: "blocked", code: "ROUTINE_BROWSER_LOGIN_REQUIRED", error: "Sign in", browserLogin: challenge() }, now, f.executionId, f.database);
  assert.equal(f.state().history.messages[0].browserLogin, undefined);
});
