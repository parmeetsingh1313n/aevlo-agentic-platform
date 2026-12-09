import { parseRoutineEditFeedback, type RoutineEditFeedback } from "./agent-routine-feedback";
import type { RoutineDraft, RoutineProposal } from "./agent-routine";
import { sameRoutineSchedule, type RoutineSummary } from "./agent-routines-validation";
import { isAgentId } from "./agent-validation";
import { nextRoutineRun } from "./routine-schedule";

export const ROUTINE_EDIT_FEEDBACK_EVENT = "aevlo:routine-edit-feedback";
export type RoutineFeedbackEvent = { agentId: string; routineId: string; proposalId: string; feedback: RoutineEditFeedback };

export function routineFeedbackDraft(proposal: RoutineProposal): RoutineDraft {
  return { name: proposal.name, goal: proposal.goal, instructions: proposal.instructions, schedule: proposal.schedule,
    tools: proposal.tools.map(({ slug, reason }) => ({ slug, reason })), ...(proposal.browser ? { browser: proposal.browser } : {}) };
}

export function parseRoutineFeedbackEvent(value: unknown): RoutineFeedbackEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  const feedback = parseRoutineEditFeedback(event.feedback);
  if (!isAgentId(event.agentId) || !isAgentId(event.routineId) || typeof event.proposalId !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(event.proposalId) || !feedback) return null;
  return { agentId: event.agentId, routineId: event.routineId, proposalId: event.proposalId, feedback };
}

/** An elapsed saved schedule is valid for content edits; changed timing needs a future run. */
export function routineEditDraftIssues(proposal: RoutineProposal, current: RoutineSummary | undefined, now = new Date()): RoutineEditFeedback["issues"] {
  if (!proposal.edit || !current) return [];
  const issues: RoutineEditFeedback["issues"] = [];
  if (!sameRoutineSchedule(proposal.schedule, current.schedule) && !nextRoutineRun(proposal.schedule, now)) {
    issues.push({ severity: "error", code: "INVALID_ROUTINE_SCHEDULE", message: "This schedule has no future run. Choose a future start date or time." });
  }
  const savedAddresses = current.instructions.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi) ?? [];
  const maskedDestination = /\b(?:to|recipients?(?:[_ -]emails?)?|cc|bcc)\s*[:=]?\s*["'“‘]?\[REDACTED\]/i.test(proposal.instructions);
  if (maskedDestination && savedAddresses.some((address) => !proposal.instructions.includes(address))) {
    issues.push({ severity: "error", code: "ROUTINE_RECIPIENT_PLACEHOLDER", message: "The draft contains [REDACTED] in place of saved email routing details. Use the recipient required by the requested edit." });
  }
  return issues;
}
