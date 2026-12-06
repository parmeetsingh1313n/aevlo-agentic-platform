import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { parseExecutionChoice, parseExecutionTask, executionLabels, executionSelectionText, formatExecutionChoicePrompt } = loadModule("lib/agent-execution-choice.ts");
const { validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const { getFailedExecutionSelection, parseChatHistorySnapshot, EXECUTION_CHOICE_TIMEOUT_MS, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE } = loadModule("lib/agent-chat-history.ts");
const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { ExecutionChoiceCard } = loadModule("components/custom/agent-space/execution-choice-card.tsx");
const { getExecutionChoiceHistoryState, getExecutionSelectionMode } = loadModule("components/custom/agent-space/execution-choice-history.ts");
const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
const agentId = "11111111-1111-4111-8111-111111111111";
const choiceId = "22222222-2222-4222-8222-222222222222";
const revision = "33333333-3333-4333-8333-333333333333";
const modes = ["automatic", "playwright", "browserbase"];
const plain = (value) => JSON.parse(JSON.stringify(value));
const choice = (changes = {}) => ({ id: choiceId, summary: "Check the hotel website for a room on Friday.", timezone: "Asia/Kolkata",
  options: modes.map((id) => ({ id, label: executionLabels[id], description: `Use ${executionLabels[id]} for this task.`, available: true })), ...changes });
const waiting = (value = choice()) => ({ response: "Choose a method before I start.", executionChoice: value });
const message = (id, role, text, changes = {}) => ({ id, role, text, example: false, createdAt: new Date().toISOString(), ...changes });
const savedHistory = (messages, changes = {}) => ({ revision, messages, pending: false, error: "", retryable: true, ...changes });
const flush = async () => { await setImmediate(); await setImmediate(); };
function fixture(persistHistory = false) {
  const requests = [];
  const session = createAgentChatSession(agentId, (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })), persistHistory);
  const reply = async (index, body, status = 200) => { requests[index].resolve(Response.json(body, { status })); await flush(); };
  return { session, requests, reply, async arm(value = choice()) { assert.equal(session.send("Check Friday availability on the hotel website."), true); await reply(0, waiting(value)); } };
}

test("execution choices require all three distinct known modes and their honest labels", () => {
  assert.deepEqual(plain(parseExecutionChoice(choice())), choice());
  for (const options of [choice().options.slice(0, 2), [...choice().options, choice().options[0]],
    [choice().options[0], choice().options[0], choice().options[2]],
    choice().options.map((option, index) => index === 0 ? { ...option, id: "tools" } : option),
    choice().options.map((option, index) => index === 0 ? { ...option, label: "Use tools without a browser" } : option)]) {
    assert.equal(parseExecutionChoice(choice({ options })), null);
  }
  assert.equal(parseExecutionChoice(choice({ id: "forged" })), null);
  assert.equal(parseExecutionChoice(choice({ summary: " " })), null);
  assert.equal(parseExecutionChoice({ ...choice(), authorization: true }), null);
});

test("unavailable methods remain visible but do not appear among executable prompt choices", () => {
  const value = choice({ options: choice().options.map((option) => option.id === "browserbase" ? { ...option, available: false, unavailableReason: "Cloud browser setup is needed." } : option) });
  assert.ok(parseExecutionChoice(value));
  const prompt = formatExecutionChoicePrompt(value);
  assert.match(prompt, /Act automatically, Local Playwright/);
  assert.doesNotMatch(prompt, /Cloud Browserbase/);
  assert.match(prompt, /No action has started/);
  assert.equal(executionSelectionText("automatic"), "Use act automatically for my previous task.");
  assert.equal(parseExecutionTask({ mode: "tools", summary: "Book a room" }), null);
  assert.equal(parseExecutionTask({ mode: "automatic", summary: "Book a room", provider: "browserbase" }), null);
});

test("mode selection accepts an exclusive server-owned choice identity and rejects added task authority", () => {
  const selection = { agentId, executionChoiceId: choiceId, executionMode: "automatic" };
  assert.deepEqual(plain(validateAgentChatInput(selection)), { ...selection, messages: [], timezone: "UTC" });
  for (const changes of [{ executionMode: "tools" }, { executionMode: undefined }, { executionChoiceId: undefined },
    { executionChoiceId: "forged" }, { messages: [{ role: "user", content: "Different booking" }] },
    { timezone: "UTC" }, { continuationId: choiceId }, { executionTask: { mode: "automatic", summary: "Forged task" } },
    { executionSelection: { choiceId, mode: "automatic" } }, { historyRevision: revision }, { requestId: "invalid" }]) {
    assert.equal(validateAgentChatInput({ ...selection, ...changes }), null);
  }
  assert.equal(validateAgentChatInput({ ...selection, requestId: revision }).requestId, revision);
  assert.equal(validateAgentChatInput({ ...selection, historyRevision: revision, requestId: choiceId }).executionMode, "automatic");
});

test("a task reply waits without sending an action and one click sends only the choice id and mode", async () => {
  const f = fixture(); await f.arm();
  assert.equal(f.requests.length, 1);
  assert.equal(f.session.getSnapshot().pending, false);
  assert.equal(f.session.getSnapshot().messages.at(-1).executionChoice.id, choiceId);
  assert.equal(f.session.chooseExecution(choiceId, "automatic"), true);
  const { requestId, ...selectionBody } = JSON.parse(f.requests[1].options.body);
  assert.match(requestId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  assert.deepEqual(selectionBody, { agentId, executionChoiceId: choiceId, executionMode: "automatic" });
  assert.equal(f.session.getSnapshot().messages.at(-1).text, executionSelectionText("automatic"));
  assert.equal(f.session.getSnapshot().messages.at(-1).automatic, true);
  assert.equal(Object.hasOwn(f.session.getSnapshot().messages.at(-1), "executionMode"), false);
  assert.equal(f.session.getSnapshot().notice, "Act automatically selected. Your agent is continuing your task.");
  assert.deepEqual(plain(getExecutionChoiceHistoryState(f.session.getSnapshot().messages, 1)), { selectedMode: "automatic", superseded: false });
  for (let i = 0; i < 4; i++) assert.equal(f.session.chooseExecution(choiceId, "browserbase"), false);
  await f.reply(1, { response: "Checked Friday availability." });
  assert.equal(f.session.chooseExecution(choiceId, "automatic"), false);
  assert.equal(f.requests.length, 2);
});

test("disabled methods, stale choices and paused conversations never dispatch a selection", async () => {
  const f = fixture(); await f.arm(choice({ options: choice().options.map((option) => option.id === "browserbase" ? { ...option, available: false } : option) }));
  assert.equal(f.session.chooseExecution(choiceId, "browserbase"), false);
  assert.equal(f.session.chooseExecution(revision, "playwright"), false);
  assert.equal(f.session.chooseExecution(choiceId, "tools"), false);
  f.session.toggle();
  assert.equal(f.session.chooseExecution(choiceId, "playwright"), false);
  assert.equal(f.requests.length, 1);
  f.session.toggle();
  assert.equal(f.session.chooseExecution(choiceId, "playwright"), true);
  assert.equal(Object.hasOwn(f.session.getSnapshot().messages.at(-1), "executionMode"), false);
  assert.equal(f.session.getSnapshot().notice, "Local Playwright selected. Your agent is continuing your task.");
  await f.reply(1, { response: "Checked in the local browser." });
});

test("a later user request supersedes an unanswered method card", async () => {
  const f = fixture(); await f.arm();
  assert.equal(f.session.send("Instead, explain how hotel bookings work."), true);
  assert.equal(f.session.getSnapshot().notice, "Your agent is thinking.");
  assert.equal(f.session.chooseExecution(choiceId, "automatic"), false);
  await f.reply(1, { response: "A booking reserves a room for specified dates." });
  assert.equal(f.session.chooseExecution(choiceId, "automatic"), false);
  assert.equal(f.requests.length, 2);
});

test("a restored choice remains selectable and sends a revision fence instead of resending client history", async () => {
  const f = fixture(true);
  const loading = f.session.loadHistory();
  const messages = [message(1, "user", "Check the hotel website."), message(2, "assistant", waiting().response, { executionChoice: choice() }),
    message(3, "assistant", "A background routine completed.", { source: { type: "routine", runId: agentId, name: "Daily brief" } })];
  await f.reply(0, { history: savedHistory(messages) });
  assert.equal(await loading, true);
  assert.equal(f.session.chooseExecution(choiceId, "browserbase"), true);
  assert.equal(Object.hasOwn(f.session.getSnapshot().messages.at(-1), "executionMode"), false);
  assert.equal(f.session.getSnapshot().notice, "Cloud Browserbase selected. Your agent is continuing your task.");
  const posted = JSON.parse(f.requests[1].options.body);
  assert.equal(posted.executionChoiceId, choiceId);
  assert.equal(posted.executionMode, "browserbase");
  assert.equal(posted.historyRevision, revision);
  assert.match(posted.requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(posted).sort(), ["agentId", "executionChoiceId", "executionMode", "historyRevision", "requestId"]);
  await f.reply(1, { response: "Ready", history: savedHistory([...messages, message(4, "user", executionSelectionText("browserbase")), message(5, "assistant", "Ready")]) });
});

test("malformed or competing choice metadata fails closed without a selectable task", async () => {
  for (const body of [waiting(choice({ id: "forged" })),
    { ...waiting(), interaction: { id: "question", questions: [{ id: "date", prompt: "Which date?", mode: "single", options: [] }] } },
    { ...waiting(), suggestedTools: [] }]) {
    const f = fixture(); f.session.send("Check the hotel."); await f.reply(0, body);
    assert.equal(f.session.getSnapshot().retryable, false);
    assert.equal(f.session.chooseExecution(choiceId, "automatic"), false);
    assert.equal(f.requests.length, 1);
  }
});

test("only a safely failed trusted selection can be retried as its original choice", () => {
  const prefix = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() })];
  const selected = message(3, "user", executionSelectionText("playwright"), { automatic: true });
  const failed = savedHistory([...prefix, selected], { error: "Provider unavailable before actions." });
  assert.deepEqual(plain(getFailedExecutionSelection(failed)), { choiceId, mode: "playwright" });
  for (const changes of [{ pending: true }, { retryable: false }, { error: "" }, { editRoutineId: agentId },
    { messages: [...prefix, { ...selected, automatic: undefined }] },
    { messages: [...prefix, { ...selected, routineEditFeedback: {} }] },
    { messages: [...prefix, { ...selected, text: "Other task" }] },
    { messages: [...prefix, selected, message(4, "assistant", "New reply")] },
    { messages: [prefix[0], { ...prefix[1], executionChoice: choice({ options: choice().options.map(option => ({ ...option, available: false })) }) }, selected] }]) {
    assert.equal(getFailedExecutionSelection({ ...failed, ...changes }), null);
  }
});

test("restored browser Retry sends the saved identity and current revision without duplicating its selection", async () => {
  const f = fixture(true);
  const loading = f.session.loadHistory();
  const messages = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true }),
    message(4, "assistant", "Background routine result", { source: { type: "routine", runId: agentId, name: "Daily brief" } })];
  await f.reply(0, { history: savedHistory(messages, { error: "Provider unavailable before actions." }) });
  assert.equal(await loading, true);
  assert.equal(f.session.retry(), true);
  const posted = JSON.parse(f.requests[1].options.body);
  assert.equal(posted.executionChoiceId, choiceId);
  assert.equal(posted.executionMode, "playwright");
  assert.equal(posted.historyRevision, revision);
  assert.match(posted.requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(posted).sort(), ["agentId", "executionChoiceId", "executionMode", "historyRevision", "requestId"]);
  assert.equal(f.session.getSnapshot().messages.length, messages.length);
  assert.equal(f.session.retry(), false);
  assert.equal(f.session.chooseExecution(choiceId, "browserbase"), false);
  const newerRevision = "44444444-4444-4444-8444-444444444444";
  await f.reply(1, { error: "Provider busy", history: savedHistory(messages, { revision: newerRevision, error: "Provider busy" }) }, 429);
  assert.equal(f.session.retry(), true);
  const retried = JSON.parse(f.requests[2].options.body);
  assert.equal(retried.historyRevision, newerRevision);
  assert.notEqual(retried.requestId, posted.requestId);
  assert.equal(retried.executionMode, "playwright");
  await f.reply(2, { response: "Ready", history: savedHistory([...messages, message(5, "assistant", "Ready")]) });
});

test("uncertain failed selection cannot be retried", async () => {
  const f = fixture(true); const loading = f.session.loadHistory();
  await f.reply(0, { history: savedHistory([message(1, "user", "Check the hotel."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true })], { error: "Result unconfirmed", retryable: false }) });
  await loading;
  assert.equal(f.session.retry(), false);
  assert.equal(f.requests.length, 1);
});

test("yesterday's safely failed method selection stays nonretryable across routine history updates", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const yesterday = new Date(Date.now() - EXECUTION_CHOICE_TIMEOUT_MS - 60_000).toISOString();
  const messages = [message(1, "user", "Open the GLA8085 portal and check my attendance.", { createdAt: yesterday }),
    message(2, "assistant", "Choose a method.", { createdAt: yesterday, executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true, createdAt: yesterday }),
    message(4, "assistant", "This routine occurrence was missed.", { source: { type: "routine", runId: agentId, name: "Mentor Progress Mail" } })];
  const saved = savedHistory(messages, { error: "We could not complete this request." });
  // Structural retry recognition must remain intact; expiry is a separate guard.
  assert.deepEqual(plain(getFailedExecutionSelection(saved)), { choiceId, mode: "playwright" });
  await f.reply(0, { history: saved });
  assert.equal(await loading, true);
  assert.equal(f.session.getSnapshot().error, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE);
  assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.session.retry(), false);
  assert.equal(f.session.getSnapshot().recoveredDraft, "");
  assert.equal(f.requests.length, 1);

  const polling = f.session.loadHistory(true);
  await f.reply(1, { history: savedHistory([...messages, message(5, "assistant", "A later routine result.",
    { source: { type: "routine", runId: revision, name: "Mentor Progress Mail" } })], { revision: "44444444-4444-4444-8444-444444444444", error: saved.error }) });
  assert.equal(await polling, true);
  assert.equal(f.session.getSnapshot().error, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE);
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.session.retry(), false);
  assert.equal(f.requests.filter(({ options }) => options?.method === "POST").length, 0);
});

test("an expired unanswered method card cannot dispatch a browser selection", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const expired = new Date(Date.now() - EXECUTION_CHOICE_TIMEOUT_MS - 60_000).toISOString();
  await f.reply(0, { history: savedHistory([message(1, "user", "Check my attendance."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice(), createdAt: expired })]) });
  await loading;
  assert.equal(f.session.chooseExecution(choiceId, "playwright"), false);
  assert.equal(f.session.getSnapshot().error, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE);
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.session.retry(), false);
  assert.equal(f.requests.length, 1);
});

test("restoring a safely failed unavailable selected method immediately gives restart guidance", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const unavailable = choice({ options: choice().options.map(option => option.id === "playwright" ? { ...option, available: false } : option) });
  await f.reply(0, { history: savedHistory([message(1, "user", "Check my attendance."),
    message(2, "assistant", "Choose a method.", { executionChoice: unavailable }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true })], { error: "Provider unavailable before actions." }) });
  await loading;
  assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.getSnapshot().retryable, false);
  f.session.toggle(); f.session.toggle();
  assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.retry(), false);
  assert.equal(f.requests.length, 1);
});

test("authoritative pending and uncertain outcomes replace a local unavailable-choice warning", async () => {
  for (const observePending of [false, true]) {
    const f = fixture(true), loading = f.session.loadHistory();
    const messages = [message(1, "user", "Check my attendance."),
      message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
      message(3, "user", executionSelectionText("playwright"), { automatic: true })];
    const failed = savedHistory(messages, { error: "Provider unavailable before actions." });
    await f.reply(0, { history: failed }); await loading;
    assert.equal(f.session.retry(), true);
    await f.reply(1, { code: "EXECUTION_CHOICE_UNAVAILABLE", history: failed }, 409);
    assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
    if (observePending) {
      const polling = f.session.loadHistory(true);
      await f.reply(2, { history: savedHistory(messages, { pending: true }) }); await polling;
      assert.equal(f.session.getSnapshot().pending, true);
      assert.equal(f.session.getSnapshot().errorReason, undefined);
    }
    const polling = f.session.loadHistory(true);
    await f.reply(observePending ? 3 : 2, { history: savedHistory(messages,
      { error: "The browser result could not be confirmed.", retryable: false }) }); await polling;
    assert.equal(f.session.getSnapshot().error, "The browser result could not be confirmed.");
    assert.equal(f.session.getSnapshot().errorReason, undefined);
    assert.equal(f.session.retry(), false);
    assert.equal(f.requests.filter(({ options }) => options?.method === "POST").length, 1);
  }
});

test("an unavailable response for a replaced choice gives a visible notice and preserves the newer choice", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const messages = [message(1, "user", "Check my attendance."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true })];
  await f.reply(0, { history: savedHistory(messages, { error: "Provider unavailable before actions." }) }); await loading;
  assert.equal(f.session.retry(), true);
  const newId = "44444444-4444-4444-8444-444444444444";
  await f.reply(1, { code: "EXECUTION_CHOICE_UNAVAILABLE", history: savedHistory([
    message(1, "user", "Check a different page."), message(2, "assistant", "Choose a method.", { executionChoice: choice({ id: newId }) })]) }, 409);
  assert.equal(f.session.getSnapshot().error, "");
  assert.equal(f.session.getSnapshot().errorReason, undefined);
  assert.match(f.session.getSnapshot().syncNotice, /previous method choice was not started/);
  f.session.toggle(); f.session.toggle();
  assert.match(f.session.getSnapshot().syncNotice, /previous method choice was not started/);
  assert.equal(f.session.chooseExecution(newId, "playwright"), true);
  assert.equal(JSON.parse(f.requests[2].options.body).executionChoiceId, newId);
  await f.reply(2, { history: savedHistory([message(1, "user", "Check a different page."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice({ id: newId }) }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true }), message(4, "assistant", "Page checked.")]) });
});

test("a safely failed method choice that expires after restoration never falls back to a synthetic task Retry", async () => {
  const now = Date.now(), f = fixture(true), loading = f.session.loadHistory();
  await f.reply(0, { history: savedHistory([message(1, "user", "Check my attendance."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice(), createdAt: new Date(now).toISOString() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true })], { error: "Provider unavailable before actions." }) });
  await loading;
  assert.equal(f.session.getSnapshot().retryable, true);
  // Project modules have isolated VM clocks. Age the restored card to exercise
  // the Retry-time guard independently from the history-restore expiry guard.
  f.session.getSnapshot().messages[1].createdAt = new Date(now - EXECUTION_CHOICE_TIMEOUT_MS - 1).toISOString();
  assert.equal(f.session.retry(), false);
  assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.requests.length, 1);
});

test("server-rejected choice stays unavailable through routine-only polling and new conversation permits a fresh task", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const messages = [message(1, "user", "Open the GLA8085 portal and check my attendance."),
    message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true })];
  const failed = savedHistory(messages, { error: "Provider unavailable before actions." });
  await f.reply(0, { history: failed }); await loading;
  assert.equal(f.session.retry(), true);
  await f.reply(1, { code: "EXECUTION_CHOICE_UNAVAILABLE", error: EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, retryable: false, history: failed }, 409);
  assert.equal(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.getSnapshot().retryable, false);
  assert.equal(f.session.getSnapshot().recoveredDraft, "");
  const polling = f.session.loadHistory(true);
  const changedRevision = "44444444-4444-4444-8444-444444444444";
  await f.reply(2, { history: savedHistory([...messages, message(4, "assistant", "Routine needs attention.",
    { source: { type: "routine", runId: agentId, name: "Mentor Progress Mail" } })], { revision: changedRevision, error: failed.error }) });
  await polling;
  assert.equal(f.session.getSnapshot().error, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE);
  assert.equal(f.session.retry(), false);
  assert.equal(f.requests.filter(({ options }) => options?.method === "POST").length, 1);

  f.session.clear();
  assert.equal(f.requests[3].options.method, "DELETE");
  assert.equal(JSON.parse(f.requests[3].options.body).expectedRevision, changedRevision);
  const clearedRevision = "55555555-5555-4555-8555-555555555555";
  await f.reply(3, { history: savedHistory([], { revision: clearedRevision }) });
  assert.equal(f.session.getSnapshot().error, "");
  assert.notEqual(f.session.getSnapshot().errorReason, "execution-choice-unavailable");
  assert.equal(f.session.getSnapshot().syncNotice, "");
  const task = "Open the GLA8085 portal and check my attendance.";
  assert.equal(f.session.send(task), true);
  assert.deepEqual(JSON.parse(f.requests[4].options.body).messages, [{ role: "user", content: task }]);
  const nextChoiceId = "66666666-6666-4666-8666-666666666666";
  await f.reply(4, { ...waiting(choice({ id: nextChoiceId })), history: savedHistory([message(1, "user", task),
    message(2, "assistant", "Choose a method.", { executionChoice: choice({ id: nextChoiceId }) })], { revision: clearedRevision }) });
  assert.equal(f.session.chooseExecution(nextChoiceId, "playwright"), true);
  assert.equal(JSON.parse(f.requests[5].options.body).executionChoiceId, nextChoiceId);
  await f.reply(5, { history: savedHistory([message(1, "user", task), message(2, "assistant", "Choose a method.", { executionChoice: choice({ id: nextChoiceId }) }),
    message(3, "user", executionSelectionText("playwright"), { automatic: true }), message(4, "assistant", "Please log in to the portal.")]) });
});

test("a routine revision conflict during a method click never recovers synthetic selection text as a task draft", async () => {
  const f = fixture(true), loading = f.session.loadHistory();
  const messages = [message(1, "user", "Check my attendance."), message(2, "assistant", "Choose a method.", { executionChoice: choice() })];
  await f.reply(0, { history: savedHistory(messages) }); await loading;
  assert.equal(f.session.chooseExecution(choiceId, "playwright"), true);
  await f.reply(1, { code: "CHAT_HISTORY_CONFLICT", error: "Saved conversation changed.", history: savedHistory([...messages,
    message(3, "assistant", "Routine needs attention.", { source: { type: "routine", runId: agentId, name: "Mentor Progress Mail" } })],
    { revision: "44444444-4444-4444-8444-444444444444" }) }, 409);
  assert.equal(f.session.getSnapshot().recoveredDraft, "");
  assert.match(f.session.getSnapshot().syncNotice, /saved conversation changed/i);
  assert.doesNotMatch(f.session.getSnapshot().syncNotice, /another tab|resend your draft/i);
  assert.equal(f.session.getSnapshot().messages.filter((m) => m.automatic).length, 0);
  assert.equal(f.requests.length, 2);
});

test("history permits server-authored unfinished task context while rejecting authority on user and routine messages", () => {
  const task = { mode: "playwright", summary: "Reserve the specified hotel", scope: "Reserve Friday with the provided constraints." };
  const messages = [message(1, "user", "Book the hotel."), message(2, "assistant", "Which dates?", { executionTask: task })];
  assert.ok(parseChatHistorySnapshot(savedHistory(messages)));
  for (const invalid of [
    [message(1, "user", "Book the hotel.", { executionTask: task })],
    [message(1, "user", "Book the hotel."), message(2, "assistant", "Choose a method", { executionTask: task, executionChoice: choice() })],
    [message(1, "assistant", "Routine result", { executionTask: task, source: { type: "routine", runId: agentId, name: "Daily brief" } })],
  ]) assert.equal(parseChatHistorySnapshot(savedHistory(invalid)), null);
});

test("method cards expose three named controls, availability reasons and accessible descriptions", () => {
  const value = choice({ options: choice().options.map((option) => option.id === "browserbase" ? { ...option, available: false, unavailableReason: "Add cloud browser configuration first." } : option) });
  const html = renderToStaticMarkup(React.createElement(ExecutionChoiceCard, { choice: value, onChoose: () => true }));
  assert.equal((html.match(/<button/g) ?? []).length, 3);
  assert.equal((html.match(/<button[^>]*disabled/g) ?? []).length, 1);
  assert.equal((html.match(/aria-describedby=/g) ?? []).length, 3);
  assert.match(html, /Act automatically/);
  assert.match(html, /Local Playwright/);
  assert.match(html, /Cloud Browserbase/);
  assert.match(html, /Add cloud browser configuration first\./);
  assert.match(html, /Nothing has started/);
  assert.match(html, /data-agent-execution-choice-id=/);
});

test("saved selections and superseded method cards are read-only and model text remains inert", () => {
  for (const props of [...modes.map(selectedMode => ({ selectedMode })), { superseded: true }, { disabled: true }, {}]) {
    const html = renderToStaticMarkup(React.createElement(ExecutionChoiceCard, { choice: choice(), ...props }));
    if (props.selectedMode) {
      assert.equal((html.match(/<button/g) ?? []).length, 0);
      assert.match(html, /aria-label="Selected execution method"/);
      assert.match(html, /role="status"/);
      assert.match(html, /data-agent-execution-choice-id=/);
      assert.ok(html.includes(`${executionLabels[props.selectedMode]} selected.`));
      assert.equal((html.match(/data-selected="true"/g) ?? []).length, 1);
      assert.doesNotMatch(html, /will continue/);
    } else {
      assert.equal((html.match(/<button[^>]*disabled/g) ?? []).length, 3);
    }
    if (props.superseded) {
      assert.match(html, /replaced this one/);
      assert.doesNotMatch(html, /Method selected|selected\. The agent|data-selected="true"/);
    }
  }
  const html = renderToStaticMarkup(React.createElement(ExecutionChoiceCard, { choice: choice({ summary: '<script>alert("unsafe")</script>' }), onChoose: () => false }));
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script/);
});

test("method choice dismissal is available only in the composer dock without adding another selection step", () => {
  const props = { choice: choice(), onChoose: () => true, onDismiss: () => {} };
  const inline = renderToStaticMarkup(React.createElement(ExecutionChoiceCard, props));
  assert.equal((inline.match(/<button/g) ?? []).length, 3);
  assert.doesNotMatch(inline, /Dismiss method choices|type="radio"|role="radio"/);

  const docked = renderToStaticMarkup(React.createElement(ExecutionChoiceCard, { ...props, docked: true }));
  assert.match(docked, /class="(?:[^" ]+ )*docked(?: [^" ]+)*"/);
  assert.match(docked, /aria-label="Dismiss method choices and write a message"/);
  assert.equal((docked.match(/<button/g) ?? []).length, 4);
});

test("only the next real server-stamped selection restores its mode, across routine results", () => {
  const routineResult = message(3, "assistant", "A routine completed.", { source: { type: "routine", runId: agentId, name: "Daily brief" } });
  for (const mode of modes) {
    const messages = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() }), routineResult,
      message(4, "user", executionSelectionText(mode), { automatic: true })];
    assert.deepEqual(plain(getExecutionChoiceHistoryState(messages, 1)), { selectedMode: mode, superseded: false });
    assert.equal(getExecutionSelectionMode(messages, 3), mode);
  }
  const unchanged = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() }), routineResult];
  assert.deepEqual(plain(getExecutionChoiceHistoryState(unchanged, 1)), { selectedMode: null, superseded: false });
});

test("replacement requests, typed selection text and arbitrary later matches cannot claim a saved selection", () => {
  const prefix = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() })];
  for (const next of [message(3, "user", "Instead, explain booking."), message(3, "user", executionSelectionText("playwright")),
    message(3, "user", "Other automatic continuation", { automatic: true })]) {
    const messages = [...prefix, next, message(4, "assistant", "Here is an explanation."), message(5, "user", executionSelectionText("playwright"), { automatic: true })];
    assert.deepEqual(plain(getExecutionChoiceHistoryState(messages, 1)), { selectedMode: null, superseded: true });
    assert.equal(getExecutionSelectionMode(messages, 4), null);
  }
  const unavailable = choice({ options: choice().options.map(option => option.id === "browserbase" ? { ...option, available: false } : option) });
  assert.deepEqual(plain(getExecutionChoiceHistoryState([...prefix.slice(0, 1), { ...prefix[1], executionChoice: unavailable },
    message(3, "user", executionSelectionText("browserbase"), { automatic: true })], 1)), { selectedMode: null, superseded: true });
});

test("legacy selection text requires the immediately following saved assistant task to match", () => {
  const prefix = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() }),
    message(3, "user", executionSelectionText("playwright"))];
  const matchingTask = { mode: "playwright", summary: choice().summary };
  assert.deepEqual(plain(getExecutionChoiceHistoryState([...prefix, message(4, "assistant", "Which date?", { executionTask: matchingTask })], 1)),
    { selectedMode: "playwright", superseded: false });
  for (const executionTask of [undefined, { ...matchingTask, mode: "automatic" }, { ...matchingTask, summary: "Different hotel task" }]) {
    assert.deepEqual(plain(getExecutionChoiceHistoryState([...prefix, message(4, "assistant", "Reply", { executionTask })], 1)),
      { selectedMode: null, superseded: true });
  }
});

test("chat keeps question answer state separate and displays saved method selections accurately", () => {
  const base = { agentId, agent: { name: "Travel assistant", description: "", agentImage: "/agent.png" }, active: true, example: false,
    pending: false, error: "", dirty: false, capacityReached: false, draft: "", onDraft: () => {}, onSend: () => true,
    onChooseExecution: () => true, onExample: () => {}, onRetry: () => true, onNewConversation: () => {} };
  const prefix = [message(1, "user", "Check the hotel."), message(2, "assistant", "Choose a method.", { executionChoice: choice() })];
  const replaced = renderToStaticMarkup(React.createElement(ChatPanel, { ...base, messages: [...prefix, message(3, "user", "Instead, explain booking.")] }));
  assert.match(replaced, /replaced this one/);
  assert.doesNotMatch(replaced, /Method selected|data-selected="true"/);
  const selected = renderToStaticMarkup(React.createElement(ChatPanel, { ...base, pending: true,
    messages: [...prefix, message(3, "user", executionSelectionText("browserbase"), { automatic: true })] }));
  assert.match(selected, /Cloud Browserbase selected\./);
  assert.match(selected, /data-agent-execution-selection="browserbase"/);
  assert.doesNotMatch(selected, /Tools connected|replaced this one/);
  assert.equal((selected.match(/data-selected="true"/g) ?? []).length, 1);
  const retained = renderToStaticMarkup(React.createElement(ChatPanel, { ...base,
    messages: [message(3, "user", executionSelectionText("browserbase"), { automatic: true }), message(4, "assistant", "The task is finished.")] }));
  assert.ok(retained.includes(executionSelectionText("browserbase")));
  assert.doesNotMatch(retained, /Tools connected|data-agent-execution-selection|data-agent-auto-continuation/);
});
