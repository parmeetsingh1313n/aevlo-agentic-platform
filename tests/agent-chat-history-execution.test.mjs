import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { parseChatHistorySnapshot, resolveConversationExecutionPreference } = loadModule("lib/agent-chat-history.ts");
const history = loadModule("db/agent-chat-history.ts");
const schema = loadModule("db/schema.ts");
const now = new Date("2030-01-10T12:00:00Z"), agentId = randomUUID(), email = "history-execution@example.invalid";
const plain = value => JSON.parse(JSON.stringify(value));
const message = (id, role, text = role === "user" ? "Check the supplied portal." : "Finished.", changes = {}) =>
  ({ id, role, text, example: false, createdAt: now.toISOString(), ...changes });
const snapshot = messages => ({ revision: randomUUID(), messages, pending: false, error: "", retryable: true });
const task = { mode: "playwright", summary: "Check the supplied portal.", scope: '{"version":1,"currentTaskInstructions":["Read attendance only."],"historicalContext":[]}' };
const source = { type: "routine", runId: randomUUID(), name: "Background result" };
const choice = { id: randomUUID(), summary: "Check the supplied portal.", options: [
  { id: "automatic", label: "Act automatically", description: "Use connected tools.", available: true },
  { id: "playwright", label: "Local Playwright", description: "Use the local browser.", available: true },
  { id: "browserbase", label: "Cloud Browserbase", description: "Use the cloud browser.", available: true },
] };

// Keep the real history transaction logic, substituting only its PostgreSQL
// storage boundary. No configured database, environment file or service runs.
function storage(changes = {}) {
  let row = { agentId, userEmail: email, revision: randomUUID(), messages: [], pendingRequestId: null, pendingStartedAt: null,
    lastRequestId: null, lastReply: null, lastReplyAt: null, editRoutineId: null, waitingForTools: null,
    error: "", retryable: true, updatedAt: now, ...changes };
  const query = resolve => {
    const result = { where: () => result, limit: () => result, for: () => result,
      then: (yes, no) => Promise.resolve().then(resolve).then(yes, no) };
    return result;
  };
  const database = {
    select: () => ({ from: table => query(() => table === schema.agentConfig ? [{ agentId }] : [structuredClone(row)]) }),
    insert: () => ({ values: () => ({ onConflictDoNothing: async () => undefined }) }),
    update: table => ({ set: patch => ({ where: () => ({ returning: async () => {
      assert.equal(table, schema.agentChatHistory); row = { ...row, ...structuredClone(patch) }; return [structuredClone(row)];
    } }) }) }),
    delete: () => ({ where: async () => undefined }),
    transaction: async run => run(database),
  };
  return { database, get row() { return structuredClone(row); } };
}

test("saved execution preference and pending task context survive restoration without authorizing display-only rows", () => {
  for (const mode of ["automatic", "playwright", "browserbase"]) {
    const value = snapshot([message(1, "user", "Check the portal.", { executionContext: { ...task, mode } }),
      message(2, "assistant", "Finished.", { executionPreference: mode })]);
    assert.deepEqual(plain(parseChatHistorySnapshot(value)), value);
  }
  for (const invalid of [
    [message(1, "user", "Question", { executionPreference: "playwright" })],
    [message(1, "user"), message(2, "assistant", "Reply", { executionContext: task })],
    [message(1, "user", "Question", { executionContext: { ...task, mode: "forged" } })],
    [message(1, "user"), message(2, "assistant", "Reply", { executionPreference: "forged" })],
    [message(1, "assistant", "Routine output", { source, executionPreference: "browserbase" })],
    [message(1, "assistant", "Routine output", { source, executionContext: task })],
  ]) assert.equal(parseChatHistorySnapshot(snapshot(invalid)), null);
});

test("conversation preference follows server-recorded selections through completion, follow-ups and interruptions", () => {
  assert.equal(typeof resolveConversationExecutionPreference, "function", "Saved history must expose a trusted preference resolver.");
  const messages = [message(1, "user"), message(2, "assistant", "Finished.", { executionPreference: "playwright" }),
    message(3, "user", "What did the portal show?"), message(4, "assistant", "Attendance was shown."), message(5, "user", "Check again.")];
  assert.equal(resolveConversationExecutionPreference(messages), "playwright");
  messages.push(message(6, "user", "Use cloud and continue.", { executionContext: { ...task, mode: "browserbase" } }));
  assert.equal(resolveConversationExecutionPreference(messages), "browserbase");
  messages.push(message(7, "assistant", "Finished.", { executionPreference: "automatic" }));
  assert.equal(resolveConversationExecutionPreference(messages), "automatic");
  assert.equal(resolveConversationExecutionPreference([]), null, "A cleared conversation forgets its method.");
});

test("legacy preference recovery trusts exact available chooser selections and server task metadata only", () => {
  assert.equal(typeof resolveConversationExecutionPreference, "function");
  const prefix = [message(1, "user"), message(2, "assistant", "Choose a method.", { executionChoice: choice })];
  const selected = message(3, "user", "Use local playwright for my previous task.");
  assert.equal(resolveConversationExecutionPreference([...prefix, selected, message(4, "assistant")]), "playwright");
  assert.equal(resolveConversationExecutionPreference([message(1, "user"), message(2, "assistant", "Waiting.", { executionTask: task })]), "playwright");
  for (const messages of [
    [selected], [message(1, "user", "Use Playwright."), message(2, "assistant", "I selected Browserbase.")],
    [...prefix, { ...selected, routineEditFeedback: {} }],
    [prefix[0], { ...prefix[1], executionChoice: { ...choice, options: choice.options.map(option => ({ ...option, available: false })) } }, selected],
    [message(1, "assistant", "Routine output", { source, executionPreference: "playwright", executionTask: task })],
    [message(1, "user", "Question", { executionPreference: "playwright" })],
    [message(1, "assistant", "Example", { example: true, executionPreference: "playwright" })],
  ]) assert.equal(resolveConversationExecutionPreference(messages), null);
});

test("completed execution replies persist their conversation mode separately from unfinished-task authority", async () => {
  const requestId = randomUUID();
  const fixture = storage({ pendingRequestId: requestId, pendingStartedAt: now, messages: [message(1, "user")] });
  const saved = await history.finishAgentChatTurn(email, agentId, requestId, { response: "Portal checked.", executionPreference: "browserbase" }, now, fixture.database);
  assert.equal(saved.messages.at(-1).executionPreference, "browserbase");
  assert.equal(saved.messages.at(-1).executionTask, undefined);
  assert.equal(fixture.row.lastReply.executionPreference, "browserbase");
});

test("execution recording fences pending dispatch and preserves the original scope without changing conversation revision", async () => {
  assert.equal(typeof history.recordAgentChatExecution, "function", "Dispatch must record its authoritative task before executing.");
  const requestId = randomUUID();
  const fixture = storage({ pendingRequestId: requestId, pendingStartedAt: now,
    messages: [message(1, "user"), message(2, "assistant", "Routine output", { source })] });
  const revision = fixture.row.revision;
  await history.recordAgentChatExecution(email, agentId, requestId, task, now, fixture.database);
  assert.deepEqual(plain(fixture.row.messages[0].executionContext), task);
  assert.equal(fixture.row.revision, revision);
  assert.equal(fixture.row.messages[1].executionContext, undefined);
  const before = plain(fixture.row);
  await assert.rejects(history.recordAgentChatExecution(email, agentId, randomUUID(), { ...task, mode: "browserbase" }, now, fixture.database), e => e instanceof history.ChatHistoryConflict);
  assert.deepEqual(plain(fixture.row), before, "A stopped or replaced request cannot record dispatch authority.");
});

test("steering a named stopped dispatch returns only its server-recorded task and prior conversation", async () => {
  const interruptedId = randomUUID();
  const fixture = storage({ pendingRequestId: interruptedId, pendingStartedAt: now, messages: [message(1, "user", "Check the portal.", { executionContext: task }),
    message(2, "assistant", "Routine result", { source })] });
  await history.failAgentChatTurn(email, agentId, interruptedId, "Stopped. Check its result before repeating.", false, now, fixture.database);
  assert.equal(fixture.row.lastRequestId, interruptedId, "An executor-aborted failure must retain the stopped request identity.");
  const revision = fixture.row.revision;
  const input = { agentId, timezone: "UTC", historyRevision: revision, requestId: randomUUID(), steeringRequestId: interruptedId,
    messages: [{ role: "user", content: "Check the portal." }, { role: "user", content: "Use cloud and continue my task." }] };
  const reserved = await history.reserveAgentChatTurn(email, input, now, fixture.database);
  assert.deepEqual(plain(reserved.steeringTask), task);
  assert.deepEqual(plain(reserved.steeringHistory), [message(1, "user", "Check the portal.", { executionContext: task })]);
  assert.equal(reserved.history.messages.at(-1).text, "Use cloud and continue my task.");
});

test("explicit cancellation retains the named dispatch context while fencing any later recording", async () => {
  const interruptedId = randomUUID();
  const fixture = storage({ pendingRequestId: interruptedId, pendingStartedAt: now,
    messages: [message(1, "user", "Check the portal.", { executionContext: task })] });
  const stopped = await history.cancelAgentChatTurn(email, agentId, interruptedId, now, fixture.database);
  await assert.rejects(history.recordAgentChatExecution(email, agentId, interruptedId, { ...task, mode: "browserbase" }, now, fixture.database), e => e instanceof history.ChatHistoryConflict);
  const reserved = await history.reserveAgentChatTurn(email, { agentId, timezone: "UTC", historyRevision: stopped.revision, requestId: randomUUID(), steeringRequestId: interruptedId,
    messages: [{ role: "user", content: "Check the portal." }, { role: "user", content: "Continue locally." }] }, now, fixture.database);
  assert.deepEqual(plain(reserved.steeringTask), task);
  assert.equal(reserved.history.messages[0].executionContext.mode, "playwright");
});

test("a just-completed named dispatch can be steered without carrying an older task scope into an unrecorded request", async () => {
  const completedId = randomUUID();
  const fixture = storage({ lastRequestId: completedId, lastReply: { response: "Finished." }, lastReplyAt: now,
    messages: [message(1, "user", "Earlier task.", { executionContext: task }), message(2, "assistant"),
      message(3, "user", "The current request."), message(4, "assistant", "Current result.")] });
  const reserved = await history.reserveAgentChatTurn(email, { agentId, timezone: "UTC", historyRevision: fixture.row.revision, requestId: randomUUID(), steeringRequestId: completedId,
    messages: [{ role: "user", content: "Earlier task." }, { role: "assistant", content: "Finished." },
      { role: "user", content: "The current request." }, { role: "assistant", content: "Current result." }, { role: "user", content: "Use cloud and continue." }] }, now, fixture.database);
  assert.equal(reserved.steeringTask, undefined, "Only the interrupted request's own recorded scope can be returned.");
  assert.equal(reserved.steeringHistory.at(-2).text, "The current request.");
});

test("steering rejects forged, active, edited and unrelated failed request identities before reserving", async () => {
  for (const changes of [
    { lastRequestId: randomUUID(), lastReply: { response: "Completed." }, lastReplyAt: now },
    { pendingRequestId: randomUUID(), pendingStartedAt: now, lastReply: { response: "Completed." }, lastReplyAt: now },
    { editRoutineId: randomUUID(), lastReply: { response: "Completed." }, lastReplyAt: now },
    { error: "Unconfirmed external action.", retryable: false },
    { error: "Stopped. Retry later.", retryable: true },
    { error: "Stopped. Check its result.", retryable: false, messages: [message(1, "user", "Check the portal.", { createdAt: "2030-01-10T11:29:59Z", executionContext: task })] },
    { error: "Stopped. Check its result.", retryable: false, messages: [message(1, "user", "Check the portal.", { createdAt: "2030-01-10T12:00:01Z", executionContext: task })] },
  ]) {
    const interruptedId = randomUUID();
    const fixture = storage({ lastRequestId: interruptedId, messages: [message(1, "user", "Check the portal.", { executionContext: task })], ...changes });
    const before = plain(fixture.row);
    await assert.rejects(history.reserveAgentChatTurn(email, { agentId, timezone: "UTC", historyRevision: fixture.row.revision, requestId: randomUUID(), steeringRequestId: interruptedId,
      messages: [{ role: "user", content: "Check the portal." }, { role: "user", content: "Use cloud and continue." }] }, now, fixture.database), e => e instanceof history.ChatHistoryConflict);
    assert.deepEqual(plain(fixture.row), before);
  }
});
