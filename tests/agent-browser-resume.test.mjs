import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { isBrowserResumeAcknowledgement } = loadModule("lib/agent-browser-resume.ts");
const { getAgentActiveExecution } = loadModule("db/agent-chat-history.ts");
const { EXECUTION_CHOICE_TIMEOUT_MS } = loadModule("lib/agent-chat-history.ts");
const now = new Date("2030-01-10T12:00:00Z");
const agentId = "11111111-1111-4111-8111-111111111111", owner = "owner@example.test";
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const task = { mode: "playwright", summary: "Read attendance", scope: "Read verified attendance from the authorized portal. Do not change data." };
const message = (id, role, text, extra = {}) => ({ id, role, text, example: false, createdAt: now.toISOString(), ...extra });
const original = () => [message(1, "user", task.scope), message(2, "assistant", "Finish verification in the browser, then continue.", { executionTask: task })];
function database(messages, extra = {}) {
  const row = { agentId, userEmail: owner, revision: "22222222-2222-4222-8222-222222222222", messages,
    pendingRequestId: null, pendingStartedAt: null, lastRequestId: null, lastReply: null, lastReplyAt: null,
    editRoutineId: null, waitingForTools: null, error: "", retryable: true, updatedAt: now, ...extra };
  const query = value => ({ from() { return this; }, where() { return this; }, limit() { return this; },
    for() { return this; }, then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); } });
  const db = { transaction: async callback => callback(db),
    select: fields => query(fields ? [{ agentId }] : [row]),
    insert: () => ({ values: () => ({ onConflictDoNothing: async () => undefined }) }),
    update: () => assert.fail("These retained fixtures must not need a database update."),
  };
  return db;
}
const active = (messages, extra = {}, time = now) => getAgentActiveExecution(owner, agentId, time, database(messages, extra));

test("only narrow browser acknowledgements match; new scope and destination messages do not", () => {
  for (const text of ["continue", "  CONTINUE!  ", "Please\ncontinue.", "completed", "done", "verification completed",
    "login done", "Signed in.", "I have logged in", "Continue my original task using the selected browser and verify the current page."])
    assert.equal(isBrowserResumeAcknowledgement(text), true, text);
  for (const text of ["", "hi", "yes", "ok", "Continue at https://example.invalid", "Continue and send the report",
    "Done, use a different account", "verification completed for another website", "x".repeat(161)])
    assert.equal(isBrowserResumeAcknowledgement(text), false, text);
});

test("a retryable failed acknowledgement preserves exactly its immediately preceding browser task", async () => {
  for (const mode of ["playwright", "browserbase"]) {
    const messages = original(); messages[1].executionTask = { ...task, mode };
    messages.push(message(3, "user", "Completed!"));
    assert.deepEqual(plain(await active(messages, { error: "Assessment timed out before dispatch.", retryable: true })), { ...task, mode });
  }
});

test("normal active-task lookup retains both browser and automatic modes without changing stored scope", async () => {
  for (const mode of ["playwright", "browserbase", "automatic"]) {
    const messages = original(); messages[1].executionTask = { ...task, mode };
    assert.deepEqual(plain(await active(messages)), { ...task, mode });
  }
});

test("failed acknowledgements cannot recover cancelled, uncertain, edited, pending or automatic authority", async () => {
  const messages = [...original(), message(3, "user", "continue")];
  for (const extra of [{ error: "Stopped.", retryable: false }, { error: "Uncertain result.", retryable: false },
    { error: "Provider failure.", retryable: true, editRoutineId: agentId },
    { error: "Provider failure.", retryable: true, pendingRequestId: agentId, pendingStartedAt: now }, { error: "", retryable: true }])
    assert.equal(await active(messages, extra), null);
  const automatic = original(); automatic[1].executionTask = { ...task, mode: "automatic" };
  assert.equal(await active([...automatic, message(3, "user", "continue")], { error: "Provider failure.", retryable: true }), null);
  assert.equal(await active([...original(), message(3, "user", "continue", { automatic: true })], { error: "Provider failure.", retryable: true }), null);
});

test("recovery never scans across another unanswered turn, new task, completed reply or changed requirements", async () => {
  for (const text of ["Go to https://another.example.invalid", "Done, send the result to someone else", "Hello"])
    assert.equal(await active([...original(), message(3, "user", text)], { error: "Provider failure.", retryable: true }), null);
  // The first acknowledgement could have been stopped; a later safe failure
  // cannot restore the cancelled task by skipping over it.
  assert.equal(await active([...original(), message(3, "user", "continue"), message(4, "user", "completed")],
    { error: "Latest assessment failed.", retryable: true }), null);
  for (const reply of ["Attendance is verified.", "Choose a method for the new task."])
    assert.equal(await active([...original(), message(3, "user", "Another task"), message(4, "assistant", reply), message(5, "user", "continue")],
      { error: "Provider failure.", retryable: true }), null);
});

test("recovered task lifetime is measured from the original server reply and rejects invalid or future dates", async () => {
  const messages = [...original(), message(3, "user", "verification completed")];
  const error = { error: "Assessment failed.", retryable: true };
  assert.deepEqual(plain(await active(messages, error, new Date(now.getTime() + EXECUTION_CHOICE_TIMEOUT_MS - 1))), task);
  assert.equal(await active(messages, error, new Date(now.getTime() + EXECUTION_CHOICE_TIMEOUT_MS)), null);
  for (const createdAt of [new Date(now.getTime() + 1).toISOString(), "invalid"])
    assert.equal(await active(messages.map(item => item.id === 2 ? { ...item, createdAt } : item), error), null);
});
