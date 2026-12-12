import { isAgentId, isAgentVersion } from "./agent-validation";
import { RoutineError } from "./agent-routines-validation";
import { parseRoutineRunDetails, type RoutineRunDetails } from "./routine-run-details";

export const ROUTINE_RUN_STATUSES = ["queued", "running", "succeeded", "blocked", "failed", "uncertain", "cancelled"] as const;
export type RoutineRunStatus = typeof ROUTINE_RUN_STATUSES[number];
export const ROUTINE_RUN_LABELS: Record<RoutineRunStatus, string> = { queued: "Queued", running: "Running", succeeded: "Completed", blocked: "Needs attention", failed: "Failed", uncertain: "Outcome unconfirmed", cancelled: "Cancelled" };
export function routineRunChatText(name: string, status: RoutineRunStatus, response?: string | null, error?: string | null) {
  return `${name} · ${ROUTINE_RUN_LABELS[status]}\n\n${response || error || "This occurrence ended without a result."}`.slice(0, 16_000);
}
export type RoutineRunSummary = {
  runId: string; routineId: string; agentId: string; status: RoutineRunStatus; trigger: "manual" | "scheduled";
  name?: string;
  scheduledFor: string; createdAt: string; startedAt: string | null; finishedAt: string | null;
  response: string | null; error: string | null; code: string | null;
  details?: RoutineRunDetails | null;
};
export const ROUTINE_HISTORY_RETENTION_MS = 72 * 60 * 60_000;
export type RoutineHistoryCursor = { createdAt: string; runId: string };
export function routineHistoryCursor(value: unknown): RoutineHistoryCursor | null {
  if (typeof value !== "string" || value.length > 90) return null;
  const [createdAt, runId, extra] = value.split("|");
  if (extra !== undefined || !createdAt || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt || !isAgentId(runId)) return null;
  return { createdAt, runId };
}
export const formatRoutineHistoryCursor = (run: Pick<RoutineRunSummary, "createdAt" | "runId">) => `${new Date(run.createdAt).toISOString()}|${run.runId}`;
export type ManualRoutineRunInput = { runId: string; routineId: string; agentId: string; expectedVersion: string };

export function validateManualRoutineRun(value: unknown): ManualRoutineRunInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RoutineError("Choose a saved routine to run.", 400);
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !["runId", "routineId", "agentId", "expectedVersion"].includes(key)) ||
    !isAgentId(row.runId) || !isAgentId(row.routineId) || !isAgentId(row.agentId) || !isAgentVersion(row.expectedVersion)) {
    throw new RoutineError("Reload the saved routine before running it.", 400);
  }
  return row as ManualRoutineRunInput;
}

export function parseRoutineRun(value: unknown): RoutineRunSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  if (!isAgentId(row.runId) || !isAgentId(row.routineId) || !isAgentId(row.agentId) ||
    !ROUTINE_RUN_STATUSES.includes(row.status as RoutineRunStatus) || !["manual", "scheduled"].includes(String(row.trigger)) ||
    !date(row.scheduledFor) || !date(row.createdAt) || !(row.startedAt === null || date(row.startedAt)) || !(row.finishedAt === null || date(row.finishedAt)) ||
    !["response", "error", "code"].every((key) => row[key] === null || typeof row[key] === "string") ||
    typeof row.response === "string" && row.response.length > 16_000 || typeof row.error === "string" && row.error.length > 1000 || typeof row.code === "string" && row.code.length > 64 ||
    !(row.name === undefined || typeof row.name === "string" && row.name.trim().length > 0 && row.name.length <= 120)) return null;
  const details = row.details === undefined || row.details === null ? row.details : parseRoutineRunDetails(row.details);
  if (row.details !== undefined && row.details !== null && !details) return null;
  return { runId: row.runId, routineId: row.routineId, agentId: row.agentId, status: row.status, trigger: row.trigger,
    scheduledFor: row.scheduledFor, createdAt: row.createdAt, startedAt: row.startedAt, finishedAt: row.finishedAt,
    response: row.response, error: row.error, code: row.code, ...(row.name !== undefined ? { name: row.name } : {}),
    ...(details !== undefined ? { details } : {}) } as RoutineRunSummary;
}
