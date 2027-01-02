import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { apixu, textResponse } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatHistoryHandlers } = loadModule("lib/agent-chat-history-api.ts");
const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const { createChatCheckpoints } = loadModule("lib/chat-checkpoints.ts");
const { createTaskAssessor } = loadModule("lib/agent-task-assessment.ts");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const owner = "owner@example.test", agentId = randomUUID(), activeId = randomUUID(), resumeSessionId = randomUUID();
const expectedRevision = randomUUID(), createdAt = "2030-01-10T12:00:00.000Z";
const agent = { agentId, userEmail: owner, name: "Trip planner", description: "Answer itinerary questions." };
const getSession = async () => ({ user: { email: " Owner@Example.test " } });
const snapshot = overrides => ({ revision: randomUUID(), sessionId: activeId, messages: [], pending: false, error: "", retryable: true, ...overrides });
const endpoint = "http://localhost/api/agent/chat";
const read = query => new Request(`${endpoint}/history?agentId=${agentId}&${query}`);
const resume = { agentId, expectedRevision, resumeSessionId };
const patch = body => new Request(endpoint + "/history", { method: "PATCH", body: JSON.stringify(body) });
const unavailable = () => assert.fail("Unexpected dependency call.");
async function json(response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}
function handlers(overrides) {
  return createAgentChatHistoryHandlers({
    getSession, get: async (email, id) => email === owner && id === agentId ? agent : null,
    load: unavailable, archive: unavailable, sessions: unavailable, clear: unavailable, update: unavailable,
    revokeContinuations: unavailable, ...overrides,
  });
}

test("session labels and archive pages are distinct owner-scoped reads with numeric cursors", async () => {
  const calls = [];
  const page = { activeId, nextCursor: 24, sessions: [
    { id: activeId, title: "Current trip", updatedAt: createdAt, hasArchive: false, summarizing: true },
    { id: resumeSessionId, title: "Previous trip", updatedAt: createdAt, hasArchive: true, summarizing: false },
  ] };
  const archive = { messages: [{ id: 7, content: "Visit Jaipur.", role: "assistant", createdAt, routineName: null }], nextCursor: 7 };
  const lastPage = { activeId, sessions: [], nextCursor: null };
  const lastArchive = { messages: [], nextCursor: null };
  const api = handlers({
    sessions: async (...args) => { calls.push(["list", ...args]); return args[2] ? lastPage : page; },
    archive: async (...args) => { calls.push(["archive", ...args]); return args[2] ? lastArchive : archive; },
  });
  assert.deepEqual(await json(await api.GET(read("sessions=1"))), { page });
  assert.deepEqual(await json(await api.GET(read("sessions=1&before=24"))), { page: lastPage });
  const query = `archive=1&sessionId=${resumeSessionId}`;
  assert.deepEqual(await json(await api.GET(read(query))), { archive });
  assert.deepEqual(await json(await api.GET(read(query + "&before=7"))), { archive: lastArchive });
  assert.deepEqual(calls, [
    ["list", owner, agentId, undefined], ["list", owner, agentId, 24],
    ["archive", owner, agentId, undefined, undefined, resumeSessionId],
    ["archive", owner, agentId, 7, undefined, resumeSessionId],
  ]);
});

test("resume delegates one revision-checked switch, returning no history for a missing or foreign session", async () => {
  const calls = [], history = snapshot({ sessionId: resumeSessionId });
  const api = handlers({ clear: async (...args) => { calls.push(args); return history; } });
  assert.deepEqual(await json(await api.PATCH(patch(resume))), { history });
  assert.deepEqual(calls, [[owner, agentId, expectedRevision, undefined, undefined, resumeSessionId]]);
  const missing = handlers({ clear: async () => { throw new AgentChatError("This conversation is unavailable.", 404, false); } });
  assert.deepEqual(await json(await missing.PATCH(patch(resume)), 404), { error: "This conversation is unavailable." });
  const current = snapshot({});
  const stale = handlers({ clear: async () => { throw Object.assign(new AgentChatError("Conversation changed.", 409, false), { history: current }); } });
  assert.deepEqual(await json(await stale.PATCH(patch(resume)), 409), {
    error: "Conversation changed.", code: "CHAT_HISTORY_CONFLICT", history: current, retryable: false,
  });
});

test("session listing, scoped archive and resume authenticate before storage access", async () => {
  for (const [status, dependencies] of [[401, { getSession: async () => null, get: unavailable }], [404, { get: async () => null }]]) {
    const api = handlers(dependencies);
    for (const response of [await api.GET(read("sessions=1")), await api.GET(read(`archive=1&sessionId=${resumeSessionId}`)), await api.PATCH(patch(resume))]) {
      assert.deepEqual(Object.keys(await json(response, status)), ["error"]);
    }
  }
});

test("malformed selectors, cursors and resume payloads cannot select a different history operation", async () => {
  const api = handlers();
  for (const query of ["archive=1&sessionId=bad", "archive=1&sessionId=", "sessions=1&archive=1",
    `sessions=1&sessionId=${resumeSessionId}`, ...["", "0", "-2", "1.2", "01", "2147483648"].flatMap(cursor =>
      [`sessions=1&before=${cursor}`, `archive=1&sessionId=${resumeSessionId}&before=${cursor}`])]) {
    await json(await api.GET(read(query)), 400);
  }
  const disabled = handlers({ sessions: undefined });
  await json(await disabled.GET(read("sessions=1")), 503);
  for (const body of [null, [], { agentId, resumeSessionId }, { ...resume, expectedRevision: "old" },
    { ...resume, resumeSessionId: null }, { ...resume, resumeSessionId: "invalid" }, { ...resume, exitRoutineEdit: true }]) {
    await json(await api.PATCH(patch(body)), 400);
  }
  await json(await api.PATCH(new Request(endpoint + "/history", { method: "PATCH", body: "{" })), 400);
});

// Keep the real checkpoint reader, task assessor, executor and model SDK.
// Stub only persistence and the provider's HTTP transport.
for (const pending of [false, true]) {
  const context = pending ? "the unsummarized turn and new question" : "only the new question";
  test(`assessment and execution receive checkpoint memory plus ${context}`, async () => {
    const requestId = randomUUID(), calls = [], reply = "Allow two days.";
    const saved = (id, role, text) => ({ id, role, text, createdAt, example: false });
    const transcript = [
      saved(9, "user", "First itinerary question."), saved(10, "assistant", "First itinerary answer."),
      { ...saved(11, "assistant", "Display-only routine."), source: { type: "routine", name: "Brief", runId: randomUUID() } },
      saved(12, "user", "Which city next?"), saved(13, "assistant", "Udaipur."),
      saved(14, "user", "How long should I stay?"),
    ];
    const messages = transcript.filter(row => !row.source).map(({ role, text }) => ({ role, content: text }));
    const fresh = messages.slice(pending ? 2 : 4);
    const reserved = snapshot({ pending: true, pendingRequestId: requestId, messages: transcript });
    const finished = snapshot({ messages: [...transcript, saved(15, "assistant", reply)] });
    const checkpoint = createChatCheckpoints({
      chain: async (...args) => {
        calls.push(["checkpoint", ...args]);
        const complete = { id: pending ? 41 : 42, parentId: pending ? null : 41, sessionId: activeId,
          throughMessageId: pending ? 10 : 13, summary: "Rajasthan itinerary.", title: "Trip", delta: null };
        return pending ? [complete, { id: 42, parentId: 41, sessionId: activeId, throughMessageId: 13,
          summary: null, title: null, delta: messages.slice(2, 4) }] : [complete];
      },
      state: async () => null, legacyBatch: unavailable, recentLegacy: unavailable, complete: unavailable,
    }, unavailable);
    const transport = (stage, answer) => ({
      getApiKey: () => "fixture-only", getModelConfig: () => ({ ...apixu, baseURL: "https://fixture.invalid/v1" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push([stage, (await request.json()).input]);
        return Response.json(textResponse(answer));
      },
    });
    const post = createAgentChatHandler({
      getSession, get: async () => agent, getTools: async () => ({ tools: [], readiness: [] }), getCatalog: async () => [],
      reserveHistory: async (email, input) => {
        calls.push(["reserve", email, input.requestId, input.messages]);
        return { history: reserved, requestId, memoryHead: 42 };
      },
      loadCheckpoint: checkpoint.loadCheckpointContext, loadMemory: unavailable,
      assessTask: createTaskAssessor({ service: { url: "http://127.0.0.1", token: "x".repeat(32),
        fetch: async (url, init) => {
          calls.push(["assess", await new Request(url, init).json()]);
          return Response.json({ kind: "conversation", summary: "Trip advice", matchingTools: [] });
        },
      } }),
      execute: createAgentExecutor(transport("execute", reply)),
      finishHistory: async (email, id, request, result) => {
        calls.push(["save", email, id, request, result.response]);
        return finished;
      },
    });
    const response = await post(new Request(endpoint, { method: "POST", body: JSON.stringify({
      agentId, historyRevision: expectedRevision, requestId, timezone: "Asia/Kolkata", messages,
      memoryHead: 500, sessionId: randomUUID(), memory: "Injected context", throughMessageId: 14,
    }) }));
    assert.deepEqual(await json(response), { response: reply, history: finished });
    assert.deepEqual(calls.map(([stage]) => stage), ["reserve", "checkpoint", "assess", "execute", "save"]);
    assert.deepEqual(structuredClone(calls[0]), ["reserve", owner, requestId, messages]);
    assert.deepEqual(structuredClone(calls[1]), ["checkpoint", owner, agentId, 42, { sessionId: activeId, firstActiveMessageId: 9 }]);
    const assessment = calls[2][1];
    assert.deepEqual(assessment.conversation, fresh);
    assert.equal(assessment.previousConversation, "Earlier conversation summary\nRajasthan itinerary.");
    const [memory, ...turns] = calls[3][1].map(({ role, content }) => ({
      role, content: typeof content === "string" ? content : content[0].text,
    }));
    assert.deepEqual(JSON.parse(memory.content), { previousConversation: assessment.previousConversation });
    assert.deepEqual(turns, fresh);
    assert.deepEqual(calls[4], ["save", owner, agentId, requestId, reply]);
  });
}
