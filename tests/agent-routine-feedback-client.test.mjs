import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { createAgentRoutinesController } = loadModule("lib/agent-routines-client.ts");
const { routineFeedbackDraft, routineEditDraftIssues, parseRoutineFeedbackEvent } = loadModule("lib/agent-routine-feedback-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const routineId = "22222222-2222-4222-8222-222222222222";
const proposal = { id: "33333333-3333-4333-8333-333333333333", name: "Garvit", goal: "Request the Attri quotation.",
  instructions: "Send exactly one email to saved.recipient@example.test. Keep the supplied quotation request body.",
  schedule: { frequency: "once", startDate: "2026-11-29", time: "17:22", timezone: "Asia/Kolkata", days: [], monthDay: null },
  tools: [], edit: { routineId, expectedVersion: "100" } };
const current = { routineId, agentId, version: "100", name: "Quotation request", goal: proposal.goal, instructions: proposal.instructions,
  schedule: proposal.schedule, tools: [], isActive: false, nextRunAt: null, createdAt: "2026-11-29T00:00:00Z" };
const issue = { severity: "error", code: "INVALID_ROUTINE_SCHEDULE", message: "This schedule has no future run. Choose a future start date or time." };
const feedback = (changes = {}) => ({ agentId, routineId, proposalId: proposal.id,
  feedback: { draft: routineFeedbackDraft(proposal), issues: [issue] }, ...changes });

function fixture() {
  const calls = [];
  const session = createAgentChatSession(agentId, (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject })));
  const reply = async (index, body) => { calls[index].resolve(Response.json(body)); await setImmediate(); };
  return { session, calls, reply, async seed() {
    session.editRoutine(routineId); await reply(0, { response: "Choose the change." });
    session.send("Change only the name to Garvit."); await reply(1, { response: "Review the update.", routine: proposal });
  } };
}

test("elapsed unchanged timing is allowed, changed elapsed timing and lost recipient become model diagnostics", () => {
  const now = new Date("2026-11-29T12:30:00Z");
  assert.equal(routineEditDraftIssues(proposal, current, now).length, 0);
  const reordered = { monthDay: null, days: [], timezone: "Asia/Kolkata", time: "17:22", startDate: "2026-11-29", frequency: "once" };
  assert.equal(routineEditDraftIssues(proposal, { ...current, schedule: reordered }, now).length, 0, "JSONB key order cannot make a rename invalid.");
  const changed = { ...proposal, schedule: { ...proposal.schedule, time: "17:21" } };
  assert.equal(routineEditDraftIssues(changed, current, now)[0].code, "INVALID_ROUTINE_SCHEDULE");
  assert.equal(routineEditDraftIssues({ ...changed, schedule: { ...changed.schedule, startDate: "2026-11-30" } }, current, now).length, 0);
  const masked = { ...proposal, instructions: proposal.instructions.replace("saved.recipient@example.test", "[REDACTED]") };
  assert.equal(routineEditDraftIssues(masked, current, now)[0].code, "ROUTINE_RECIPIENT_PLACEHOLDER");
  assert.equal(routineEditDraftIssues({ ...proposal, instructions: "Send to new.recipient@example.test. Body: The private account ID is [REDACTED]." }, current, now).length, 0,
    "A requested recipient change with redacted body content is not a masked destination.");
  assert.equal(routineEditDraftIssues({ ...proposal, edit: undefined }, current, now).length, 0);
});

test("the failed Update exposes its exact error and draft together without repeating the write", async () => {
  const calls = [];
  const controller = createAgentRoutinesController(agentId, (url, options) => new Promise((resolve) => calls.push({ url, options, resolve })));
  const read = controller.refresh(); calls[0].resolve(Response.json({ routines: [current] })); await read;
  const update = controller.save(proposal);
  calls[1].resolve(Response.json({ error: issue.message, code: issue.code }, { status: 400 }));
  assert.equal(await update, false);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.error, snapshot.editFeedback.feedback.issues[0].message);
  assert.equal(snapshot.editFeedback.feedback.issues[0].code, issue.code);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.editFeedback)), JSON.parse(JSON.stringify(feedback())));
  assert.equal(calls.length, 2);
  assert.equal(snapshot.savedProposals[proposal.id], undefined);
});

test("feedback carries the original demand, error and draft in one model turn; corrected proposal awaits review", async () => {
  const f = fixture(); await f.seed();
  assert.equal(f.session.reportRoutineFeedback(feedback()), true);
  const body = JSON.parse(f.calls[2].options.body);
  assert.equal(body.editRoutineId, routineId);
  assert.equal(body.messages[2].content, "Change only the name to Garvit.");
  assert.deepEqual(body.routineEditFeedback, JSON.parse(JSON.stringify(feedback().feedback)));
  assert.match(body.messages.at(-1).content, /no future run/);
  assert.equal(f.session.getSnapshot().messages.at(-1).automatic, true);
  assert.equal(f.session.reportRoutineFeedback(feedback()), false);
  const revised = { ...proposal, id: "44444444-4444-4444-8444-444444444444" };
  await f.reply(2, { response: "Keep the existing schedule for this rename.", routine: revised });
  assert.equal(f.session.getSnapshot().messages.at(-1).routine.name, "Garvit");
  assert.equal(f.calls.length, 3, "Model feedback never saves or runs a routine.");
  assert.equal(f.session.reportRoutineFeedback(feedback({ proposalId: revised.id })), false, "Identical issues cannot loop through new drafts.");
});

test("feedback replies retain typed context on retry and reject foreign, stale and changed-draft events", async () => {
  const f = fixture(); await f.seed();
  for (const event of [feedback({ agentId: routineId }), feedback({ routineId: agentId }), feedback({ proposalId: "old-draft" }),
    feedback({ feedback: { ...feedback().feedback, draft: { ...routineFeedbackDraft(proposal), instructions: "Forged draft" } } })]) {
    assert.equal(f.session.reportRoutineFeedback(event), false);
  }
  assert.equal(f.session.reportRoutineFeedback(feedback()), true);
  f.calls[2].reject(new TypeError("Reply lost")); await setImmediate();
  assert.equal(f.session.getSnapshot().retryable, true);
  assert.equal(f.session.retry(), true);
  const { requestId: originalRequestId, ...originalContext } = JSON.parse(f.calls[2].options.body);
  const { requestId: retryRequestId, ...retryContext } = JSON.parse(f.calls[3].options.body);
  assert.deepEqual(retryContext, originalContext, "A retry must preserve the typed routine feedback and history.");
  assert.match(retryRequestId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  assert.notEqual(retryRequestId, originalRequestId, "Each cancellable attempt needs its own request ID.");
  await f.reply(3, { response: "Choose future timing." });
  assert.equal(f.session.exitRoutineEdit(), true);
  assert.equal(f.session.reportRoutineFeedback(feedback()), false);
});

test("a paused edit retains warnings and sends them once when resumed", async () => {
  const f = fixture(); await f.seed(); f.session.toggle();
  const warning = feedback({ feedback: { draft: routineFeedbackDraft(proposal), issues: [{ severity: "warning", code: "ROUTINE_TOOLS_NOT_READY", message: "Enable and connect the required tools before saving." }] } });
  assert.equal(f.session.reportRoutineFeedback(warning), false);
  assert.equal(f.calls.length, 2);
  f.session.toggle(); assert.equal(f.calls.length, 3);
  assert.equal(JSON.parse(f.calls[2].options.body).routineEditFeedback.issues[0].severity, "warning");
  await f.reply(2, { response: "Connect the requested integration before saving." });
  assert.equal(f.calls.length, 3);
});

test("feedback event envelopes reject malformed identity and diagnostics", () => {
  assert.ok(parseRoutineFeedbackEvent(feedback()));
  for (const value of [null, feedback({ routineId: "bad" }), feedback({ proposalId: "<script>" }), feedback({ feedback: { draft: routineFeedbackDraft(proposal), issues: [] } })]) {
    assert.equal(parseRoutineFeedbackEvent(value), null);
  }
});
