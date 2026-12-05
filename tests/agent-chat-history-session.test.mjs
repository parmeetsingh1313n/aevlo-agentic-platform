import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const revision = "22222222-2222-4222-8222-222222222222";
const nextRevision = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const message = (id, role, text, extra = {}) => ({ id, role, text, example: false, createdAt: new Date().toISOString(), ...extra });
const history = (messages = [], extra = {}) => ({ revision, messages, pending: false, error: "", retryable: true, ...extra });
const flush = async () => { await setImmediate(); await setImmediate(); };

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
  assert.match(session.getSnapshot().notice, /saved for three days/);
});
