import { isDocumentSelection } from "./knowledge-files";
import { containsCredentialAssignment, redactPrivateUrlSecrets } from "./credential-privacy";
import { isAgentId } from "./agent-validation";
import { browserTargetSchema, type BrowserTarget } from "./browser-types";
import { MAX_ASSISTANT_MESSAGE_LENGTH, MAX_CHAT_HISTORY_LENGTH, MAX_PREVIEW_MESSAGE_LENGTH, MAX_PREVIEW_MESSAGES } from "./agent-preview";
import { validTimezone } from "./agent-routine";
import { parseRoutineEditFeedback, type RoutineEditFeedback } from "./agent-routine-feedback";
import { executionModeSchema, type ExecutionMode } from "./agent-execution-choice";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type AgentChatInput = { agentId: string; messages: ChatMessage[]; timezone: string; documentIds?: string[]; browserTarget?: BrowserTarget; editRoutineId?: string; routineEditFeedback?: RoutineEditFeedback; continuationId?: string; cancelContinuationId?: string; cancelRequestId?: string; historyRevision?: string; requestId?: string; executionChoiceId?: string; executionMode?: ExecutionMode; steeringRequestId?: string };
export const MAX_CHAT_REQUEST_BYTES = 400_000;

export class AgentChatError extends Error {
  constructor(message: string, readonly status: number, readonly retryable = true) {
    super(message);
    this.name = "AgentChatError";
  }
}

export function validateAgentChatInput(body: unknown): AgentChatInput | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const agentId = typeof input.agentId === "string" ? input.agentId.trim().toLowerCase() : "";
  if (!isAgentId(agentId)) return null;
  if (input.cancelRequestId !== undefined) {
    if (!isAgentId(input.cancelRequestId) || input.historyRevision !== undefined && !isAgentId(input.historyRevision) ||
      Object.keys(input).some(field => !["agentId", "cancelRequestId", "historyRevision"].includes(field))) return null;
    return { agentId, messages: [], timezone: "UTC", cancelRequestId: input.cancelRequestId as string,
      ...(input.historyRevision ? { historyRevision: input.historyRevision as string } : {}) };
  }
  if (input.historyRevision !== undefined && (!isAgentId(input.historyRevision) || !isAgentId(input.requestId)) ||
    input.requestId !== undefined && !isAgentId(input.requestId)) return null;
  const historyIdentity = { ...(input.historyRevision ? { historyRevision: input.historyRevision as string } : {}),
    ...(input.requestId ? { requestId: input.requestId as string } : {}) };
  if (input.executionChoiceId !== undefined || input.executionMode !== undefined) {
    const mode = executionModeSchema.safeParse(input.executionMode);
    if (!isAgentId(input.executionChoiceId) || !mode.success || Object.keys(input).some((field) => !["agentId", "executionChoiceId", "executionMode", "historyRevision", "requestId"].includes(field))) return null;
    return { agentId, messages: [], timezone: "UTC", executionChoiceId: input.executionChoiceId as string, executionMode: mode.data, ...historyIdentity };
  }
  if (input.continuationId !== undefined || input.cancelContinuationId !== undefined) {
    const key = input.continuationId !== undefined ? "continuationId" : "cancelContinuationId";
    if (Object.keys(input).some((field) => !["agentId", key, "historyRevision", "requestId"].includes(field))) return null;
    const id = typeof input[key] === "string" ? input[key].trim().toLowerCase() : "";
    if (!isAgentId(id)) return null;
    return { agentId, messages: [], timezone: "UTC", [key]: id, ...historyIdentity };
  }
  if (!Array.isArray(input.messages)) return null;
  const target = browserTargetSchema.optional().safeParse(input.browserTarget);
  if (!target.success || target.data && (input.editRoutineId || !input.historyRevision)) return null;
  if (input.steeringRequestId !== undefined && (!isAgentId(input.steeringRequestId) || !isAgentId(input.requestId) || input.steeringRequestId === input.requestId || input.editRoutineId !== undefined)) return null;
  if (input.timezone !== undefined && (typeof input.timezone !== "string" || !validTimezone(input.timezone))) return null;
  const editRoutineId = typeof input.editRoutineId === "string" ? input.editRoutineId.trim().toLowerCase() : undefined;
  if (input.editRoutineId !== undefined && (!editRoutineId || !isAgentId(editRoutineId))) return null;
  const routineEditFeedback = input.routineEditFeedback === undefined ? undefined : parseRoutineEditFeedback(input.routineEditFeedback);
  if (input.routineEditFeedback !== undefined && (!editRoutineId || !routineEditFeedback)) return null;
  if (routineEditFeedback?.issues.some(issue => containsCredentialAssignment(issue.message))) return null;
  const history = input.messages;
  // Failed unanswered messages remain context when the user sends a correction.
  if (!history.length || history.length >= MAX_PREVIEW_MESSAGES || history.at(-1)?.role !== "user") return null;
  const messages: ChatMessage[] = [];
  let length = 0;
  for (const [index, value] of history.entries()) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const message = value as Record<string, unknown>;
    const role = message.role;
    if (role !== "user" && role !== "assistant" || index === 0 && role !== "user" || role === "assistant" && history[index - 1]?.role !== "user") return null;
    const limit = role === "user" ? MAX_PREVIEW_MESSAGE_LENGTH : MAX_ASSISTANT_MESSAGE_LENGTH;
    if (message.role !== role || typeof message.content !== "string" || !message.content.trim() || message.content.length > limit) return null;
    // A caller can forge either role. Check the complete supplied transcript.
    const content = redactPrivateUrlSecrets(message.content);
    if (containsCredentialAssignment(content)) return null;
    length += content.length;
    if (length > MAX_CHAT_HISTORY_LENGTH - MAX_ASSISTANT_MESSAGE_LENGTH) return null;
    messages.push({ role, content });
  }
  const ids = input.documentIds;
  if (ids !== undefined && (!isDocumentSelection(ids) || target.data || editRoutineId || input.steeringRequestId ||
    !/^\/docs(?:\s|$)/i.test(messages.at(-1)!.content.trim()))) return null;
  return { agentId, messages, ...(ids ? { documentIds: ids } : {}), timezone: typeof input.timezone === "string" ? input.timezone : "UTC", ...(editRoutineId ? { editRoutineId } : {}),
    ...(target.data ? { browserTarget: target.data } : {}),
    ...(routineEditFeedback ? { routineEditFeedback } : {}), ...(input.steeringRequestId ? { steeringRequestId: input.steeringRequestId as string } : {}), ...historyIdentity };
}

/** Enforce a real body limit even when Content-Length is missing or inaccurate. */
export async function readAgentChatBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > MAX_CHAT_REQUEST_BYTES) throw new AgentChatError("This conversation is too large. Start a new conversation.", 413);
  if (!request.body) throw new AgentChatError("Send a valid conversation.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_CHAT_REQUEST_BYTES) {
        await reader.cancel();
        throw new AgentChatError("This conversation is too large. Start a new conversation.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new AgentChatError("Send a valid conversation.", 400); }
}
