import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { apixu, functionResponse } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { parseChatHistorySnapshot, splitChatMessages } = loadModule("lib/agent-chat-history.ts");
const { createAgentChatHistoryHandlers } = loadModule("lib/agent-chat-history-api.ts");
const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { AgentChatError, validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { agentChatHistory, agentChatArchive, agentChatMemory } = loadModule("db/schema.ts");
const require = createRequire(import.meta.url);
const { tool } = require("@openai/agents");
const { z } = require("zod");
const plain = (value) => JSON.parse(JSON.stringify(value));
const now = new Date("2030-01-10T12:00:00.000Z"), agentId = randomUUID();
const user = (id, text = "Question", createdAt = now.toISOString()) => ({ id, role: "user", text, example: false, createdAt });
const assistant = (id, text = "Reply", createdAt = now.toISOString()) => ({ id, role: "assistant", text, example: false, createdAt });
const snapshot = (changes = {}) => ({ revision: randomUUID(), messages: [], pending: false, error: "", retryable: true, ...changes });
const incoming = (method, body) => new Request("http://localhost/api/agent/chat/history?agentId=" + agentId, { method,
  ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });

test("history schema has exactly one document per agent, an owner-composite cascade, and durable revision state", () => {
  const config = getTableConfig(agentChatHistory);
  assert.equal(agentChatHistory.agentId.primary, true);
  assert.equal(agentChatHistory.revision.notNull, true);
  assert.equal(agentChatHistory.messages.getSQLType(), "jsonb");
  assert.equal(agentChatHistory.pendingStartedAt.getSQLType(), "timestamp with time zone");
  assert.deepEqual(Array.from(config.foreignKeys[0].reference().columns, (c) => c.name), ["agentId", "userEmail"]);
  assert.equal(config.foreignKeys[0].onDelete, "cascade");
  for (const table of [agentChatArchive, agentChatMemory]) {
    const [owner] = getTableConfig(table).foreignKeys;
    assert.deepEqual(Array.from(owner.reference().columns, c => c.name), ["agentId", "userEmail"]);
    assert.equal(owner.onDelete, "cascade");
  }
});

test("attachment scope survives restoration and is limited to valid document questions", () => {
  const documentIds = [randomUUID(), randomUUID()];
  const content = "/docs What does the report say?";
  const body = { agentId, documentIds, messages: [{ role: "user", content }] };
  assert.deepEqual(plain(validateAgentChatInput(body).documentIds), documentIds);
  const history = snapshot({ messages: [{ ...user(1, content), documentIds }] });
  assert.deepEqual(plain(parseChatHistorySnapshot(history)), history);
  for (const ids of [[], ["bad"], Array.from({ length: 9 }, () => randomUUID()), [...documentIds, documentIds[0]]]) {
    assert.equal(validateAgentChatInput({ ...body, documentIds: ids }), null);
    assert.equal(parseChatHistorySnapshot(snapshot({ messages: [{ ...user(1, content), documentIds: ids }] })), null);
  }
  assert.equal(validateAgentChatInput({ ...body, messages: [{ role: "user", content: "Ordinary chat" }] }), null);
  assert.equal(validateAgentChatInput({ ...body, editRoutineId: randomUUID() }), null);
});

test("restoration preserves safe question metadata and standalone routine output without breaking turn ordering", () => {
  const interaction = { id: randomUUID(), questions: [{ id: "detail", prompt: "What should I summarize?", mode: "single",
    options: [{ id: "notes", label: "Notes" }, { id: "report", label: "Report" }] }] };
  const source = { type: "routine", runId: randomUUID(), name: "Morning brief" };
  const history = snapshot({ messages: [user(1), { ...assistant(2), source }, { ...assistant(3), interaction }] });
  assert.deepEqual(plain(parseChatHistorySnapshot(history)), history);
  assert.equal(parseChatHistorySnapshot({ ...history, messages: [assistant(1)] }), null);
  assert.equal(parseChatHistorySnapshot({ ...history, messages: [{ ...user(1), example: true }] }), null);
  assert.equal(parseChatHistorySnapshot({ ...history, messages: [{ ...user(1), role: "system" }] }), null);
  assert.equal(parseChatHistorySnapshot({ ...history, messages: [user(1), { ...assistant(2), source: { ...source, runId: "spoof" } }] }), null);
});

test("routine result restoration accepts current login cards without granting execution authority", () => {
  const source = { type: "routine", runId: randomUUID(), name: "Attendance" };
  const challenge = { id: randomUUID(), origin: "https://student.glauniversity.in", siteLabel: "GLA", provider: "steel", captcha: { kind: "image" } };
  for (const provider of ["steel", "playwright"]) {
    const message = { ...assistant(1, "Sign in to continue."), source, browserLogin: { ...challenge, provider } };
    const history = snapshot({ messages: [message, user(2), assistant(3)] });
    assert.deepEqual(plain(parseChatHistorySnapshot(history)), history);
  }
  const message = { ...assistant(1, "Sign in to continue."), source, browserLogin: challenge };
  const task = { mode: "steel", summary: "Attendance", scope: "Read attendance." };
  for (const field of ["executionTask", "executionContext", "executionPreference", "executionChoice"]) {
    const authority = field === "executionPreference" ? "steel" : field === "executionChoice" ? {
      id: randomUUID(), summary: "Select a browser", options: [["automatic", "Act automatically"], ["playwright", "Local Playwright"], ["steel", "Cloud Steel"]]
        .map(([id, label]) => ({ id, label, description: "Selected execution method", available: true })),
    } : task;
    assert.equal(parseChatHistorySnapshot(snapshot({ messages: [{ ...message, [field]: authority }] })), null, field);
  }
  for (const browserLogin of [{ ...challenge, provider: "firecrawl" }, { ...challenge, provider: "browserbase" },
    { ...challenge, password: "must never persist" }, { ...challenge, origin: "https://student.glauniversity.in/login" }, { ...challenge, id: "bad" }]) {
    assert.equal(parseChatHistorySnapshot(snapshot({ messages: [{ ...message, browserLogin }] })), null);
  }
});

test("chat age never removes a turn or its routine result", () => {
  const old = "2000-01-01T00:00:00.000Z";
  const source = { type: "routine", runId: randomUUID(), name: "Brief" };
  const messages = [user(1, "Old", old), assistant(2, "Old reply", old), { ...assistant(3, "Routine result", old), source }, user(4), assistant(5), user(6)];
  assert.deepEqual(plain(splitChatMessages(messages)), { active: messages, archived: [] });
});

test("context rollover moves complete older turns and keeps the latest task despite background results", () => {
  const turns = Array.from({ length: 50 }, (_, i) => [user(i * 2 + 1), assistant(i * 2 + 2)]).flat();
  const messages = [...turns, user(101)];
  const { active, archived } = splitChatMessages(messages, true);
  assert.deepEqual(plain(archived), messages.slice(0, 2));
  assert.deepEqual(plain(active), messages.slice(2));
  const results = Array.from({ length: 100 }, (_, i) => ({ ...assistant(i + 3), source: { type: "routine", runId: randomUUID(), name: "Brief" } }));
  const background = splitChatMessages([...turns.slice(0, 2), ...results]);
  assert.deepEqual(plain(background.archived), results.slice(0, 2));
  assert.deepEqual(plain(background.active.slice(0, 2)), turns.slice(0, 2));
  assert.equal(parseChatHistorySnapshot(snapshot({ messages: background.active })).messages.length, 100);
});

test("archive requests validate the cursor and owner without returning any execution metadata", async () => {
  const calls = [];
  const archive = { messages: [{ id: 12, role: "assistant", content: "Saved reply", createdAt: now.toISOString(), routineName: null }], nextCursor: null };
  const dependencies = { getSession: async () => ({ user: { email: " Owner@Example.test " } }), get: async () => ({ agentId }),
    archive: async (...args) => { calls.push(args); return archive; }, load: () => assert.fail("Archive must not load active chat") };
  const request = before => new Request(incoming("GET").url + "&archive=1&before=" + before);
  const handlers = createAgentChatHistoryHandlers(dependencies);
  for (const before of ["0", "-1", "v", "2147483648", "1.5"]) assert.equal((await handlers.GET(request(before))).status, 400);
  const denied = createAgentChatHistoryHandlers({ ...dependencies, get: async () => null });
  assert.equal((await denied.GET(request("13"))).status, 404);
  const response = await handlers.GET(request("13"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { archive });
  assert.deepEqual(calls, [["owner@example.test", agentId, 13]]);
});

test("request identities validate UUIDs and are required whenever a history revision is supplied", () => {
  const base = { agentId, messages: [{ role: "user", content: "Hello" }] }, historyRevision = randomUUID(), requestId = randomUUID();
  assert.ok(validateAgentChatInput({ ...base, historyRevision, requestId }));
  assert.ok(validateAgentChatInput({ ...base, requestId }), "Unsaved sessions still need a cancellable request identity.");
  for (const changes of [{ historyRevision }, { requestId: "bad" }, { historyRevision: "bad", requestId }, { historyRevision, requestId: "bad" }]) assert.equal(validateAgentChatInput({ ...base, ...changes }), null);
  for (const key of ["continuationId", "cancelContinuationId"]) assert.ok(validateAgentChatInput({ agentId, [key]: randomUUID(), historyRevision, requestId }));
});

test("history API authenticates and checks agent ownership before every load or mutation", async () => {
  let calls = 0;
  const unavailable = () => { calls++; assert.fail("Unowned history was accessed"); };
  const dependencies = { getSession: async () => null, get: unavailable, load: unavailable, clear: unavailable, update: unavailable };
  for (const method of ["GET", "DELETE", "PATCH"]) {
    const handler = createAgentChatHistoryHandlers(dependencies)[method];
    const response = await handler(incoming(method, method === "GET" ? undefined : { agentId, expectedRevision: randomUUID(), exitRoutineEdit: true }));
    assert.equal(response.status, 401); assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  const owned = createAgentChatHistoryHandlers({ ...dependencies, getSession: async () => ({ user: { email: " Owner@Example.test " } }), get: async () => null });
  assert.equal((await owned.GET(incoming("GET"))).status, 404); assert.equal(calls, 0);
});

test("history API restores snapshots, version-checks clearing and exits editing with a persisted context change", async () => {
  const history = snapshot(), calls = [];
  const handlers = createAgentChatHistoryHandlers({ getSession: async () => ({ user: { email: " Owner@Example.test " } }), get: async () => ({ agentId }),
    load: async (...args) => { calls.push(["load", ...args]); return history; },
    clear: async (...args) => { calls.push(["clear", ...args]); return history; },
    update: async (...args) => { calls.push(["update", ...args]); return history; },
    revokeContinuations: async (...args) => calls.push(["revoke", ...args]) });
  assert.deepEqual(await (await handlers.GET(incoming("GET"))).json(), { history });
  assert.equal((await handlers.DELETE(incoming("DELETE", { agentId }))).status, 400);
  assert.equal((await handlers.DELETE(incoming("DELETE", { agentId, expectedRevision: history.revision }))).status, 200);
  assert.equal((await handlers.PATCH(incoming("PATCH", { agentId, expectedRevision: history.revision, exitRoutineEdit: true }))).status, 200);
  assert.deepEqual(calls.map((c) => c[0]), ["load", "clear", "update"], "History mutations own revocation; no later handler revoke may race a new conversation.");
  assert.ok(calls.every((c) => c[1] === "owner@example.test" && c[2] === agentId));
});

test("a stale revision stops chat before model/tools and returns the authoritative saved snapshot", async () => {
  const history = snapshot({ messages: [user(1), assistant(2)] });
  const error = new AgentChatError("Conversation changed", 409, false); error.history = history;
  let dispatches = 0;
  const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Agent", description: null }),
    reserveHistory: async () => { throw error; }, getTools: async () => { dispatches++; }, execute: async () => { dispatches++; } });
  const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId, messages: [{ role: "user", content: "New request" }], historyRevision: randomUUID(), requestId: randomUUID() }) }));
  assert.equal(response.status, 409); const body = await response.json();
  assert.equal(body.code, "CHAT_HISTORY_CONFLICT"); assert.deepEqual(body.history, history); assert.equal(dispatches, 0);
});

test("server reserves first, persists display metadata and replays a completed request without duplicate execution", async () => {
  const requestId = randomUUID(), history = snapshot({ messages: [user(1), assistant(2)] }), calls = [];
  const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Agent", description: null }),
    reserveHistory: async () => { calls.push("reserve"); return { requestId, history }; },
    execute: async () => { calls.push("execute"); return "Saved reply"; },
    finishHistory: async (_email, _agentId, id, reply) => { calls.push("finish"); assert.equal(id, requestId); assert.equal(reply.response, "Saved reply"); return history; } });
  const body = { agentId, messages: [{ role: "user", content: "Question" }], historyRevision: randomUUID(), requestId };
  const request = () => new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify(body) });
  assert.deepEqual(await (await handler(request())).json(), { response: "Saved reply", history });
  assert.deepEqual(calls, ["reserve", "execute", "finish"]);
  const replay = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId }),
    reserveHistory: async () => ({ requestId, history, replay: { response: "Saved reply" } }), execute: async () => assert.fail("A replay must not execute") });
  assert.deepEqual(await (await replay(request())).json(), { response: "Saved reply", history });
});

test("persistent model failures allow retry only before a connected action has actually run", async t => {
  t.mock.method(console, "warn", () => {});
  // Each case owns its executor, handler and history fixture. Exercise
  // real backoff concurrently instead of serializing both exhaustion windows.
  await Promise.all([false, true].map(async runAction => {
    let actions = 0, providerCalls = 0, finalized;
    const action = tool({ name: "external_fixture_action", description: "Run a fixture action.", parameters: z.object({}),
      execute: async () => { actions++; return "Fixture action completed."; } });
    const execute = createAgentExecutor({ getApiKey: () => "fixture-server-key",
      getModelConfig: () => apixu, fetch: async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.url, apixu.baseURL + "/responses");
      assert.equal((await request.json()).model, apixu.model);
      providerCalls++;
      if (runAction && providerCalls === 1) return Response.json(functionResponse(action.name, {}));
      return Response.json({ error: { message: "private upstream details" } }, { status: 502, headers: { "retry-after": "0" } });
    } });
    // This case tests action-result persistence, so request an immediate action.
    // A routine draft correctly withholds executable tools and cannot exercise it.
    const requestId = randomUUID(), pending = snapshot({ messages: [user(1, "Run the connected fixture action and report its confirmed result.")], pending: true });
    const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }),
      get: async () => ({ agentId, name: "Agent", description: null }), getCatalog: async () => [], getTools: async () => [action], execute,
      reserveHistory: async () => ({ requestId, history: pending }),
      finishHistory: async () => assert.fail("A failed reply cannot create a routine draft or complete history."),
      failHistory: async (_email, _agentId, id, error, retryable) => {
        assert.equal(id, requestId); finalized = snapshot({ messages: pending.messages, error, retryable }); return finalized;
      } });
    const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId,
      messages: [{ role: "user", content: pending.messages[0].text }], historyRevision: pending.revision, requestId }) }));
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(actions, runAction ? 1 : 0); assert.equal(providerCalls, runAction ? 9 : 8);
    assert.equal(finalized.retryable, !runAction); assert.equal(body.history.retryable, !runAction);
    assert.equal(body.retryable, runAction ? false : undefined);
    assert.match(body.error, runAction ? /connected tool may have run/ : /model provider/);
    assert.ok(!JSON.stringify(body).includes("private upstream"));
  }));
});

test("persistent unknown executor failures stay nonretryable without claiming a draft was created", async () => {
  const requestId = randomUUID(); let savedFailure;
  const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }),
    get: async () => ({ agentId, name: "Agent" }), reserveHistory: async () => ({ requestId, history: snapshot({ pending: true }) }),
    execute: async () => { throw new Error("private uncertain execution"); },
    failHistory: async (_email, _agentId, _id, error, retryable) => { savedFailure = snapshot({ messages: [user(1)], error, retryable }); return savedFailure; } });
  const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId,
    messages: [{ role: "user", content: "Prepare a routine" }], historyRevision: randomUUID(), requestId }) }));
  const body = await response.json();
  assert.equal(response.status, 500); assert.equal(body.retryable, false); assert.equal(savedFailure.retryable, false);
  assert.ok(!JSON.stringify(body).includes("private uncertain"));
});

test("reply persistence failures are caught and finalize as nonretryable when external effects may have occurred", async () => {
  for (const failure of [new Error("private connection failure"), new AgentChatError("The saved reply could not be confirmed.", 503)]) {
    let finalized = false;
    const history = snapshot({ messages: [user(1)], error: "Unconfirmed", retryable: false });
    const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Agent" }),
      reserveHistory: async () => ({ history, requestId: randomUUID() }), execute: async () => "Dispatched reply",
      finishHistory: async () => { throw failure; },
      failHistory: async (_email, _agentId, _id, _error, retryable) => { finalized = true; assert.equal(retryable, false); return history; } });
    const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId, messages: [{ role: "user", content: "Run task" }] }) }));
    assert.equal(response.status, failure instanceof AgentChatError ? 503 : 500); assert.equal(finalized, true); const body = await response.json();
    assert.equal(body.retryable, false); assert.equal(body.history.error, "Unconfirmed"); assert.ok(!JSON.stringify(body).includes("private"));
  }
});

test("persistent access replies pass context to the atomic finisher without saving or revoking outside its lock", async () => {
  const requestId = randomUUID(), continuationId = randomUUID();
  const suggestion = { slug: "gmail", name: "Gmail", description: "Email", reason: "Send the requested draft." };
  const saved = snapshot({ messages: [user(1, "Send the supplied draft."), { ...assistant(2, "Connect Gmail to continue."), suggestedTools: [suggestion] }],
    waitingForTools: { id: continuationId, requiredTools: ["gmail"] } });
  let completed = 0;
  const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Agent" }),
    reserveHistory: async () => ({ requestId, history: snapshot({ messages: [user(1)], pending: true }) }),
    revokeContinuations: async () => assert.fail("Revocation must remain inside the reservation transaction."),
    saveContinuation: async () => assert.fail("A late reply must not write continuation context before its request is fenced."),
    getCatalog: async () => [{ slug: "gmail", name: "Gmail", description: "Email", category: "Communication", isActive: true }],
    getTools: async () => ({ tools: [], readiness: [{ slug: "gmail", enabled: true, connection: "not-connected" }] }),
    execute: async () => ({ response: "Connect Gmail to continue.", suggestedTools: [suggestion], resumeAfterConnection: true }),
    finishHistory: async (_email, _agentId, id, reply, _now, _database, context) => {
      completed++; assert.equal(id, requestId); assert.equal(reply.continuation, undefined);
      assert.deepEqual(plain(context), { messages: [{ role: "user", content: "Send the supplied draft." }], timezone: "UTC", requiredTools: ["gmail"] });
      return saved;
    } });
  const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId,
    messages: [{ role: "user", content: "Send the supplied draft." }], historyRevision: randomUUID(), requestId }) }));
  assert.equal(response.status, 200); assert.equal(completed, 1);
  const body = await response.json(); assert.deepEqual(body.continuation, saved.waitingForTools); assert.deepEqual(body.history, saved);
});

test("persistent cancellation updates its context under the history lock without a second handler mutation", async () => {
  const continuationId = randomUUID(), revision = randomUUID(), saved = snapshot(); let changes = 0;
  const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Agent" }),
    execute: async () => assert.fail("Cancelling must not execute work."),
    discardContinuation: async () => assert.fail("The history mutation owns cancellation of the selected context."),
    updateHistory: async (_email, _agentId, expectedRevision, change) => {
      changes++; assert.equal(expectedRevision, revision); assert.deepEqual(plain(change), { cancelContinuationId: continuationId }); return saved;
    } });
  const response = await handler(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId,
    cancelContinuationId: continuationId, historyRevision: revision, requestId: randomUUID() }) }));
  assert.equal(response.status, 200); assert.equal(changes, 1); assert.deepEqual(await response.json(), { cancelled: true, history: saved });
});
