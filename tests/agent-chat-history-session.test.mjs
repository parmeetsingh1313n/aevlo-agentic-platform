import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { splitChatMessages } = loadModule("lib/agent-chat-history.ts");
const { createExecutionScope, ExecutionScopeError } = loadModule("lib/agent-execution-scope.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const revision = "22222222-2222-4222-8222-222222222222";
const nextRevision = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const message = (id, role, text, extra = {}) => ({ id, role, text, example: false, createdAt: new Date().toISOString(), ...extra });
const history = (messages = [], extra = {}) => ({ revision, messages, pending: false, error: "", retryable: true, ...extra });
const flush = async () => { await setImmediate(); await setImmediate(); };

test("a saved retry uses the original document selection and the next prompt starts clean", async () => {
  const documentIds = [runId];
  const text = "/docs Summarize this document";
  const first = message(1, "user", text, { documentIds });
  const calls = [];
  const session = createAgentChatSession(agentId, async (url, options) => {
    if (!options?.body) return Response.json({ history: history([first], { error: "Please retry" }) });
    calls.push(JSON.parse(options.body));
    return Response.json({ history: history([first, message(2, "assistant", "Summary")], { revision: nextRevision }) });
  }, true);
  await session.loadHistory();
  assert.ok(session.retry());
  await flush();
  assert.deepEqual(calls[0].documentIds, documentIds);
  assert.ok(session.send("New task"));
  await flush();
  assert.equal(calls[1].documentIds, undefined);
});

test("session selection fences a delayed history poll and prevents overlapping writes", async () => {
  const poll = Promise.withResolvers(), change = Promise.withResolvers();
  const prior = history([], { sessionId: revision });
  const next = history([], { revision: nextRevision, sessionId: runId });
  let calls = 0;
  const session = createAgentChatSession(agentId, async (_url, options) => {
    calls++;
    if (calls === 1) return Response.json({ history: prior });
    if (calls === 2) return poll.promise;
    assert.equal(options.method, "PATCH");
    assert.deepEqual(JSON.parse(options.body), { agentId, expectedRevision: revision, resumeSessionId: runId });
    return change.promise;
  }, true);
  await session.loadHistory();
  const oldRead = session.loadHistory(true);
  const switchRequest = session.switchSession(runId);
  assert.equal(session.getSnapshot().historyLoading, true);
  assert.equal(await session.switchSession(runId), false);
  assert.equal(await session.newSession(), false);
  assert.equal(session.send("Wait until the correct session loads."), false);
  change.resolve(Response.json({ history: next }));
  assert.equal(await switchRequest, true);
  poll.resolve(Response.json({ history: prior }));
  assert.equal(await oldRead, false);
  assert.equal(session.getSnapshot().sessionId, runId);
  assert.equal(session.getSnapshot().revision, nextRevision);
  assert.equal(session.getSnapshot().historyLoading, false);
  assert.equal(calls, 3);
});

test("persistent session blocks dispatch until owned history finishes loading", async () => {
  let resolve;
  const requests = [];
  const session = createAgentChatSession(agentId, (url, options) => {
    requests.push({ url, options });
    return new Promise((done) => { resolve = done; });
  }, true);
  assert.equal(session.getSnapshot().example, false);
  assert.equal(session.send("Before loading"), false);
  const loading = session.loadHistory();
  assert.equal(session.send("While loading"), false);
  resolve(Response.json({ history: history() }));
  assert.equal(await loading, true);
  assert.equal(session.getSnapshot().historyLoading, false);
  assert.equal(requests.length, 1);
});

test("reopening restores guided display metadata without sending a model request", async () => {
  const interaction = { id: "question-round", questions: [{ id: "destination", prompt: "Where should it go?", mode: "single", options: [], inputType: "email" }] };
  const saved = history([message(1, "user", "Help draft an email"), message(2, "assistant", "Choose the recipient.", { interaction })]);
  const requests = [];
  const session = createAgentChatSession(agentId, async (url) => { requests.push(url); return Response.json({ history: saved }); }, true);
  await session.loadHistory();
  assert.equal(session.getSnapshot().messages[1].interaction.questions[0].inputType, "email");
  assert.equal(session.getSnapshot().messages[0].text, "Help draft an email");
  assert.equal(requests.length, 1);
  assert.match(requests[0], /\/chat\/history\?/);
});

test("routine results restore as standalone display entries and stay outside model turns", async () => {
  const saved = history([message(1, "user", "Hi"), message(2, "assistant", "Hello"),
    message(3, "assistant", "Posted the summary to Slack.", { source: { type: "routine", runId, name: "Daily brief" } })]);
  let posted;
  const session = createAgentChatSession(agentId, async (url, options) => {
    if (!options?.method) return Response.json({ history: saved });
    posted = JSON.parse(options.body);
    return Response.json({ response: "Ready", history: history([...saved.messages, message(4, "user", "Next task"), message(5, "assistant", "Ready")], { revision: nextRevision }) });
  }, true);
  await session.loadHistory();
  assert.equal(session.send("Next task"), true);
  await flush();
  assert.deepEqual(posted.messages.map((m) => m.content), ["Hi", "Hello", "Next task"]);
  assert.equal(posted.historyRevision, revision);
  assert.match(posted.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(session.getSnapshot().messages.filter((m) => m.source).length, 1);
  assert.equal(session.getSnapshot().pending, false);
});

test("saved-history conflict restores latest history, recovers only the manual draft and does not redispatch", async () => {
  const requests = [];
  const session = createAgentChatSession(agentId, async (url, options) => {
    requests.push({ url, options });
    return options?.method
      ? Response.json({ code: "CHAT_HISTORY_CONFLICT", error: "Changed", history: history([message(1, "user", "Other tab"), message(2, "assistant", "Other reply")], { revision: nextRevision }) }, { status: 409 })
      : Response.json({ history: history() });
  }, true);
  await session.loadHistory();
  assert.equal(session.send("My unsent task"), true);
  await flush();
  assert.equal(session.getSnapshot().messages[0].text, "Other tab");
  assert.equal(session.getSnapshot().recoveredDraft, "My unsent task");
  assert.match(session.getSnapshot().notice, /not sent/);
  assert.match(session.getSnapshot().syncNotice, /saved conversation changed/i);
  assert.doesNotMatch(session.getSnapshot().syncNotice, /another tab/i);
  assert.equal(requests.filter(({ options }) => options?.method === "POST").length, 1);
  session.consumeRecoveredDraft();
  assert.equal(session.getSnapshot().recoveredDraft, "");
});

test("history conflicts recover each draft in its own composer, including same-ID browsers", async () => {
  const local = { provider: "playwright", sessionId: "original" };
  const cloud = { provider: "steel", sessionId: "original" };
  const session = createAgentChatSession(agentId, async (_url, options) => {
    if (options?.method === "DELETE") return Response.json({ history: history([], { revision: nextRevision }) });
    return options?.method === "POST"
      ? Response.json({ code: "CHAT_HISTORY_CONFLICT", history: history() }, { status: 409 })
      : Response.json({ history: history() });
  }, true);
  await session.loadHistory();
  for (const [text, target] of [["Main draft"], ["Local draft", local], ["Cloud draft", cloud]]) {
    assert.equal(session.send(text, target), true);
    await flush();
  }
  const before = session.getSnapshot();
  assert.equal(before.recoveredDraft, "Main draft");
  assert.equal(before.recoveredBrowserDrafts["playwright:original"], "Local draft");
  assert.equal(before.recoveredBrowserDrafts["steel:original"], "Cloud draft");
  session.consumeRecoveredDraft({ ...local, sessionId: "replacement" });
  assert.equal(before, session.getSnapshot());
  session.consumeRecoveredDraft(cloud);
  assert.equal(session.getSnapshot().recoveredBrowserDrafts["steel:original"], undefined);
  assert.equal(before.recoveredBrowserDrafts["steel:original"], "Cloud draft");
  assert.equal(session.getSnapshot().recoveredDraft, "Main draft");
  session.consumeRecoveredDraft();
  assert.equal(session.getSnapshot().recoveredDraft, "");
  assert.equal(session.getSnapshot().recoveredBrowserDrafts["playwright:original"], "Local draft");
  session.clear();
  await flush();
  assert.equal(Object.keys(session.getSnapshot().recoveredBrowserDrafts).length, 0);
});

test("an unconfirmed Stop keeps an unsent browser correction with its original session", async () => {
  const target = { provider: "playwright", sessionId: "local-1" };
  const saved = history([message(1, "user", "Read the page.", { browserTarget: target })], { pending: true, pendingRequestId: runId });
  const posts = [];
  const session = createAgentChatSession(agentId, async (_url, options) => {
    if (!options?.method) return Response.json({ history: saved });
    posts.push(JSON.parse(options.body));
    return Response.json({ cancelled: true, stopped: false, history: saved });
  }, true);
  await session.loadHistory();
  assert.equal(session.send("Read the second page instead.", target), true);
  await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].cancelRequestId, runId);
  assert.equal(session.getSnapshot().pending, true);
  assert.equal(session.getSnapshot().recoveredDraft, "");
  assert.equal(session.getSnapshot().recoveredBrowserDrafts["playwright:local-1"], "Read the second page instead.");
});

test("an owned sign-in continuation and its retry stay bound to the original browser", async () => {
  const browserTarget = { provider: "steel", sessionId: "cloud-1" };
  const browserLogin = { ...browserTarget, id: runId, origin: "https://example.org", siteLabel: "Portal" };
  const messages = [message(1, "user", "Read the report."), message(2, "assistant", "Sign in.", { browserLogin })];
  const posts = [];
  const session = createAgentChatSession(agentId, async (_url, options) => {
    if (!options?.method) return Response.json({ history: history(messages) });
    const request = JSON.parse(options.body);
    posts.push(request);
    const user = message(3, "user", request.messages.at(-1).content, { browserTarget: request.browserTarget });
    return Response.json({ history: history([...messages, user], { revision: nextRevision, error: "Try again." }) }, { status: 503 });
  }, true);
  await session.loadHistory();
  assert.equal(session.continueBrowserLogin(runId), true);
  await flush();
  assert.deepEqual(posts[0].browserTarget, browserTarget);
  assert.equal(session.retry(), true);
  await flush();
  assert.deepEqual(posts[1].browserTarget, browserTarget);
  assert.equal(posts[1].historyRevision, nextRevision);
});

test("a continuation history conflict never recovers its synthetic status as a draft or redispatches", async () => {
  const suggestions = [{ slug: "gmail", name: "Gmail", description: "Use the connected account", reason: "Complete the requested task." }];
  const continuation = { id: runId, requiredTools: ["gmail"] };
  const messages = [message(1, "user", "Send my project summary to my mentor."),
    message(2, "assistant", "Connect Gmail to continue.", { suggestedTools: suggestions })];
  const saved = history(messages, { waitingForTools: continuation });
  const latest = history([...messages, message(3, "assistant", "This routine occurrence was missed.",
    { source: { type: "routine", runId: agentId, name: "Mentor Progress Mail" } })], { revision: nextRevision, waitingForTools: continuation });
  const requests = [];
  const session = createAgentChatSession(agentId, async (url, options) => {
    requests.push({ url, options });
    return options?.method === "POST"
      ? Response.json({ code: "CHAT_HISTORY_CONFLICT", error: "Changed", history: latest }, { status: 409 })
      : Response.json({ history: requests.length === 1 ? saved : latest });
  }, true);
  const verifiedTools = { state: { tools: [{ slug: "gmail", name: "gmail", description: "", category: "Communication",
    isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE" }], configured: true, connectionError: "" },
    loading: false, busy: null, error: "", authorization: null };
  await session.loadHistory();
  assert.equal(session.resumeWaiting(verifiedTools), true);
  const posted = JSON.parse(requests[1].options.body);
  assert.equal(posted.continuationId, runId);
  assert.equal(posted.historyRevision, revision);
  assert.equal(Object.hasOwn(posted, "messages"), false);
  await flush();
  assert.equal(session.getSnapshot().recoveredDraft, "");
  assert.equal(session.getSnapshot().messages.filter((m) => m.automatic).length, 0);
  assert.match(session.getSnapshot().syncNotice, /saved conversation changed/i);
  assert.match(session.getSnapshot().syncNotice, /not started/i);
  assert.doesNotMatch(session.getSnapshot().syncNotice, /another tab|resend your draft/i);
  assert.equal(session.resumeWaiting(verifiedTools), false);
  await session.loadHistory(true);
  assert.equal(session.getSnapshot().recoveredDraft, "");
  assert.equal(session.resumeWaiting(verifiedTools), false);
  assert.equal(requests.filter(({ options }) => options?.method === "POST").length, 1);
});

test("history-load failure blocks sending and successful reload recovers", async () => {
  let fail = true, calls = 0;
  const session = createAgentChatSession(agentId, async () => { calls++; return fail ? Response.json({ error: "Unavailable" }, { status: 503 }) : Response.json({ history: history() }); }, true);
  assert.equal(await session.loadHistory(), false);
  assert.equal(session.send("Keep old history safe"), false);
  assert.match(session.getSnapshot().historyError, /Reload history/);
  fail = false;
  assert.equal(await session.loadHistory(), true);
  assert.equal(session.getSnapshot().historyError, "");
  assert.equal(calls, 2);
});

test("pending request restores without redispatch and later polling restores its completion", async () => {
  let saved = history([message(1, "user", "Do this once")], { pending: true });
  let calls = 0;
  const session = createAgentChatSession(agentId, async () => { calls++; return Response.json({ history: saved }); }, true);
  await session.loadHistory();
  assert.equal(session.getSnapshot().pending, true);
  assert.equal(session.send("Duplicate"), false);
  saved = history([...saved.messages, message(2, "assistant", "Done once")], { revision: nextRevision });
  await session.loadHistory(true);
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(session.getSnapshot().messages[1].text, "Done once");
  assert.equal(calls, 2);
});

test("new conversation sends its expected revision and restores the server tombstone", async () => {
  let cleared;
  const session = createAgentChatSession(agentId, async (url, options) => {
    if (options?.method === "DELETE") { cleared = JSON.parse(options.body); return Response.json({ history: history([], { revision: nextRevision }) }); }
    return Response.json({ history: history([message(1, "user", "Earlier"), message(2, "assistant", "Earlier reply")]) });
  }, true);
  await session.loadHistory();
  session.clear();
  assert.equal(session.getSnapshot().historyLoading, true);
  await flush();
  assert.deepEqual(cleared, { agentId, expectedRevision: revision });
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.getSnapshot().example, false);
  assert.match(session.getSnapshot().notice, /available as context and in History/);
});

test("a saved chat can continue past the count or length limit, with room for the next assistant response", async () => {
  for (const length of [1, 14000]) {
    const count = length === 1 ? 50 : 4;
    const messages = Array.from({ length: count }, (_, i) => [
      message(2 * i + 1, "user", `Question ${i}`), message(2 * i + 2, "assistant", "x".repeat(length)),
    ]).flat();
    let posted;
    const session = createAgentChatSession(agentId, async (url, options) => {
      if (!options?.method) return Response.json({ history: history(messages) });
      posted = JSON.parse(options.body);
      const saved = [...messages.slice(2), message(count * 2 + 1, "user", "Keep going"), message(count * 2 + 2, "assistant", "Done")];
      return Response.json({ history: history(saved, { revision: nextRevision }) });
    }, true);
    await session.loadHistory();
    assert.equal(session.send("Keep going"), true);
    await flush();
    assert.equal(posted.messages.length, count * 2 - 1);
    assert.equal(posted.messages[0].content, "Question 1");
    assert.equal(posted.messages.at(-1).content, "Keep going");
    assert.equal(session.getSnapshot().capacityReached, false);
    assert.equal(session.getSnapshot().messages.at(-1).text, "Done");
  }
});

test("a new task rolls over older user instructions by their serialized size without splitting a turn", async () => {
  for (const text of ["x".repeat(4000), '"'.repeat(2000)]) {
    const turns = Array.from({ length: 4 }, (_, i) => [
      message(2 * i + 1, "user", text), message(2 * i + 2, "assistant", `Reply ${i}`),
    ]).flat();
    const current = "Read only the latest report.";
    const { active, archived } = splitChatMessages([...turns, message(9, "user", current)], true);
    assert.deepEqual(Array.from(archived), turns.slice(0, 2));
    const scope = JSON.parse(createExecutionScope(active.filter(m => m.role === "user").map(m => m.text)));
    assert.deepEqual(scope.currentTaskInstructions, [current]);
    assert.deepEqual(scope.historicalContext, [text, text, text]);
    let posted;
    const session = createAgentChatSession(agentId, async (_url, options) => {
      if (!options?.method) return Response.json({ history: history(turns) });
      posted = JSON.parse(options.body);
      return Response.json({ history: history([...active, message(10, "assistant", "Done")], { revision: nextRevision }) });
    }, true);
    await session.loadHistory();
    assert.equal(session.send(current), true);
    await flush();
    assert.deepEqual(posted.messages.map(m => m.content), Array.from(active, m => m.text));
  }
});

test("synthetic user rows do not force execution-scope rollover", () => {
  const older = message(1, "user", "O".repeat(4500));
  const olderReply = message(2, "assistant", "Earlier response");
  const automatic = message(3, "user", "A".repeat(4500), { automatic: true });
  const automaticReply = message(4, "assistant", "Automatic continuation");
  const editFeedback = message(5, "user", "E".repeat(4500), { routineEditFeedback: { kind: "change", text: "E".repeat(4500) } });
  const editReply = message(6, "assistant", "Draft updated");
  const current = message(7, "user", "C".repeat(4500));
  const { active, archived } = splitChatMessages([older, olderReply, automatic, automaticReply, editFeedback, editReply, current], true);
  assert.equal(archived.length, 0);
  assert.equal(active.length, 7);
  assert.equal(JSON.parse(createExecutionScope(active.filter(m => m.role === "user" && !m.automatic && !m.routineEditFeedback).map(m => m.text))).historicalContext[0], older.text);
});

test("the current instruction remains intact even if its escaped form exceeds the execution scope", () => {
  const text = "\u0001".repeat(3500);
  const latest = message(3, "user", text);
  const { active, archived } = splitChatMessages([message(1, "user", "Old"), message(2, "assistant", "Reply"), latest], true);
  assert.deepEqual(Array.from(active), [latest]);
  assert.equal(archived.length, 2);
  assert.throws(() => createExecutionScope([active[0].text]), ExecutionScopeError);
});
