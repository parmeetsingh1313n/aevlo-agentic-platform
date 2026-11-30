import { isAgentId } from "./agent-validation";
import { getPreviewMessageContent, MAX_ASSISTANT_MESSAGE_LENGTH, MAX_CHAT_HISTORY_LENGTH, MAX_PREVIEW_MESSAGES, MAX_PREVIEW_MESSAGE_LENGTH, type PreviewMessage } from "./agent-preview";
import { parseAgentInteraction } from "./agent-interaction";
import { parseDisplaySuggestions, parseRoutineProposal } from "./agent-routine";
import { parseAgentContinuation, type AgentContinuation } from "./agent-continuation-client";
import { parseRoutineEditFeedback } from "./agent-routine-feedback";

export const HISTORY_RETENTION_MS = 3 * 24 * 60 * 60_000;
export const CHAT_PENDING_TIMEOUT_MS = 5 * 60_000;
export type SavedChatMessage = PreviewMessage & { createdAt: string; source?: { type: "routine"; runId: string; name: string } };
export type ChatHistorySnapshot = {
  revision: string;
  messages: SavedChatMessage[];
  pending: boolean;
  error: string;
  retryable: boolean;
  editRoutineId?: string;
  waitingForTools?: AgentContinuation;
};

/** Validate restored display data without granting model or execution authority. */
export function parseChatHistorySnapshot(value: unknown): ChatHistorySnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!isAgentId(item.revision) || !Array.isArray(item.messages) || item.messages.length > MAX_PREVIEW_MESSAGES ||
    typeof item.pending !== "boolean" || typeof item.error !== "string" || item.error.length > 1000 || typeof item.retryable !== "boolean" ||
    item.editRoutineId !== undefined && !isAgentId(item.editRoutineId)) return null;
  const messages: SavedChatMessage[] = [];
  let length = 0, expected: "user" | "assistant" = "user", previousId = 0;
  for (const value of item.messages) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const m = value as Record<string, unknown>;
    if (!Number.isSafeInteger(m.id) || (m.id as number) <= previousId || m.example !== false ||
      !["user", "assistant"].includes(m.role as string) || typeof m.text !== "string" || !m.text.trim() ||
      typeof m.createdAt !== "string" || !Number.isFinite(Date.parse(m.createdAt)) ||
      m.text.length > (m.role === "user" ? MAX_PREVIEW_MESSAGE_LENGTH : MAX_ASSISTANT_MESSAGE_LENGTH)) return null;
    previousId = m.id as number;
    const interaction = m.interaction === undefined ? undefined : parseAgentInteraction(m.interaction);
    const routine = m.routine === undefined ? undefined : parseRoutineProposal(m.routine);
    const suggestedTools = m.suggestedTools === undefined ? undefined : parseDisplaySuggestions(m.suggestedTools);
    const routineEditFeedback = m.routineEditFeedback === undefined ? undefined : parseRoutineEditFeedback(m.routineEditFeedback);
    if (interaction === null || routine === null || suggestedTools === null || routineEditFeedback === null ||
      m.automatic !== undefined && m.automatic !== true || m.role === "user" && (interaction || routine || suggestedTools) ||
      m.role === "assistant" && routineEditFeedback || interaction && (routine || suggestedTools)) return null;
    let source: SavedChatMessage["source"];
    if (m.source !== undefined) {
      if (!m.source || typeof m.source !== "object" || Array.isArray(m.source)) return null;
      const s = m.source as Record<string, unknown>;
      if (s.type !== "routine" || !isAgentId(s.runId) || typeof s.name !== "string" || !s.name.trim() || s.name.length > 120 ||
        m.role !== "assistant" || interaction || routine || suggestedTools) return null;
      source = { type: "routine", runId: s.runId, name: s.name };
    } else {
      if (m.role !== expected) return null;
      expected = expected === "user" ? "assistant" : "user";
    }
    const message: SavedChatMessage = { id: m.id as number, role: m.role as "user" | "assistant", text: m.text, example: false, createdAt: m.createdAt,
      ...(m.automatic ? { automatic: true } : {}), ...(routineEditFeedback ? { routineEditFeedback } : {}),
      ...(interaction ? { interaction } : {}), ...(routine ? { routine } : {}), ...(suggestedTools ? { suggestedTools } : {}), ...(source ? { source } : {}) };
    length += getPreviewMessageContent(message).length;
    if (length > MAX_CHAT_HISTORY_LENGTH || getPreviewMessageContent(message).length > (message.role === "user" ? MAX_PREVIEW_MESSAGE_LENGTH : MAX_ASSISTANT_MESSAGE_LENGTH)) return null;
    messages.push(message);
  }
  if (item.pending && expected !== "assistant") return null;
  const waitingForTools = item.waitingForTools === undefined ? undefined : parseAgentContinuation(item.waitingForTools, [...messages].reverse().find((m) => !m.source)?.suggestedTools);
  if (waitingForTools === null || waitingForTools && (item.pending || item.editRoutineId || item.error)) return null;
  return { revision: item.revision, messages, pending: item.pending, error: item.error, retryable: item.retryable,
    ...(item.editRoutineId ? { editRoutineId: item.editRoutineId as string } : {}), ...(waitingForTools ? { waitingForTools } : {}) };
}

/** Retain complete turns and standalone routine outputs, never an orphan reply. */
export function retainChatMessages(messages: SavedChatMessage[], now: Date): SavedChatMessage[] {
  const cutoff = now.getTime() - HISTORY_RETENTION_MS;
  const groups: SavedChatMessage[][] = [];
  let current: SavedChatMessage[] | null = null;
  for (const message of messages) {
    if (message.source) groups.push([message]);
    else if (message.role === "user") { current = [message]; groups.push(current); }
    else if (current) { current.push(message); current = null; }
  }
  const retained = groups.filter((group) => group.some((m) => Date.parse(m.createdAt) > cutoff));
  let count = retained.reduce((sum, group) => sum + group.length, 0);
  let length = retained.reduce((sum, group) => sum + group.reduce((s, m) => s + getPreviewMessageContent(m).length, 0), 0);
  while (retained.length && (count > MAX_PREVIEW_MESSAGES || length > MAX_CHAT_HISTORY_LENGTH)) {
    // A background result can arrive while a user request is pending. Keep
    // that unanswered message even when many routine results fill the document.
    const removable = retained.findIndex((group) => !(group.length === 1 && group[0].role === "user" && !group[0].source));
    if (removable < 0) break;
    const [removed] = retained.splice(removable, 1); count -= removed.length;
    length -= removed.reduce((sum, m) => sum + getPreviewMessageContent(m).length, 0);
  }
  return retained.flat().sort((a, b) => a.id - b.id);
}
