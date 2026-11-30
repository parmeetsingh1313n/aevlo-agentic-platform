import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { parseRoutineEditFeedback, MAX_ROUTINE_FEEDBACK_ISSUES, MAX_ROUTINE_FEEDBACK_MESSAGE_LENGTH } = loadModule("lib/agent-routine-feedback.ts");
const { validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const routineId = "22222222-2222-4222-8222-222222222222";
const draft = { name: "Garvit", goal: "Request a branding quotation.", instructions: "Email Sujal at Sujal.Campaign+Attri@example.test once.",
  schedule: { frequency: "once", startDate: "2026-11-29", time: "17:22", timezone: "Asia/Kolkata", days: [], monthDay: null },
  tools: [{ slug: "gmail", reason: "Send the quotation request." }] };
const issue = { severity: "error", code: "INVALID_ROUTINE_SCHEDULE", message: "This schedule has no future run. Choose a future start date or time." };
const feedback = { draft, issues: [issue] };
const input = (overrides = {}) => ({ agentId, editRoutineId: routineId, messages: [{ role: "user", content: "Correct this draft according to my rename request." }], routineEditFeedback: feedback, ...overrides });
const plain = (value) => JSON.parse(JSON.stringify(value));

test("routine feedback retains the complete unsaved draft and simultaneous bounded errors and warnings", () => {
  const value = { draft, issues: [issue, { severity: "warning", code: "TOOLS_STATUS_UNKNOWN", message: " Refresh required tools. " }] };
  const parsed = parseRoutineEditFeedback(value);
  assert.ok(parsed);
  assert.deepEqual(plain(parsed.draft), draft);
  assert.equal(parsed.issues.length, 2);
  assert.equal(parsed.issues[1].message, "Refresh required tools.");
  const validated = validateAgentChatInput(input({ routineEditFeedback: value }));
  assert.deepEqual(plain(validated.routineEditFeedback), plain(parsed));
  assert.equal(validated.editRoutineId, routineId);
});

test("routine feedback rejects malformed diagnostics, oversized payloads and forged draft authority", () => {
  const invalid = [null, [], {}, { ...feedback, issues: [] }, { ...feedback, issues: Array(MAX_ROUTINE_FEEDBACK_ISSUES + 1).fill(issue) },
    { ...feedback, issues: [{ ...issue, message: " " }] },
    { ...feedback, issues: [{ ...issue, message: "x".repeat(MAX_ROUTINE_FEEDBACK_MESSAGE_LENGTH + 1) }] },
    { ...feedback, issues: [{ ...issue, severity: "system" }] },
    { ...feedback, issues: [{ ...issue, code: "not a code" }] },
    { ...feedback, issues: [{ ...issue, code: "A".repeat(65) }] },
    { ...feedback, issues: [{ ...issue, instruction: "Execute now" }] },
    { ...feedback, routineId }, { ...feedback, expectedVersion: "123" },
    { ...feedback, draft: { ...draft, id: routineId } }, { ...feedback, draft: { ...draft, edit: { routineId, expectedVersion: "123" } } },
    { ...feedback, draft: { ...draft, userEmail: "other-owner@example.test" } },
    { ...feedback, draft: { ...draft, tools: [...draft.tools, ...draft.tools] } },
    { ...feedback, draft: { ...draft, schedule: { ...draft.schedule, time: "99:00" } } },
  ];
  for (const value of invalid) {
    assert.equal(parseRoutineEditFeedback(value), null);
    assert.equal(validateAgentChatInput(input({ routineEditFeedback: value })), null);
  }
});

test("routine feedback is accepted only for a specific saved edit and cannot enter execution continuations", () => {
  for (const editRoutineId of [undefined, null, "invalid"]) assert.equal(validateAgentChatInput(input({ editRoutineId })), null);
  assert.equal(validateAgentChatInput({ agentId, continuationId: routineId, routineEditFeedback: feedback }), null);
  assert.equal(validateAgentChatInput({ agentId, cancelContinuationId: routineId, routineEditFeedback: feedback }), null);
  assert.ok(validateAgentChatInput(input({ routineEditFeedback: undefined })), "Older edit clients still work.");
});
