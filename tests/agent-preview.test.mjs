import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createAgentPreview, agentPreviewReducer } = loadModule(
  "lib/agent-preview.ts",
);
const { validTimezone } = loadModule("lib/agent-routine.ts");

test("invalid and paused sends do nothing; sending replaces examples and awaits a real response", () => {
  const state = createAgentPreview();
  for (const text of ["  ", "a".repeat(4001)])
    assert.equal(agentPreviewReducer(state, { type: "send", text }), state);
  const paused = agentPreviewReducer(state, { type: "toggle" });
  assert.equal(
    agentPreviewReducer(paused, { type: "send", text: "Hello" }),
    paused,
  );
  const sent = agentPreviewReducer(state, {
    type: "send",
    text: "  Hello\nworld  ",
  });
  assert.equal(sent.example, false);
  assert.equal(sent.pending, true);
  assert.equal(sent.messages.length, 1);
  assert.equal(sent.messages[0].role, "user");
  assert.equal(sent.messages[0].text, "Hello\nworld");
  assert.equal(sent.messages[0].example, false);
  assert.match(sent.notice, /thinking/i);
  assert.equal(agentPreviewReducer(sent, { type: "send", text: "Duplicate" }), sent);
  const received = agentPreviewReducer(sent, { type: "reply", text: "The actual reply" });
  assert.equal(received.pending, false);
  assert.equal(received.messages[1].role, "assistant");
  assert.equal(received.messages[1].text, "The actual reply");
});

test("the message cap reserves an assistant slot and the character cap reserves response space", () => {
  let state = agentPreviewReducer(createAgentPreview(), { type: "clear" });
  for (let i = 0; i < 50; i++) {
    state = agentPreviewReducer(state, { type: "send", text: `Message ${i}` });
    state = agentPreviewReducer(state, { type: "reply", text: `Reply ${i}` });
  }
  const full = agentPreviewReducer(state, { type: "send", text: "Overflow" });
  assert.equal(full.messages.length, 100);
  assert.equal(full.pending, false);
  assert.equal(full.capacityReached, true);
  assert.match(full.notice, /full/);
  let long = agentPreviewReducer(createAgentPreview(), { type: "clear" });
  for (let i = 0; i < 3; i++) {
    long = agentPreviewReducer(long, { type: "send", text: "u".repeat(4000) });
    long = agentPreviewReducer(long, { type: "reply", text: "a".repeat(16000) });
  }
  const bounded = agentPreviewReducer(long, { type: "send", text: "More" });
  assert.equal(bounded.messages.length, 6);
  assert.equal(bounded.pending, false);
  assert.match(bounded.notice, /full/);
});

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const agentId = "2f1c9d3e-8b47-4a51-9f0c-1d2e3f4a5b6c";
function deferredFetch({ autoStop = true } = {}) {
  const requests = [];
  const fetcher = (url, init) => new Promise((resolve, reject) => {
    requests.push({ url, init, resolve, reject });
    if (autoStop && JSON.parse(init.body).cancelRequestId) resolve(Response.json({ cancelled: true, stopped: true }));
  });
  return { fetcher, requests };
}
function reply(request, body, status = 200) { request.resolve(Response.json(body, { status })); }
function taskBody(request) {
  const { requestId, ...body } = JSON.parse(request.init.body);
  assert.match(requestId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  return body;
}
function assertFreshRetry(first, retry) {
  assert.deepEqual(taskBody(retry), taskBody(first));
  assert.notEqual(JSON.parse(retry.init.body).requestId, JSON.parse(first.init.body).requestId);
}

test("editing carries only a selected saved identity and clearing removes it from later chat", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  const routineId = "72f67639-88b3-4dc9-96bf-25c57243e163";
  assert.equal(session.editRoutine(routineId), true);
  assert.equal(JSON.parse(requests[0].init.body).editRoutineId, routineId);
  reply(requests[0], { response: "What would you like to change?" });
  await setImmediate();
  assert.equal(session.getSnapshot().editRoutineId, routineId);
  session.send("Change the time to 9 am.");
  assert.equal(JSON.parse(requests[1].init.body).editRoutineId, routineId);
  session.clear();
  assert.equal(requests[1].init.signal.aborted, true);
  assert.equal(session.getSnapshot().stopping, true);
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.ok(JSON.parse(requests[2].init.body).cancelRequestId);
  session.send("A separate task.");
  assert.equal(JSON.parse(requests[3].init.body).editRoutineId, undefined);
  reply(requests[1], { response: "A stale edit draft." });
  reply(requests[3], { response: "The separate answer." });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.at(-1).text, "The separate answer.");
  assert.equal(session.getSnapshot().editRoutineId, undefined);
  session.toggle();
  assert.equal(session.editRoutine(routineId), false);
});

test("ending a confirmed routine edit preserves chat and removes the update target from the next request", async () => {
  const { fetcher, requests } = deferredFetch(); const session = createAgentChatSession(agentId, fetcher);
  const routineId = "72f67639-88b3-4dc9-96bf-25c57243e163";
  session.editRoutine(routineId);
  assert.equal(session.exitRoutineEdit(), false, "A pending edit reply cannot silently change request context.");
  reply(requests[0], { response: "Review the saved routine." }); await setImmediate();
  const count = session.getSnapshot().messages.length;
  assert.equal(session.exitRoutineEdit(), true);
  assert.equal(session.getSnapshot().messages.length, count);
  session.send("Prepare another routine.");
  assert.equal(JSON.parse(requests[1].init.body).editRoutineId, undefined);
  session.cancel();
});

const interaction = {
  id: "scope-fixture",
  questions: [{
    id: "audience", prompt: "Who will read this?", mode: "single",
    options: [{ id: "team", label: "My team" }, { id: "customer", label: "A customer" }],
  }],
};
const routine = {
  id: "draft-fixture", name: "Morning brief", goal: "Review team updates.", instructions: "Read the updates and prepare a short brief.",
  schedule: { frequency: "weekly", startDate: "2026-11-30", time: "08:00", timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], monthDay: null },
  tools: [{ slug: "slack", name: "Slack", description: "Work with messages and channels", reason: "Read team updates." }],
};

test("routine drafts and tool suggestions stay in readable outbound history and clear with the conversation", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Prepare a weekday brief");
  reply(requests[0], { response: "Here is a routine draft.", routine });
  await setImmediate();
  assert.equal(session.getSnapshot().messages[1].routine.id, routine.id);
  session.send("Which integration is needed?");
  const history = JSON.parse(requests[1].init.body).messages[1].content;
  for (const text of ["not saved or scheduled", "Morning brief", "Review team updates.", "Read the updates", "08:00", "Asia/Kolkata", "Monday", "Slack"]) assert.ok(history.includes(text));
  assert.doesNotMatch(history, /draft-fixture/);
  reply(requests[1], { response: "Enable Slack to grant this agent access.", suggestedTools: routine.tools });
  await setImmediate();
  session.send("Explain the access requirements");
  assert.match(JSON.parse(requests[2].init.body).messages[3].content, /connection status must be checked/);
  assert.match(JSON.parse(requests[2].init.body).messages[3].content, /Slack: Read team updates/);
  session.clear();
  reply(requests[2], { response: "A stale draft.", routine });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 0);
});

test("invalid or conflicting draft metadata cannot create actionable cards or offer an uncertain replay", async () => {
  const bodies = [
    { routine: { ...routine, schedule: { ...routine.schedule, startDate: "2026-02-30" } } },
    { routine: { ...routine, isActive: true } },
    { suggestedTools: [{ ...routine.tools[0], connected: true }] },
    { interaction, routine },
    { interaction, suggestedTools: routine.tools },
  ];
  for (const body of bodies) {
    const { fetcher, requests } = deferredFetch();
    const session = createAgentChatSession(agentId, fetcher);
    session.send("Plan recurring work");
    reply(requests[0], { response: "Review this proposal.", ...body });
    await setImmediate();
    assert.equal(session.getSnapshot().messages.length, 1);
    assert.ok(session.getSnapshot().error);
    assert.equal(session.getSnapshot().retryable, false);
    assert.equal(session.retry(), false);
  }
});

test("lost and malformed routine edit replies preserve the edit target and retry the same turn", async () => {
  const routineId = "72f67639-88b3-4dc9-96bf-25c57243e163";
  for (const failure of ["network", "html", "empty", "metadata"]) {
    const { fetcher, requests } = deferredFetch();
    const session = createAgentChatSession(agentId, fetcher);
    session.editRoutine(routineId);
    if (failure === "network") requests[0].reject(new TypeError("Connection lost"));
    else if (failure === "html") requests[0].resolve(new Response("<html>Unavailable</html>", { status: 502 }));
    else reply(requests[0], failure === "empty" ? { response: null } : { response: "Choose changes.", interaction: { id: "invalid", questions: [] } });
    await setImmediate();
    const failed = session.getSnapshot();
    assert.equal(failed.editRoutineId, routineId);
    assert.equal(failed.messages.length, 1);
    assert.equal(failed.retryable, true);
    assert.match(failed.error, /routine edit reply.*Retry/);
    assert.doesNotMatch(failed.error, /connected service|start a new conversation/i);
    assert.equal(session.retry(), true);
    assert.equal(session.retry(), false);
    assertFreshRetry(requests[0], requests[1]);
    reply(requests[1], { response: "Choose the changes.", interaction });
    await setImmediate();
    assert.equal(session.getSnapshot().messages.length, 2);
    assert.equal(session.getSnapshot().error, "");
    session.cancel();
  }
});

test("a stopped routine edit retains its inline answer and edit target for a fresh correction", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  const routineId = "72f67639-88b3-4dc9-96bf-25c57243e163";
  session.editRoutine(routineId);
  reply(requests[0], { response: "What would you like to change?", interaction });
  await setImmediate();
  session.send("Change only the name to Garvit.");
  const stopped = session.stop();
  assert.equal(requests[1].init.signal.aborted, true);
  assert.equal(await stopped, true);
  assert.equal(session.getSnapshot().retryable, false);
  assert.match(session.getSnapshot().error, /Stopped/);
  assert.equal(session.getSnapshot().messages.at(-1).text, "Change only the name to Garvit.");
  assert.equal(session.retry(), false);
  assert.equal(session.send("Keep that name change and show me the draft."), true);
  assert.equal(taskBody(requests[3]).editRoutineId, routineId);
  assert.deepEqual(taskBody(requests[3]).messages.slice(-2), [
    { role: "user", content: "Change only the name to Garvit." },
    { role: "user", content: "Keep that name change and show me the draft." },
  ]);
  reply(requests[1], { response: "Discarded late reply." });
  reply(requests[3], { response: "Review the update.", routine: { ...routine, name: "Garvit", edit: { routineId, expectedVersion: "321" } } });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 5);
  assert.equal(session.getSnapshot().messages.at(-1).routine.name, "Garvit");
  session.cancel();
});

test("routine edit replies cannot replace the selected update target or arm a task continuation", async () => {
  const routineId = "72f67639-88b3-4dc9-96bf-25c57243e163";
  const otherId = "22222222-2222-4222-8222-222222222222";
  for (const metadata of [
    { routine },
    { routine: { ...routine, edit: { routineId: otherId, expectedVersion: "321" } } },
    { suggestedTools: routine.tools, continuation: { id: otherId, requiredTools: ["slack"] } },
  ]) {
    const { fetcher, requests } = deferredFetch();
    const session = createAgentChatSession(agentId, fetcher);
    session.editRoutine(routineId);
    reply(requests[0], { response: "Review this change.", ...metadata });
    await setImmediate();
    assert.equal(session.getSnapshot().messages.length, 1);
    assert.equal(session.getSnapshot().waitingForTools, undefined);
    assert.equal(session.getSnapshot().retryable, true);
    assert.equal(session.getSnapshot().editRoutineId, routineId);
    session.cancel();
  }
});

test("failed replies retain the user turn and retry never appends another user message", () => {
  const sent = agentPreviewReducer(createAgentPreview(), { type: "send", text: "Hello" });
  const failed = agentPreviewReducer(sent, { type: "fail", error: "Please retry." });
  assert.equal(failed.pending, false);
  assert.equal(failed.messages.length, 1);
  const corrected = agentPreviewReducer(failed, { type: "send", text: "Next" });
  assert.equal(corrected.pending, true);
  assert.equal(corrected.error, "");
  assert.deepEqual(Array.from(corrected.messages, ({ text }) => text), ["Hello", "Next"]);
  const retry = agentPreviewReducer(failed, { type: "retry" });
  assert.equal(retry.pending, true);
  assert.equal(retry.error, "");
  assert.equal(retry.messages.length, 1);
  const cleared = agentPreviewReducer(retry, { type: "clear" });
  assert.equal(cleared.pending, false);
  assert.equal(cleared.messages.length, 0);
  assert.equal(agentPreviewReducer(cleared, { type: "reply", text: "Late" }), cleared);
  for (const text of [" ", "a".repeat(16001)]) {
    const invalid = agentPreviewReducer(sent, { type: "reply", text });
    assert.equal(invalid.messages.length, 1);
    assert.equal(invalid.pending, false);
    assert.ok(invalid.error);
  }
});

test("a failure after tool execution prevents Retry and allows a fresh message after verified Stop", async () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Create the task");
  reply(requests[0], { error: "A tool ran, but the final reply failed.", retryable: false }, 502);
  await setImmediate();
  const failed = session.getSnapshot();
  assert.equal(failed.pending, false);
  assert.equal(failed.retryable, false);
  assert.equal(failed.messages.length, 1);
  assert.equal(session.retry(), false);
  assert.equal(requests.length, 1, "Retry must not replay an already-executed tool action.");
  const html = renderToStaticMarkup(React.createElement(ChatPanel, {
    agent: { name: "Briefer", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    ...failed, dirty: false, draft: "",
    onDraft() {}, onSend: session.send, onExample: session.example, onRetry: session.retry, onNewConversation: session.clear,
  }));
  assert.doesNotMatch(html, /Retry message/);
  assert.match(html, /Check the connected app for actions that may have completed before repeating/);
  assert.match(html, /Send a new message or correction to continue/);
  assert.match(html, />New conversation</);
  assert.equal(session.send("Check the existing task"), true);
  assert.equal(session.getSnapshot().stopping, true);
  await setImmediate();
  assert.deepEqual(JSON.parse(requests[1].init.body), { agentId, cancelRequestId: JSON.parse(requests[0].init.body).requestId });
  assert.deepEqual(taskBody(requests[2]).messages, [
    { role: "user", content: "Create the task" },
    { role: "user", content: "Check the existing task" },
  ]);
  reply(requests[2], { response: "Here is the existing task." });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 3);
  assert.equal(session.getSnapshot().error, "");
});

test("a pending request rejects invalid sends, keeps examples out, and preserves completed history", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  assert.equal(session.send("First"), true);
  assert.equal(session.send(" "), false);
  session.example();
  assert.equal(requests.length, 1);
  const firstBody = JSON.parse(requests[0].init.body);
  assert.deepEqual(firstBody.messages, [{ role: "user", content: "First" }]);
  assert.equal(firstBody.agentId, agentId);
  taskBody(requests[0]);
  assert.ok(validTimezone(firstBody.timezone));
  assert.equal(firstBody.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(requests[0].url, "/api/agent/chat");
  reply(requests[0], { response: "First reply" });
  await setImmediate();
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(session.send("Second"), true);
  assert.deepEqual(JSON.parse(requests[1].init.body).messages, [
    { role: "user", content: "First" }, { role: "assistant", content: "First reply" }, { role: "user", content: "Second" },
  ]);
  reply(requests[1], { response: "Second reply" });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 4);
});

test("explicit errors retry the same task with a fresh identity and malformed success allows a new message", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Please answer");
  reply(requests[0], { error: "The model is unavailable. Please retry." }, 502);
  await setImmediate();
  assert.equal(session.getSnapshot().pending, false);
  assert.match(session.getSnapshot().error, /unavailable/);
  assert.equal(session.retry(), true);
  assert.equal(session.retry(), false);
  assertFreshRetry(requests[0], requests[1]);
  reply(requests[1], { response: null });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.ok(session.getSnapshot().error);
  assert.equal(session.getSnapshot().retryable, false);
  assert.equal(session.retry(), false);
  assert.equal(session.send("Check the current result"), true);
  assert.deepEqual(taskBody(requests[2]).messages, [
    { role: "user", content: "Please answer" },
    { role: "user", content: "Check the current result" },
  ]);
  reply(requests[2], { response: "Recovered" });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 3);
  assert.equal(session.getSnapshot().error, "");
});

test("clear aborts a pending request and ignores its late reply after a new conversation starts", async () => {
  const { fetcher, requests } = deferredFetch({ autoStop: false });
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Old conversation");
  session.clear();
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.equal(session.getSnapshot().stopping, true);
  assert.equal(session.send("New conversation"), false, "A new task waits for server-confirmed Stop.");
  reply(requests[0], { response: "Stale reply" });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.equal(session.getSnapshot().pending, true);
  assert.deepEqual(JSON.parse(requests[1].init.body), { agentId, cancelRequestId: JSON.parse(requests[0].init.body).requestId });
  reply(requests[1], { cancelled: true, stopped: true });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.send("New conversation"), true);
  reply(requests[2], { response: "Current reply" });
  await setImmediate();
  assert.deepEqual(Array.from(session.getSnapshot().messages, ({ text }) => text), ["New conversation", "Current reply"]);
});

test("unmount cancellation aborts the request and a late result cannot append a reply", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Pending");
  session.cancel();
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(session.getSnapshot().stopping, true);
  reply(requests[0], { response: "Too late" });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.equal(session.getSnapshot().pending, false);
  assert.ok(JSON.parse(requests[1].init.body).cancelRequestId);
});

test("guided answers send readable question context and retain the same answer turn on retry", async () => {
  const { formatInteractionAnswers } = loadModule("lib/agent-interaction.ts");
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Prepare a brief");
  reply(requests[0], { response: "I need the audience to choose the level of detail.", interaction });
  await setImmediate();
  const questionReply = session.getSnapshot().messages[1];
  assert.equal(questionReply.interaction.id, interaction.id);
  assert.equal(questionReply.text, "I need the audience to choose the level of detail.");
  const answers = formatInteractionAnswers(questionReply.interaction, [{ questionId: "audience", optionIds: ["team"], customText: "Include launch risks." }]);
  assert.equal(session.send(answers), true);
  const body = JSON.parse(requests[1].init.body);
  assert.equal(body.messages.length, 3);
  assert.match(body.messages[1].content, /Who will read this\?/);
  assert.match(body.messages[1].content, /- My team/);
  assert.match(body.messages[2].content, /Selected: My team/);
  assert.match(body.messages[2].content, /My answer: Include launch risks\./);
  assert.doesNotMatch(requests[1].init.body, /scope-fixture|optionIds|questionId/);
  reply(requests[1], { error: "Retry this reply." }, 502);
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 3);
  assert.equal(session.retry(), true);
  assertFreshRetry(requests[1], requests[2]);
  reply(requests[2], { response: "Here is the team brief." });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 4);
});

test("invalid question metadata is recoverable and late guided replies cannot repopulate a cleared session", async () => {
  const { fetcher, requests } = deferredFetch();
  const session = createAgentChatSession(agentId, fetcher);
  session.send("Prepare a brief");
  reply(requests[0], { response: "Choose an audience.", interaction: { ...interaction, questions: [] } });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.ok(session.getSnapshot().error);
  assert.equal(session.getSnapshot().retryable, false);
  assert.equal(session.retry(), false);
  session.clear();
  assert.equal(session.send("Check what happened"), true);
  session.clear();
  reply(requests[1], { response: "Choose an audience.", interaction });
  await setImmediate();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(session.getSnapshot().error, "");
});

test("transport and JSON failures cannot offer a replay when the execution result is unknown", async () => {
  for (const malformed of ["transport", "json", "blank", "oversized"]) {
    const { fetcher, requests } = deferredFetch();
    const session = createAgentChatSession(agentId, fetcher);
    session.send("Create the task");
    if (malformed === "transport") requests[0].reject(new Error("Fixture disconnected"));
    else if (malformed === "json") requests[0].resolve(new Response("not-json", { status: 502 }));
    else reply(requests[0], { response: malformed === "blank" ? " " : "A".repeat(16001) });
    await setImmediate();
    assert.equal(session.getSnapshot().pending, false);
    assert.equal(session.getSnapshot().retryable, false);
    assert.match(session.getSnapshot().error, /couldn’t confirm the result/);
    assert.equal(session.retry(), false);
    assert.equal(requests.length, 1);
  }
});

test("question context counts toward reply and conversation capacity limits", () => {
  let state = agentPreviewReducer(createAgentPreview(), { type: "send", text: "First" });
  const oversized = agentPreviewReducer(state, { type: "reply", text: "x".repeat(16000), interaction });
  assert.ok(oversized.error, "Question context must fit in the assistant slot reserved by send.");
  assert.equal(oversized.messages.length, 1);
  state = agentPreviewReducer(state, { type: "reply", text: "x".repeat(15800), interaction });
  state = agentPreviewReducer(state, { type: "send", text: "u".repeat(4000) });
  state = agentPreviewReducer(state, { type: "reply", text: "x".repeat(16000) });
  state = agentPreviewReducer(state, { type: "send", text: "u".repeat(4000) });
  state = agentPreviewReducer(state, { type: "reply", text: "x".repeat(8185) });
  const bounded = agentPreviewReducer(state, { type: "send", text: "More" });
  assert.equal(bounded.capacityReached, true);
  assert.equal(bounded.pending, false);
  assert.equal(bounded.messages.length, 6);
});

test("chat renders question controls inline, disables blocked answers and marks older questions answered", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const props = {
    agent: { name: "Briefer", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    active: true, example: false, pending: false, error: "", dirty: false, capacityReached: false, draft: "",
    messages: [{ id: 1, role: "user", text: "Prepare a brief", example: false }, { id: 2, role: "assistant", text: "Choose the audience.", example: false, interaction }],
    onDraft() {}, onSend: () => false, onExample() {}, onRetry: () => false, onNewConversation() {},
  };
  const render = (overrides = {}) => renderToStaticMarkup(React.createElement(ChatPanel, { ...props, ...overrides }));
  const ready = render();
  assert.equal((ready.match(/Who will read this\?/g) || []).length, 1);
  assert.match(ready, /Answer your agent.*questions/);
  assert.equal((ready.match(/type="radio"/g) || []).length, 2);
  for (const override of [{ active: false }, { pending: true }, { error: "Please retry." }, { capacityReached: true }]) {
    assert.match(render(override), /<fieldset[^>]*disabled/);
  }
  const answered = render({ messages: [...props.messages, { id: 3, role: "user", text: "Use my team.", example: false }], pending: true });
  assert.match(answered, /Details provided/);
  assert.doesNotMatch(answered, /<fieldset|type="radio"/);
});

test("chat renders pending and failure states without labeling real replies as examples", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const props = {
    agent: { name: "Briefer", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    active: true, example: false, pending: true, error: "", dirty: false, capacityReached: false, draft: "Next draft",
    messages: [{ id: 1, role: "user", text: "Hello", example: false }],
    onDraft() {}, onSend: () => false, onExample() {}, onRetry: () => false, onNewConversation() {},
  };
  const pending = renderToStaticMarkup(React.createElement(ChatPanel, props));
  assert.match(pending, /Thinking/);
  assert.match(pending, /aria-label="Send message"[^>]*disabled|disabled[^>]*aria-label="Send message"/);
  const complete = renderToStaticMarkup(React.createElement(ChatPanel, {
    ...props, pending: false, messages: [...props.messages, { id: 2, role: "assistant", text: "Live answer", example: false }],
  }));
  assert.match(complete.replace(/<[^>]*>/g, ""), /Live answer/);
  assert.doesNotMatch(complete, /Example|Thinking/);
  const failed = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, pending: false, error: "Unable to reply.", dirty: true }));
  assert.match(failed, /role="alert"/);
  assert.match(failed, /Retry message/);
  assert.match(failed, /Save your configuration changes to use them in replies/);
});

test("capacity rejection keeps the draft, visibly explains the limit, and disables sending without a retry error", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  let state = agentPreviewReducer(createAgentPreview(), { type: "clear" });
  for (let i = 0; i < 50; i++) {
    state = agentPreviewReducer(state, { type: "send", text: `Message ${i}` });
    state = agentPreviewReducer(state, { type: "reply", text: `Reply ${i}` });
  }
  const draft = "Keep this draft";
  const rejected = agentPreviewReducer(state, { type: "send", text: draft });
  assert.equal(rejected.messages.length, 100);
  assert.equal(rejected.capacityReached, true);
  assert.equal(rejected.error, "");
  assert.equal(rejected.pending, false);
  const html = renderToStaticMarkup(React.createElement(ChatPanel, {
    agent: { name: "Briefer", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    active: rejected.active, messages: rejected.messages, example: false, pending: false, error: "", dirty: false,
    capacityReached: rejected.capacityReached, draft,
    onDraft() {}, onSend: () => false, onExample() {}, onRetry: () => false, onNewConversation() {},
  }));
  assert.match(html, /This conversation is full\. Start a new conversation to continue\./);
  assert.match(html, />New conversation</);
  assert.match(html, /aria-label="Send message"[^>]*disabled|disabled[^>]*aria-label="Send message"/);
  assert.match(html, /Keep this draft/);
  assert.doesNotMatch(html, /Retry message|role="alert"/);
  const cleared = agentPreviewReducer(rejected, { type: "clear" });
  assert.equal(cleared.capacityReached, false);
});
