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
  { id: "steel", label: "Cloud Steel", description: "Use the cloud browser.", available: true },
] };

// Keep the real history transaction logic, substituting only its PostgreSQL
// storage boundary. No configured database, environment file or service runs.
function storage(changes = {}) {
  const archive = [];
  const checkpoints = [];
  let row = { agentId, userEmail: email, revision: randomUUID(), sessionId: randomUUID(), memoryHead: null, messages: [], pendingRequestId: null, pendingStartedAt: null,
    lastRequestId: null, lastReply: null, lastReplyAt: null, editRoutineId: null, waitingForTools: null,
    error: "", retryable: true, updatedAt: now, ...changes };
  const query = resolve => {
    const result = { where: () => result, limit: () => result, for: () => result,
      then: (yes, no) => Promise.resolve().then(resolve).then(yes, no) };
    return result;
  };
  const database = {
    select: fields => ({ from: table => query(() => {
      if (table === schema.agentConfig) return [{ agentId }];
      if (table === schema.agentChatArchive) return [];
      if (table === schema.agentChatCheckpoints) {
        const head = checkpoints.find(item => item.id === row.memoryHead && item.sessionId === row.sessionId);
        return fields?.through && head ? [{ through: head.throughMessageId }] : [];
      }
      return [structuredClone(row)];
    }) }),
    insert: table => ({ values: values => {
      if (table === schema.agentChatArchive) { archive.push(...structuredClone(values)); return; }
      if (table === schema.agentChatCheckpoints) return { returning: async () => {
        const id = checkpoints.length + 1;
        checkpoints.push({ id, ...structuredClone(values) });
        return [{ id }];
      } };
      return { onConflictDoNothing: async () => undefined };
    } }),
    update: table => ({ set: patch => ({ where: () => ({ returning: async () => {
      assert.equal(table, schema.agentChatHistory); row = { ...row, ...structuredClone(patch) }; return [structuredClone(row)];
    } }) }) }),
    delete: () => ({ where: async () => undefined }),
    transaction: async run => run(database),
  };
  return { database, archive, checkpoints, get row() { return structuredClone(row); } };
}

test("older conversations and completed request receipts survive years without reissuing work", async () => {
  const requestId = randomUUID(), reply = { response: "Finished." }, messages = [message(1, "user"), message(2, "assistant")];
  const fixture = storage({ messages, lastRequestId: requestId, lastReplyAt: now, lastReply: reply });
  const later = new Date("2050-01-10T12:00:00Z");
  const current = await history.getAgentChatHistory(email, agentId, later, fixture.database);
  assert.equal(current.revision, fixture.row.revision);
  assert.deepEqual(plain(current.messages), messages);
  const duplicate = await history.reserveAgentChatTurn(email, { agentId, requestId, historyRevision: randomUUID() }, later, fixture.database);
  assert.deepEqual(plain(duplicate.replay), reply);
  assert.deepEqual(fixture.archive, []);
});

test("safe retries preserve the exact browser target, including an untargeted main chat", async () => {
  const local = { provider: "playwright", sessionId: "original" };
  const text = "Read the report on this page.";
  for (const saved of [local, undefined]) {
    const messages = [message(1, "user", text, saved ? { browserTarget: saved } : {}), message(2, "assistant", "Routine result", { source })];
    const fixture = storage({ messages, error: "Failed before dispatch." });
    const before = fixture.row;
    const reserve = browserTarget => history.reserveAgentChatTurn(email, { agentId, messages: [{ role: "user", content: text }],
      historyRevision: before.revision, requestId: randomUUID(), browserTarget }, now, fixture.database);
    for (const changed of saved ? [undefined, { ...local, provider: "steel" }, { ...local, sessionId: "replacement" }] : [local]) {
      await assert.rejects(reserve(changed), error => error instanceof history.ChatHistoryConflict);
      assert.deepEqual(fixture.row, before);
    }
    const result = await reserve(saved);
    assert.equal(result.history.pending, true);
    assert.deepEqual(plain(result.history.messages), messages);
  }
});

test("saved chat archives complete displaced turns, rejects edits, and archives the remainder on reset", async () => {
  const messages = Array.from({ length: 50 }, (_, index) => [message(2 * index + 1, "user", `Question ${index}`), message(2 * index + 2, "assistant", `Reply ${index}`)]).flat();
  const fixture = storage({ messages });
  const requestId = randomUUID(), historyRevision = fixture.row.revision;
  const remaining = messages.slice(2).map(({ role, text }) => ({ role, content: text }));
  const input = { agentId, requestId, historyRevision, messages: [...remaining, { role: "user", content: "One more question" }] };
  await assert.rejects(history.reserveAgentChatTurn(email, { ...input, messages: input.messages.slice(2) }, now, fixture.database), e => e.status === 409);
  assert.equal(fixture.archive.length, 0);
  const reserved = await history.reserveAgentChatTurn(email, input, now, fixture.database);
  assert.equal(reserved.history.messages.length, 99);
  assert.deepEqual(fixture.archive.map(m => m.content), ["Question 0", "Reply 0"]);
  const saved = await history.finishAgentChatTurn(email, agentId, requestId, { response: "Final answer" }, now, fixture.database);
  await assert.rejects(history.clearAgentChatHistory(email, agentId, historyRevision, now, fixture.database), e => e.status === 409);
  assert.equal(fixture.archive.length, 2);
  const cleared = await history.clearAgentChatHistory(email, agentId, saved.revision, now, fixture.database);
  assert.equal(cleared.messages.length, 0);
  assert.deepEqual(fixture.archive.map(m => m.content), [...messages.map(m => m.text), "One more question", "Final answer"]);
  assert.ok(fixture.archive.every(m => m.agentId === agentId && m.userEmail === email && m.contextEligible));
  assert.ok(fixture.archive.every(m => m.sessionId === saved.sessionId));
  assert.notEqual(saved.sessionId, cleared.sessionId);
  assert.deepEqual(fixture.checkpoints.map(item => item.throughMessageId), [2, 102]);
  assert.deepEqual(fixture.checkpoints[0].delta.map(item => item.content), ["Question 0", "Reply 0"]);
  assert.deepEqual(fixture.checkpoints[1].delta.map(item => item.content), [...remaining.map(item => item.content), "One more question", "Final answer"]);
  assert.equal(fixture.row.lastReply, null);
});

test("archived login prompts, automatic selections and routine results carry no execution authority", async () => {
  const browserLogin = { id: randomUUID(), origin: "https://example.org", siteLabel: "Portal", provider: "steel" };
  const messages = [message(1, "user", "Check the portal", { executionContext: task }), message(2, "assistant", "Select a method", { executionChoice: choice }),
    message(3, "user", "Local Playwright", { automatic: true }), message(4, "assistant", "Sign in", { browserLogin }), message(5, "assistant", "Routine result", { source })];
  const fixture = storage({ messages });
  await history.clearAgentChatHistory(email, agentId, fixture.row.revision, now, fixture.database);
  assert.deepEqual(fixture.archive.map(m => m.contextEligible), [true, false, false, false, false]);
  assert.ok(fixture.archive.every(m => !m.executionContext && !m.browserLogin && !m.executionChoice));
  assert.ok(!JSON.stringify(fixture.archive).includes(browserLogin.id));
  assert.doesNotMatch(JSON.stringify(fixture.checkpoints), /Local Playwright|Routine result|executionContext|browserLogin|executionChoice/);
  assert.equal(fixture.archive.at(-1).runId, source.runId);
});

for (const provider of ["firecrawl", "browserbase"]) test(`retired ${provider} choices cannot dispatch any of their old options`, async () => {
  const legacyChoice = { ...choice, options: choice.options.map(option => option.id === "steel" ? { ...option, id: provider, label: provider === "firecrawl" ? "Cloud Firecrawl" : "Cloud Browserbase" } : option) };
  const fixture = storage({ messages: [message(1, "user"), message(2, "assistant", "Old method choice", { executionChoice: legacyChoice })] });
  assert.equal(await history.getAgentExecutionChoice(email, agentId, legacyChoice.id, now, fixture.database), null);
  for (const mode of ["automatic", "playwright", provider])
    await assert.rejects(history.reserveAgentChatTurn(email, { agentId, messages: [], timezone: "UTC", executionChoiceId: legacyChoice.id, executionMode: mode,
      historyRevision: fixture.row.revision, requestId: randomUUID() }, now, fixture.database), error => error instanceof history.ExecutionChoiceUnavailable);
});

for (const provider of ["firecrawl", "browserbase"]) test(`saving a fresh reply preserves retired ${provider} metadata and original result text`, async () => {
  const requestId = randomUUID(), legacy = { mode: provider, summary: task.summary, scope: task.scope };
  const messages = [message(1, "user", "Original request", { executionContext: legacy }),
    message(2, "assistant", `Historical ${provider} report at https://portal.example.invalid`, { executionTask: legacy, executionPreference: provider }),
    message(3, "user", "Explain the saved report.")];
  const fixture = storage({ pendingRequestId: requestId, pendingStartedAt: now, messages });
  const saved = await history.finishAgentChatTurn(email, agentId, requestId, { response: "Report explained." }, now, fixture.database);
  assert.equal(saved.messages.length, 4);
  assert.deepEqual(plain(saved.messages[0].executionContext), { ...legacy, retired: true });
  assert.equal(saved.messages[1].text, messages[1].text);
  assert.equal(saved.messages[1].executionTask.retired, true);
  assert.equal(saved.messages[1].executionPreference, provider);
  assert.equal(fixture.row.messages.length, 4);
  assert.equal(fixture.row.messages[0].executionContext.mode, provider);
});

for (const provider of ["firecrawl", "browserbase"]) test(`retired ${provider} task context cannot be revived by steering its completed request`, async () => {
  const priorId = randomUUID(), originalTask = { ...task, mode: provider };
  const messages = [message(1, "user", "Read portal attendance only.", { executionContext: originalTask }),
    message(2, "assistant", "Historical result.", { executionPreference: provider })];
  const fixture = storage({ messages, lastRequestId: priorId, lastReply: { response: "Historical result." }, lastReplyAt: now });
  const before = fixture.row;
  await assert.rejects(history.reserveAgentChatTurn(email, { agentId, messages: [
    { role: "user", content: "Read portal attendance only." }, { role: "assistant", content: "Historical result." },
    { role: "user", content: "Switch to cloud and continue." },
  ], timezone: "UTC", historyRevision: before.revision, requestId: randomUUID(), steeringRequestId: priorId }, now, fixture.database),
  error => error instanceof history.ChatHistoryConflict);
  assert.deepEqual(fixture.row, before, "Retired instructions never reserve a new executable dispatch.");
});

for (const provider of ["firecrawl", "browserbase"]) test(`retired ${provider} failed execution cannot reserve an ordinary retry`, async () => {
  const messages = [message(1, "user", "Read portal attendance only.", { executionContext: { ...task, mode: provider } })];
  const fixture = storage({ messages, error: "The request failed safely.", retryable: true });
  const before = fixture.row;
  await assert.rejects(history.reserveAgentChatTurn(email, { agentId, messages: [{ role: "user", content: "Read portal attendance only." }],
    timezone: "UTC", historyRevision: before.revision, requestId: randomUUID() }, now, fixture.database),
  error => error instanceof history.ChatHistoryConflict);
  assert.deepEqual(fixture.row, before, "Old provider task context cannot reserve a new pending request.");
});

for (const provider of ["firecrawl", "browserbase"]) test(`retired ${provider} login acknowledgements cannot be retried as fresh execution`, async () => {
  const messages = [message(1, "user", "Read portal attendance only."),
    message(2, "assistant", "Sign in to continue.", { executionTask: { ...task, mode: provider } }),
    message(3, "user", "I have logged in.")];
  const fixture = storage({ messages, error: "The assessment failed safely.", retryable: true });
  const before = fixture.row;
  await assert.rejects(history.reserveAgentChatTurn(email, { agentId, messages: messages.map(({ role, text }) => ({ role, content: text })),
    timezone: "UTC", historyRevision: before.revision, requestId: randomUUID() }, now, fixture.database),
  error => error instanceof history.ChatHistoryConflict);
  assert.deepEqual(fixture.row, before);
});

for (const provider of ["firecrawl", "browserbase"]) test(`retired ${provider} paused task cannot reserve a tool continuation`, async () => {
  const continuationId = randomUUID();
  const suggestions = [{ slug: "gmail", reason: "Read the relevant account email.", name: "Gmail", description: "Email integration." }];
  const messages = [message(1, "user", "Read portal attendance only."),
    message(2, "assistant", "Connect the required integration.", { executionTask: { ...task, mode: provider }, suggestedTools: suggestions })];
  const fixture = storage({ messages, waitingForTools: { id: continuationId, requiredTools: ["gmail"] } });
  const before = fixture.row;
  await assert.rejects(history.reserveAgentChatTurn(email, { agentId, messages: [], continuationId,
    timezone: "UTC", historyRevision: before.revision, requestId: randomUUID() }, now, fixture.database),
  error => error instanceof history.ChatHistoryConflict);
  assert.deepEqual(fixture.row, before);
});

for (const provider of ["firecrawl", "browserbase"]) test(`a fresh task appended after retired ${provider} history can still be retried`, async () => {
  const messages = [message(1, "user", "Read old attendance."),
    message(2, "assistant", "Historical result.", { executionTask: { ...task, mode: provider } }),
    message(3, "user", "Open https://new.example.invalid and read its current public homepage.")];
  const fixture = storage({ messages, error: "The new request failed safely.", retryable: true });
  const requestId = randomUUID();
  const result = await history.reserveAgentChatTurn(email, { agentId, messages: messages.map(({ role, text }) => ({ role, content: text })),
    timezone: "UTC", historyRevision: fixture.row.revision, requestId }, now, fixture.database);
  assert.equal(result.requestId, requestId);
  assert.equal(fixture.row.pendingRequestId, requestId);
  assert.equal(fixture.row.messages.length, 3);
});

test("saved execution preference and pending task context survive restoration without authorizing display-only rows", () => {
  for (const mode of ["automatic", "playwright", "steel"]) {
    const value = snapshot([message(1, "user", "Check the portal.", { executionContext: { ...task, mode } }),
      message(2, "assistant", "Finished.", { executionPreference: mode })]);
    assert.deepEqual(plain(parseChatHistorySnapshot(value)), value);
  }
  for (const invalid of [
    [message(1, "user", "Question", { executionPreference: "playwright" })],
    [message(1, "user"), message(2, "assistant", "Reply", { executionContext: task })],
    [message(1, "user", "Question", { executionContext: { ...task, mode: "forged" } })],
    [message(1, "user"), message(2, "assistant", "Reply", { executionPreference: "forged" })],
    [message(1, "assistant", "Routine output", { source, executionPreference: "steel" })],
    [message(1, "assistant", "Routine output", { source, executionContext: task })],
  ]) assert.equal(parseChatHistorySnapshot(snapshot(invalid)), null);
});

test("conversation preference follows server-recorded selections through completion, follow-ups and interruptions", () => {
  assert.equal(typeof resolveConversationExecutionPreference, "function", "Saved history must expose a trusted preference resolver.");
  const messages = [message(1, "user"), message(2, "assistant", "Finished.", { executionPreference: "playwright" }),
    message(3, "user", "What did the portal show?"), message(4, "assistant", "Attendance was shown."), message(5, "user", "Check again.")];
  assert.equal(resolveConversationExecutionPreference(messages), "playwright");
  messages.push(message(6, "user", "Use cloud and continue.", { executionContext: { ...task, mode: "steel" } }));
  assert.equal(resolveConversationExecutionPreference(messages), "steel");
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
    [selected], [message(1, "user", "Use Playwright."), message(2, "assistant", "I selected Steel.")],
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
  const saved = await history.finishAgentChatTurn(email, agentId, requestId, { response: "Portal checked.", executionPreference: "steel" }, now, fixture.database);
  assert.equal(saved.messages.at(-1).executionPreference, "steel");
  assert.equal(saved.messages.at(-1).executionTask, undefined);
  assert.equal(fixture.row.lastReply.executionPreference, "steel");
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
  await assert.rejects(history.recordAgentChatExecution(email, agentId, randomUUID(), { ...task, mode: "steel" }, now, fixture.database), e => e instanceof history.ChatHistoryConflict);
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
  await assert.rejects(history.recordAgentChatExecution(email, agentId, interruptedId, { ...task, mode: "steel" }, now, fixture.database), e => e instanceof history.ChatHistoryConflict);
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
