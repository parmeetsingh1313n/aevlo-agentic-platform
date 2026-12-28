import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { BrowserRuntimeError, BROWSER_IDLE_SECONDS } = loadModule("lib/browser-types.ts");
const { createExecutionScope } = loadModule("lib/agent-execution-scope.ts");
const agentId = randomUUID(), owner = "owner@example.test";
const plain = value => JSON.parse(JSON.stringify(value));
const session = (provider, status = "running", changes = {}) => ({ provider, status,
  sessionId: status === "running" ? `${provider}-owned` : null, viewerUrl: null,
  startedAt: null, lastActivityAt: null, idleTimeoutSeconds: BROWSER_IDLE_SECONDS,
  message: "The browser is closed and its login profile is saved.", capabilities: ["browser"], ...changes });
const history = (preference) => ({ revision: randomUUID(), pending: false, error: "", retryable: true, messages: [
  { id: 1, role: "user", text: "Check my attendance", createdAt: new Date().toISOString(), example: false },
  { id: 2, role: "assistant", text: "Attendance verified", createdAt: new Date().toISOString(), example: false,
    ...(preference ? { executionPreference: preference } : {}) },
] });
const input = (text = "Stop the browser now", changes = {}) => ({ agentId, requestId: randomUUID(),
  messages: [{ role: "user", content: text }], timezone: "Asia/Kolkata", ...changes });
const request = (body, signal) => new Request("http://localhost/api/agent/chat", { method: "POST",
  headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
function fixture(preference = "steel", overrides = {}) {
  const calls = { close: [], inspect: [], finish: [], record: [], model: [], discover: [], fail: [] };
  const handler = createAgentChatHandler({
    getSession: async () => ({ user: { email: " Owner@Example.test " } }),
    get: async () => ({ agentId, name: "Attendance", description: "Use verified attendance" }),
    getActiveExecution: async () => null,
    reserveHistory: async (_email, body) => ({ requestId: body.requestId, history: history(preference) }),
    recordExecution: async (...args) => { calls.record.push(args); },
    finishHistory: async (...args) => { calls.finish.push(args); return history(preference); },
    failHistory: async (...args) => { calls.fail.push(args); return history(preference); },
    getTools: async () => { calls.discover.push("tools"); throw new Error("Unrelated discovery unavailable"); },
    getCatalog: async () => { calls.discover.push("catalog"); throw new Error("Unrelated catalog unavailable"); },
    assessTask: async () => { calls.model.push("assessment"); throw new Error("Model unavailable"); },
    execute: async () => { calls.model.push("execute"); throw new Error("Model unavailable"); },
    getBrowserTools: async () => { throw new Error("Browser task would start a browser"); },
    getBrowserSession: async (...args) => { calls.inspect.push(args); return session(args[2], "stopped"); },
    closeBrowserSession: async (...args) => { calls.close.push(args); return session(args[2], "stopped"); },
    ...overrides,
  });
  return { handler, calls };
}

test("explicit stop closes the remembered browser directly and persists only a verified reply", async () => {
  for (const provider of ["steel", "playwright"]) {
    const f = fixture(provider);
    const response = await f.handler(request(input()));
    assert.equal(response.status, 200);
    const reply = await response.json();
    assert.match(reply.response, /browser is closed/);
    assert.equal(reply.executionPreference, provider);
    assert.equal(f.calls.close.length, 1);
    assert.deepEqual(f.calls.close[0].slice(0, 3), [owner, agentId, provider]);
    assert.equal(f.calls.close[0][3].aborted, false);
    assert.equal(f.calls.inspect.length, 0, "Known method closes without an extra provider status request");
    assert.deepEqual(f.calls.model, []); assert.deepEqual(f.calls.discover, []); assert.deepEqual(f.calls.record, []);
    assert.equal(f.calls.finish.length, 1);
    for (const key of ["executionTask", "browserLogin", "continuation", "executionChoice"]) assert.equal(reply[key], undefined);
  }
});

test("named provider wins over method memory; a verified active browser wins over generic preference", async () => {
  const explicit = fixture("steel");
  assert.equal((await explicit.handler(request(input("Close the local Playwright browser")))).status, 200);
  assert.equal(explicit.calls.close[0][2], "playwright");
  const paused = fixture("playwright", { getActiveExecution: async () => ({ mode: "steel", summary: "Check attendance",
    scope: createExecutionScope(["Check attendance with cloud Steel."]) }) });
  assert.equal((await paused.handler(request(input()))).status, 200);
  assert.equal(paused.calls.close[0][2], "steel");
  assert.equal(paused.calls.record.length, 0, "Stop must not extend the abandoned website task");
});

test("automatic or unset method closes only a sole active owner-scoped session", async () => {
  for (const preference of ["automatic", null]) for (const target of ["steel", "playwright"]) {
    const f = fixture(preference, { getBrowserSession: async (email, id, provider) => {
      f.calls.inspect.push([email, id, provider]); return session(provider, provider === target ? "running" : "stopped");
    } });
    assert.equal((await f.handler(request(input()))).status, 200);
    assert.equal(f.calls.inspect.length, 2);
    assert.ok(f.calls.inspect.every(args => args[0] === owner && args[1] === agentId));
    assert.equal(f.calls.close.length, 1); assert.equal(f.calls.close[0][2], target);
    assert.equal(f.calls.close[0][4], `${target}-owned`, "Close must stay bound to the inspected session");
    assert.equal(f.calls.model.length, 0);
  }
});

test("zero sessions is an honest no-op; two active browsers require a target without closing either", async () => {
  const none = fixture("automatic");
  const noOp = await (await none.handler(request(input()))).json();
  assert.match(noOp.response, /no active browser|already closed/i);
  assert.equal(none.calls.close.length, 0);
  const both = fixture("automatic", { getBrowserSession: async (_email, _id, provider) => session(provider) });
  const reply = await (await both.handler(request(input()))).json();
  assert.match(reply.response, /both|two/i);
  assert.match(reply.response, /Cloud Steel/); assert.match(reply.response, /Local Playwright/);
  assert.equal(both.calls.close.length, 0); assert.equal(reply.executionChoice, undefined);
});

test("unconfirmed creations and pending-close identities can be closed without a new browser task", async () => {
  for (const [status, sessionId] of [["starting", null], ["error", "owned-pending-close"]]) {
    const f = fixture("automatic", { getBrowserSession: async (_email, _id, provider) =>
      session(provider, provider === "steel" ? status : "stopped", provider === "steel" ? { sessionId } : {}) });
    assert.equal((await f.handler(request(input()))).status, 200);
    assert.equal(f.calls.close.length, 1); assert.equal(f.calls.close[0][2], "steel");
    assert.equal(f.calls.close[0][4], sessionId ?? undefined, "Retry Close must retain the pending session identity");
  }
});

test("status inspection failure never claims no browser exists or silently closes another provider", async () => {
  const f = fixture("automatic", { getBrowserSession: async (_email, _id, provider) => {
    if (provider === "steel") throw new BrowserRuntimeError("Status could not be confirmed.", 503, "BROWSER_PROVIDER_ERROR");
    return session(provider);
  } });
  const response = await f.handler(request(input()));
  assert.equal(response.status, 503);
  const reply = await response.json();
  assert.equal(reply.response, undefined); assert.match(reply.error, /confirm|status/i);
  assert.equal(f.calls.close.length, 0); assert.equal(f.calls.finish.length, 0);
});

test("close failure and mismatched receipts cannot become a closed confirmation or leak provider bodies", async () => {
  for (const close of [
    async () => { throw new Error("fixture-private-api-key upstream body"); },
    async () => { throw new BrowserRuntimeError("Browser closure is unconfirmed. Refresh its status.", 503, "BROWSER_CLOSE_PENDING"); },
    async () => session("playwright", "stopped"),
    async () => session("steel", "running"),
    async () => session("steel", "stopped", { sessionId: "still-owned" }),
  ]) {
    const f = fixture("steel", { closeBrowserSession: close });
    const response = await f.handler(request(input()));
    assert.equal(response.status, 503);
    const reply = await response.json();
    assert.equal(reply.response, undefined); assert.doesNotMatch(JSON.stringify(reply), /fixture-private/);
    assert.equal(f.calls.finish.length, 0);
  }
});

test("Steel profile-save uncertainty is preserved while actual closure is confirmed", async () => {
  const f = fixture("steel", { closeBrowserSession: async () => session("steel", "stopped", {
    message: "The browser is closed. Steel did not confirm saving its latest login changes.",
  }) });
  const reply = await (await f.handler(request(input()))).json();
  assert.match(reply.response, /browser is closed/); assert.match(reply.response, /did not confirm/);
  assert.doesNotMatch(reply.response, /profile is saved/);
});

test("duplicate stop requests replay saved confirmation without closing twice", async () => {
  let reply;
  const f = fixture("steel", {
    reserveHistory: async (_email, body) => reply ? { replay: reply, history: history("steel") }
      : { requestId: body.requestId, history: history("steel") },
    finishHistory: async (_email, _id, _request, result) => { reply = plain(result); return history("steel"); },
  });
  const body = input();
  assert.equal((await f.handler(request(body))).status, 200);
  assert.equal((await f.handler(request(body))).status, 200);
  assert.equal(f.calls.close.length, 1);
});

test("a cancelled run's verified steering provider is recovered before closing", async () => {
  const task = { mode: "steel", summary: "Read attendance", scope: createExecutionScope(["Read attendance"]) };
  const f = fixture("automatic", { reserveHistory: async (_email, body) => ({ requestId: body.requestId,
    history: history("automatic"), steeringTask: task }) });
  const response = await f.handler(request(input("Stop the browser now", { steeringRequestId: randomUUID() })));
  assert.equal(response.status, 200);
  assert.equal(f.calls.close.length, 1); assert.equal(f.calls.close[0][2], "steel");
  assert.equal(f.calls.inspect.length, 0); assert.equal(f.calls.record.length, 0);
});

test("negated/quoted/browser-action stop requests and routine editing never dispatch lifecycle closure", async () => {
  for (const text of ["Do not close the browser", 'Explain "Stop the browser now"', "Stop clicking", "Stop the task"]) {
    const f = fixture("steel", { getTools: async () => [], getCatalog: async () => [],
      assessTask: async () => ({ kind: "conversation", summary: "Discuss stop", matchingTools: [] }),
      execute: async () => ({ response: "Conversation only" }) });
    assert.equal((await f.handler(request(input(text)))).status, 200);
    assert.equal(f.calls.close.length, 0);
  }
  const editing = fixture("steel", { getRoutine: async () => ({ name: "Routine", routineId: agentId, version: 1 }),
    getTools: async () => [], getCatalog: async () => [], execute: async () => ({ response: "Draft edit" }) });
  assert.equal((await editing.handler(request(input("Stop the browser now", { editRoutineId: agentId })))).status, 200);
  assert.equal(editing.calls.close.length, 0);
});

test("stopped requests do not close anything and late close results cannot claim completion", async () => {
  const aborted = new AbortController(); aborted.abort();
  const before = fixture("steel");
  assert.equal((await before.handler(request(input(), aborted.signal))).status, 499);
  assert.equal(before.calls.close.length, 0);
  const stop = new AbortController();
  const late = fixture("steel", { closeBrowserSession: async () => { stop.abort(); return session("steel", "stopped"); } });
  assert.equal((await late.handler(request(input(), stop.signal))).status, 499);
  assert.equal(late.calls.finish.length, 0);
});
