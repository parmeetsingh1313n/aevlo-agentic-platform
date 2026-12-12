import { isAgentId, isAgentVersion } from "./agent-validation";
import { parseRoutineProposal, type RoutineBrowser, type RoutineProposal, type RoutineSchedule, type ToolSuggestion } from "./agent-routine";
import type { ToolCatalogItem } from "./tool-catalog";
import { sameRoutineBrowserBinding } from "./routine-browser-binding";
export type { RoutineSchedule } from "./agent-routine";

// Persisted legacy rows use SQL null; reviewed drafts represent that as omission.
export type RoutineFields = { name: string; goal: string; instructions: string; schedule: RoutineSchedule; tools: string[]; browser?: RoutineBrowser | null };
export type RoutineRecordSummary = RoutineFields & {
  routineId: string; agentId: string; isActive: boolean; nextRunAt: Date | string | null; createdAt: Date | string; version: string;
};
export type RoutineSummary = Omit<RoutineRecordSummary, "tools" | "nextRunAt" | "createdAt" | "browser"> & {
  tools: ToolSuggestion[]; nextRunAt: string | null; createdAt: string; browser?: RoutineBrowser;
};
export type CreateRoutineInput = RoutineFields & { agentId: string; routineId: string };
export type UpdateRoutineInput = { agentId: string; routineId: string; expectedVersion: string } &
  ({ routine: RoutineFields; isActive?: never } | { isActive: boolean; routine?: never });
export type DeleteRoutineInput = { agentId: string; routineId: string; expectedVersion: string };

export class RoutineError extends Error {
  constructor(message: string, readonly status: number, readonly code = "ROUTINE_REQUEST_FAILED") {
    super(message); this.name = "RoutineError";
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RoutineError("Send valid routine details.", 400);
  return value as Record<string, unknown>;
}
function keys(input: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new RoutineError("Send valid routine details.", 400);
}
export function routineAgentId(value: unknown): string {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isAgentId(id)) throw new RoutineError("Choose a valid agent.", 400);
  return id;
}
function routineId(value: unknown): string {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isAgentId(id)) throw new RoutineError("Choose a valid routine.", 400);
  return id;
}
function expectedVersion(value: unknown): string {
  if (!isAgentVersion(value)) throw new RoutineError("Reload the routine before changing it.", 400);
  return value;
}
function fields(value: unknown): { proposal: RoutineProposal; value: RoutineFields } {
  const proposal = parseRoutineProposal(value);
  if (!proposal) throw new RoutineError("Check the routine name, instructions, schedule and required tools.", 400, "INVALID_ROUTINE");
  return { proposal, value: { name: proposal.name, goal: proposal.goal, instructions: proposal.instructions,
    schedule: { ...proposal.schedule, days: [...proposal.schedule.days].sort((a, b) => a - b) },
    tools: proposal.tools.map((tool) => tool.slug).sort(), ...(proposal.browser ? { browser: proposal.browser } : {}) } };
}
export function validateCreateRoutineInput(body: unknown): CreateRoutineInput {
  const input = object(body); keys(input, ["agentId", "routine"]);
  const parsed = fields(input.routine);
  if ("edit" in parsed.proposal) throw new RoutineError("Use Update to save changes to this routine.", 400);
  return { agentId: routineAgentId(input.agentId), routineId: routineId(parsed.proposal.id), ...parsed.value };
}
export function validateUpdateRoutineInput(body: unknown): UpdateRoutineInput {
  const input = object(body); keys(input, ["agentId", "routineId", "expectedVersion", "routine", "isActive"]);
  const base = { agentId: routineAgentId(input.agentId), routineId: routineId(input.routineId), expectedVersion: expectedVersion(input.expectedVersion) };
  if (Object.hasOwn(input, "routine") === Object.hasOwn(input, "isActive")) throw new RoutineError("Choose a routine update or an activation change.", 400);
  if (Object.hasOwn(input, "routine")) return { ...base, routine: fields(input.routine).value };
  if (typeof input.isActive !== "boolean") throw new RoutineError("Choose whether the routine is active.", 400);
  return { ...base, isActive: input.isActive };
}
export function validateDeleteRoutineInput(body: unknown): DeleteRoutineInput {
  const input = object(body); keys(input, ["agentId", "routineId", "expectedVersion"]);
  return { agentId: routineAgentId(input.agentId), routineId: routineId(input.routineId), expectedVersion: expectedVersion(input.expectedVersion) };
}
export function sameRoutineSchedule(record: RoutineSchedule, desired: RoutineSchedule): boolean {
  return record.frequency === desired.frequency && record.startDate === desired.startDate &&
    record.time === desired.time && record.timezone === desired.timezone &&
    record.monthDay === desired.monthDay && (record.repeatEvery ?? 1) === (desired.repeatEvery ?? 1) &&
    record.endDate === desired.endDate && JSON.stringify([...record.days].sort()) === JSON.stringify([...desired.days].sort());
}
export function sameRoutineFields(record: RoutineFields, desired: RoutineFields): boolean {
  return record.name === desired.name && record.goal === desired.goal && record.instructions === desired.instructions &&
    sameRoutineSchedule(record.schedule, desired.schedule) && sameRoutineBrowser(record.browser, desired.browser) && JSON.stringify([...record.tools].sort()) === JSON.stringify([...desired.tools].sort());
}
export function sameRoutineBrowser(record: RoutineBrowser | null | undefined, desired: RoutineBrowser | null | undefined): boolean {
  if (!record || !desired) return !record && !desired;
  return record.provider === desired.provider && record.maxActions === desired.maxActions && record.timeoutSeconds === desired.timeoutSeconds && sameRoutineBrowserBinding(record.binding, desired.binding);
}
export function routineSummary(record: RoutineRecordSummary, catalog: ToolCatalogItem[]): RoutineSummary {
  const { tools, nextRunAt, createdAt, browser, ...fields } = record;
  return { ...fields, ...(browser ? { browser } : {}), nextRunAt: nextRunAt === null ? null : new Date(nextRunAt).toISOString(), createdAt: new Date(createdAt).toISOString(),
    tools: tools.map((slug) => {
      const item = catalog.find((tool) => tool.slug === slug);
      return { slug, name: item?.name ?? slug, description: item?.description ?? "This integration is unavailable.", reason: "Required by this routine." };
    }) };
}

// Covers the complete bounded binding and display-tool contract, including
// six-byte JSON escapes, while still limiting an untrusted request stream.
const MAX_ROUTINE_REQUEST_BYTES = 384 * 1024;
export async function readRoutineBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_ROUTINE_REQUEST_BYTES) throw new RoutineError("Routine details are too large.", 413);
  if (!request.body) throw new RoutineError("Send valid routine details.", 400);
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > MAX_ROUTINE_REQUEST_BYTES) { await reader.cancel(); throw new RoutineError("Routine details are too large.", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new RoutineError("Send valid routine details.", 400); }
}
