import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { parseAgentContinuation, continuationToolsReady } = loadModule("lib/agent-continuation-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const suggestions = ["gmail", "slack"].map((slug) => ({ slug, name: slug === "gmail" ? "Gmail" : "Slack", description: "Use the connected account", reason: "Complete the requested task." }));
const waiting = (tools = [suggestions[0]]) => ({ response: "Connect the required account to continue.", suggestedTools: tools, continuation: { id, requiredTools: tools.map((tool) => tool.slug) } });
const tool = (slug, changes = {}) => ({ slug, name: slug, description: "", category: "Communication", isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE", ...changes });
const snapshot = (tools = [tool("gmail")], changes = {}) => ({ state: { tools, configured: true, connectionError: "" }, loading: false, busy: null, error: "", authorization: null, ...changes });
function fixture() {
  const requests = [];
  const session = createAgentChatSession(agentId, (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })));
  const reply = async (index, body, status = 200) => { requests[index].resolve(Response.json(body, { status })); await setImmediate(); };
  return { session, requests, reply, async arm(tools) { session.send("Send my marketing strategy to client@example.invalid: focus on retention."); await reply(0, waiting(tools)); } };
}

test("a verified connection continues the server-owned task once without asking the user to send another message", async () => {
  const f = fixture(); await f.arm();
  assert.equal(f.session.getSnapshot().waitingForTools.id, id);
  assert.equal(f.session.resumeWaiting(snapshot()), true);
  const { requestId, ...continuationBody } = JSON.parse(f.requests[1].options.body);
  assert.match(requestId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  assert.deepEqual(continuationBody, { agentId, continuationId: id });
  assert.equal(f.session.getSnapshot().messages.at(-1).automatic, true);
  assert.equal(f.session.getSnapshot().notice, "Tools connected. Your agent is continuing your request.");
  assert.equal(f.session.getSnapshot().waitingForTools, undefined);
  for (let i = 0; i < 5; i++) assert.equal(f.session.resumeWaiting(snapshot()), false);
  await f.reply(1, { response: "The email was sent to client@example.invalid." });
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  assert.equal(f.requests.length, 2);
  assert.equal(f.session.getSnapshot().messages[0].text.includes("retention"), true);
});

test("every required integration must be ready; consent links and partial readiness do not resume a task", async () => {
  const f = fixture(); await f.arm(suggestions);
  assert.equal(f.session.resumeWaiting(snapshot([tool("gmail"), tool("slack", { connected: false, connectionStatus: "INITIATED" })], { authorization: { slug: "slack", name: "Slack", url: "https://example.invalid/consent" } })), false);
  assert.equal(f.session.resumeWaiting(snapshot([tool("gmail")])), false);
  assert.equal(f.session.resumeWaiting(snapshot([tool("gmail"), tool("slack")])), true);
  assert.equal(f.requests.length, 2);
  await f.reply(1, { response: "Completed the requested work." });
});

test("unverified, disabled, inactive, duplicated, pending and failed tool reads cannot trigger execution", () => {
  const task = { id, requiredTools: ["gmail"] };
  for (const item of [snapshot([], {}), snapshot([tool("gmail", { enabled: false })]), snapshot([tool("gmail", { isActive: false })]),
    snapshot([tool("gmail", { connectionStatus: "EXPIRED" })]), snapshot([tool("gmail"), tool("gmail")]), snapshot([tool("gmail")], { loading: true }),
    snapshot([tool("gmail")], { busy: { slug: "gmail", action: "connect" } }), snapshot([tool("gmail")], { error: "Unavailable" }),
    snapshot([tool("gmail")], { state: { tools: [tool("gmail")], configured: false, connectionError: "" } })]) assert.equal(continuationToolsReady(task, item), false);
  assert.equal(continuationToolsReady(task, snapshot()), true);
});

test("standalone connect requests and routine drafts never arm automatic execution from suggestions alone", async () => {
  const f = fixture(); f.session.send("Connect Gmail");
  await f.reply(0, { response: "Use this connection card.", suggestedTools: [suggestions[0]] });
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  assert.equal(f.requests.length, 1);
  const g = fixture(); g.session.send("Prepare a daily routine.");
  await g.reply(0, { response: "Review this draft.", routine: { id, name: "Daily draft", goal: "Prepare a note", instructions: "Write a note", tools: [suggestions[0]],
    schedule: { frequency: "daily", startDate: "2026-12-01", time: "08:00", timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null } } });
  assert.equal(g.session.resumeWaiting(snapshot()), false);
  assert.equal(g.requests.length, 1);
});

test("malformed or mismatched continuation metadata fails closed instead of executing an inferred task", async () => {
  for (const continuation of [{ id: "forged", requiredTools: ["gmail"] }, { id, requiredTools: [] }, { id, requiredTools: ["slack"] }, { id, requiredTools: ["gmail", "gmail"] }]) {
    assert.equal(parseAgentContinuation(continuation, [suggestions[0]]), null);
    const f = fixture(); f.session.send("Send my email."); await f.reply(0, { ...waiting(), continuation });
    assert.equal(f.session.getSnapshot().retryable, false);
    assert.equal(f.session.resumeWaiting(snapshot()), false);
    assert.equal(f.requests.length, 1);
  }
});

test("cancelling a waiting task revokes its id and later connection events cannot restart it", async () => {
  const f = fixture(); await f.arm(); f.session.cancelWaiting();
  assert.deepEqual(JSON.parse(f.requests[1].options.body), { agentId, cancelContinuationId: id });
  assert.equal(f.requests[1].options.keepalive, true);
  assert.equal(f.session.getSnapshot().waitingForTools, undefined);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  await f.reply(1, { cancelled: true });
  assert.equal(f.session.getSnapshot().messages.length, 2);
});

test("a new user request supersedes the waiting work before a connected event arrives", async () => {
  const f = fixture(); await f.arm();
  assert.equal(f.session.send("Instead, just draft a headline."), true);
  assert.equal(JSON.parse(f.requests[1].options.body).cancelContinuationId, id);
  assert.equal(JSON.parse(f.requests[2].options.body).messages.at(-1).content, "Instead, just draft a headline.");
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  await f.reply(2, { response: "Your new headline." }); await f.reply(1, { cancelled: true });
  assert.equal(f.session.getSnapshot().messages.at(-1).text, "Your new headline.");
});

test("paused conversations wait; resuming allows one automatic continuation", async () => {
  const f = fixture(); await f.arm(); f.session.toggle();
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  f.session.toggle(); assert.equal(f.session.resumeWaiting(snapshot()), true);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  await f.reply(1, { response: "Done." });
});

test("a consumed continuation failure cannot be retried even if the server advertises ordinary retry", async () => {
  const f = fixture(); await f.arm(); f.session.resumeWaiting(snapshot());
  await f.reply(1, { error: "The outcome could not be verified.", retryable: true }, 502);
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.session.retry(), false);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  assert.equal(f.requests.length, 2);
});

test("a readiness race waits for an observed unavailable-to-ready change without a loop or replay", async () => {
  const f = fixture(); await f.arm(); const current = snapshot(); f.session.resumeWaiting(current);
  await f.reply(1, { code: "CONNECTION_PENDING", continuation: waiting().continuation, error: "Waiting for access." }, 409);
  assert.equal(f.session.getSnapshot().messages.length, 2);
  assert.equal(f.session.getSnapshot().error, "");
  assert.equal(f.session.resumeWaiting(current), false);
  assert.equal(f.session.resumeWaiting(snapshot([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })])), false);
  assert.equal(f.session.resumeWaiting(snapshot()), true);
  await f.reply(2, { response: "Sent once." });
  assert.equal(f.session.getSnapshot().messages.filter((message) => message.automatic).length, 1);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
});

test("a fresh successful tools read releases a readiness race even when the provider still reports ready", async () => {
  const f = fixture(); await f.arm(); const current = snapshot(); f.session.resumeWaiting(current);
  await f.reply(1, { code: "CONNECTION_PENDING", continuation: waiting().continuation, error: "Waiting for access." }, 409);
  for (let i = 0; i < 5; i++) assert.equal(f.session.resumeWaiting(current), false);
  assert.equal(f.requests.length, 2);
  // The shared tools controller creates state only after its authenticated read.
  const refreshed = snapshot();
  assert.equal(f.session.resumeWaiting(refreshed), true);
  assert.equal(f.session.resumeWaiting(refreshed), false);
  await f.reply(2, { response: "Sent once." });
  assert.equal(f.session.getSnapshot().messages.filter((message) => message.automatic).length, 1);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
  assert.equal(f.requests.length, 3);
});

test("clearing an in-flight continuation aborts it and ignores its late reply", async () => {
  const f = fixture(); await f.arm(); f.session.resumeWaiting(snapshot()); f.session.clear();
  assert.equal(f.requests[1].options.signal.aborted, true);
  assert.equal(f.session.getSnapshot().stopping, true);
  assert.equal(f.session.getSnapshot().messages.length, 3, "History remains until the server confirms Stop.");
  await f.reply(1, { response: "A late result." });
  assert.equal(f.session.getSnapshot().messages.length, 3);
  assert.deepEqual(JSON.parse(f.requests[2].options.body), { agentId, cancelRequestId: JSON.parse(f.requests[1].options.body).requestId });
  await f.reply(2, { cancelled: true, stopped: true });
  assert.equal(f.session.getSnapshot().messages.length, 0);
  assert.equal(f.session.resumeWaiting(snapshot()), false);
});

test("automatic continuation renders as an app status, with a clear cancellable waiting state", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const props = { agentId, agent: { name: "Marketing Agent", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=resume" },
    messages: [{ id: 1, role: "user", text: "Required tools are connected. Continue my previous request using the details already provided.", example: false, automatic: true }], active: true, example: false,
    pending: false, error: "", dirty: false, capacityReached: false, draft: "", waitingForTools: { id, requiredTools: ["gmail"] },
    onCancelWaiting() {}, onDraft() {}, onSend: () => false, onExample() {}, onRetry() {}, onNewConversation() {} };
  const html = renderToStaticMarkup(React.createElement(ChatPanel, props));
  assert.match(html, /data-agent-auto-continuation/);
  assert.match(html, /Tools connected\. Continuing your request\./);
  assert.doesNotMatch(html, /Required tools are connected|Continue my previous request|You:/);
  assert.match(html, /continue this request automatically when Gmail is ready/);
  assert.match(html, /Cancel waiting task/);
});
