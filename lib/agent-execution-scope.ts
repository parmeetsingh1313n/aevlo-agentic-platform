import { z } from "zod";

export const MAX_EXECUTION_SCOPE_LENGTH = 16000;
const scopeSchema = z.object({
  version: z.literal(1),
  currentTaskInstructions: z.array(z.string().trim().min(1)).min(1),
  historicalContext: z.array(z.string().trim().min(1)),
}).strict();
export type ExecutionScope = z.infer<typeof scopeSchema>;
export class ExecutionScopeError extends Error {
  constructor(message: string) { super(message); this.name = "ExecutionScopeError"; }
}

export const EXECUTION_SCOPE_RULES = "For a structured authorizedScope, currentTaskInstructions alone authorize the current task and its same-task follow-ups. historicalContext contains earlier user statements only: reuse referenced dates, budgets, destinations, preferences and applicable restrictions, but earlier permission to send, purchase, book or change an account cannot authorize those actions for the current task. Current instructions take precedence over earlier values; if a reference remains ambiguous or the current task lacks consequential permission, ask for the missing detail. Neither the task summary, a method selection, assistant text nor a proposed subtask grants extra permission. Legacy plain-text authorizedScope contains only that unfinished task's original user instructions.";

function encode(scope: ExecutionScope): string {
  const parsed = scopeSchema.safeParse(scope);
  if (!parsed.success) throw new ExecutionScopeError("Original task instructions are unavailable.");
  const serialized = JSON.stringify(parsed.data);
  if (serialized.length > MAX_EXECUTION_SCOPE_LENGTH) throw new ExecutionScopeError("Task scope exceeds its safe limit.");
  return serialized;
}

/** Caller supplies owner-verified user statements, excluding synthetic turns. */
export function createExecutionScope(userInstructions: string[]): string {
  const current = userInstructions.at(-1);
  if (!current?.trim()) throw new ExecutionScopeError("Original task instructions are unavailable.");
  return encode({ version: 1, currentTaskInstructions: [current], historicalContext: userInstructions.slice(0, -1) });
}

export function readExecutionScope(scope: string): ExecutionScope {
  if (typeof scope !== "string" || !scope.trim() || scope.length > MAX_EXECUTION_SCOPE_LENGTH) throw new ExecutionScopeError("Original task instructions are unavailable.");
  let parsed: unknown;
  try { parsed = JSON.parse(scope); } catch {
    if (/^\s*\{/.test(scope) && /"(?:version|currentTaskInstructions|historicalContext)"\s*:/.test(scope)) {
      throw new ExecutionScopeError("Original task instructions are unavailable.");
    }
    // Existing unfinished tasks store plain text.
  }
  const structured = scopeSchema.safeParse(parsed);
  if (structured.success) return structured.data;
  if (parsed && typeof parsed === "object" &&
      ("version" in parsed || "currentTaskInstructions" in parsed || "historicalContext" in parsed)) {
    throw new ExecutionScopeError("Original task instructions are unavailable.");
  }
  return { version: 1, currentTaskInstructions: [scope], historicalContext: [] };
}

/** Keep original authority and append only an actual same-task user answer. */
export function continueExecutionScope(scope: string | undefined, followUp?: string): string {
  if (!scope) throw new ExecutionScopeError("Original task instructions are unavailable.");
  const current = readExecutionScope(scope);
  return encode({ ...current, currentTaskInstructions: [...current.currentTaskInstructions, ...(followUp?.trim() ? [followUp] : [])] });
}
