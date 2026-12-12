import { isAgentId } from "./agent-validation";
import { getPreviewMessageContent, MAX_ASSISTANT_MESSAGE_LENGTH, MAX_CHAT_HISTORY_LENGTH, MAX_PREVIEW_MESSAGES, MAX_PREVIEW_MESSAGE_LENGTH, type PreviewMessage } from "./agent-preview";
import { parseAgentInteraction } from "./agent-interaction";
import { parseDisplaySuggestions, parseRoutineProposal } from "./agent-routine";
import { parseAgentContinuation, type AgentContinuation } from "./agent-continuation-client";
import { parseRoutineEditFeedback } from "./agent-routine-feedback";
import { parseBrowserRoutineCapture } from "./routine-capture";
import { executionModeSchema, historicalExecutionModeSchema, isRetiredExecutionMode, executionSelectionText, parseExecutionChoice, parseExecutionTask, parseHistoricalExecutionChoice, parseHistoricalExecutionTask, type HistoricalExecutionTask, type HistoricalExecutionMode, type ExecutionMode } from "./agent-execution-choice";
import { parseHistoricalBrowserLoginChallenge } from "./browser-login-types";

export const HISTORY_RETENTION_MS = 3 * 24 * 60 * 60_000;
export const CHAT_PENDING_TIMEOUT_MS = 23 * 60_000;
export const EXECUTION_CHOICE_TIMEOUT_MS = 30 * 60_000;
export const EXECUTION_CHOICE_UNAVAILABLE_MESSAGE = "This method choice is no longer available. Start a new conversation and resend your full task to choose a method again.";

/** Local preview cards have no saved timestamp; the server validates saved choices. */
export function isExecutionChoiceExpired(message: PreviewMessage, now = Date.now()): boolean {
  if (message.executionChoice?.retired) return true;
  if (!message.executionChoice || !message.createdAt) return false;
  const age = now - Date.parse(message.createdAt);
  return !Number.isFinite(age) || age < 0 || age >= EXECUTION_CHOICE_TIMEOUT_MS;
}
export type SavedChatMessage = PreviewMessage & { createdAt: string; executionPreference?: HistoricalExecutionMode; executionContext?: HistoricalExecutionTask; source?: { type: "routine"; runId: string; name: string } };
export type ChatHistorySnapshot = {
  revision: string;
  messages: SavedChatMessage[];
  pending: boolean;
  pendingRequestId?: string;
  error: string;
  retryable: boolean;
  editRoutineId?: string;
  waitingForTools?: AgentContinuation;
};

/** Caller supplies saved owner-verified history; remembered methods grant no task authority. */
export function resolveConversationExecutionPreference(messages: SavedChatMessage[]): ExecutionMode | null {
  const turns = messages.filter(message => !message.source && !message.example);
  for (let index = turns.length - 1; index >= 0; index--) {
    const message = turns[index];
    // A retired remembered selection is a boundary: never silently recover an
    // older local preference or convert its original scope into a cloud task.
    if (isRetiredExecutionMode(message.executionPreference) || isRetiredExecutionMode(message.executionTask?.mode) ||
      isRetiredExecutionMode(message.executionContext?.mode) || message.executionChoice?.options.some(option => isRetiredExecutionMode(option.id))) return null;
    if (message.role === "assistant" && !message.routine) {
      const preference = executionModeSchema.safeParse(message.executionPreference);
      if (preference.success) return preference.data;
      const task = parseExecutionTask(message.executionTask);
      if (task && !task.connectedTools && !task.methodPending) return task.mode;
    }
    if (message.role !== "user" || message.routineEditFeedback) continue;
    const context = parseExecutionTask(message.executionContext);
    if (context && !context.connectedTools && !context.methodPending) return context.mode;
    const previous = turns[index - 1];
    const choice = previous?.role === "assistant" ? parseExecutionChoice(previous.executionChoice) : null;
    const option = choice?.options.find(option => option.available && message.text === executionSelectionText(option.id));
    if (option) return option.id;
  }
  return null;
}

/** Only a trusted, safely failed method click can reopen its original choice. */
export function getFailedExecutionSelection(history: Pick<ChatHistorySnapshot, "pending" | "error" | "retryable" | "editRoutineId"> & { messages: PreviewMessage[] }): { choiceId: string; mode: ExecutionMode } | null {
  if (history.pending || !history.error || !history.retryable || history.editRoutineId) return null;
  const turns = history.messages.filter(message => !message.source && !message.example);
  const selection = turns.at(-1), card = turns.at(-2);
  if (selection?.role !== "user" || selection.automatic !== true || selection.routineEditFeedback || card?.role !== "assistant" || !card.executionChoice) return null;
  const choice = parseExecutionChoice(card.executionChoice);
  const option = choice?.options.find(option => option.available && selection.text === executionSelectionText(option.id));
  return option ? { choiceId: card.executionChoice.id, mode: option.id } : null;
}

/** Validate restored display data without granting model or execution authority. */
export function parseChatHistorySnapshot(value: unknown): ChatHistorySnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!isAgentId(item.revision) || !Array.isArray(item.messages) || item.messages.length > MAX_PREVIEW_MESSAGES ||
    typeof item.pending !== "boolean" || typeof item.error !== "string" || item.error.length > 1000 || typeof item.retryable !== "boolean" ||
    item.editRoutineId !== undefined && !isAgentId(item.editRoutineId) ||
    item.pendingRequestId !== undefined && (!item.pending || !isAgentId(item.pendingRequestId))) return null;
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
    const routineCapture = m.routineCapture === undefined ? undefined : parseBrowserRoutineCapture(m.routineCapture);
    const suggestedTools = m.suggestedTools === undefined ? undefined : parseDisplaySuggestions(m.suggestedTools);
    const routineEditFeedback = m.routineEditFeedback === undefined ? undefined : parseRoutineEditFeedback(m.routineEditFeedback);
    const executionChoice = m.executionChoice === undefined ? undefined : parseHistoricalExecutionChoice(m.executionChoice);
    const executionTask = m.executionTask === undefined ? undefined : parseHistoricalExecutionTask(m.executionTask);
    const executionContext = m.executionContext === undefined ? undefined : parseHistoricalExecutionTask(m.executionContext);
    const executionPreference = m.executionPreference === undefined ? undefined : historicalExecutionModeSchema.safeParse(m.executionPreference);
    const browserLogin = m.browserLogin === undefined ? undefined : parseHistoricalBrowserLoginChallenge(m.browserLogin);
    if (interaction === null || routine === null || routineCapture === null || suggestedTools === null || routineEditFeedback === null || executionChoice === null || executionTask === null || executionContext === null || executionPreference && !executionPreference.success || browserLogin === null ||
      routineCapture && (m.role !== "assistant" || interaction || routine || suggestedTools || executionChoice || browserLogin || m.source) ||
      browserLogin && (m.role !== "assistant" || interaction || routine || suggestedTools || executionChoice) ||
      executionTask && (m.role !== "assistant" || executionChoice || routine) ||
      executionContext && (m.role !== "user" || routineEditFeedback) ||
      executionPreference && (m.role !== "assistant" || routine) ||
      m.automatic !== undefined && m.automatic !== true || m.role === "user" && (interaction || routine || suggestedTools || executionChoice) ||
      m.role === "assistant" && routineEditFeedback || interaction && (routine || suggestedTools || executionChoice) || executionChoice && (routine || suggestedTools)) return null;
    let source: SavedChatMessage["source"];
    if (m.source !== undefined) {
      if (!m.source || typeof m.source !== "object" || Array.isArray(m.source)) return null;
      const s = m.source as Record<string, unknown>;
      if (s.type !== "routine" || !isAgentId(s.runId) || typeof s.name !== "string" || !s.name.trim() || s.name.length > 120 ||
        m.role !== "assistant" || interaction || routine || suggestedTools || executionChoice || executionTask || executionContext || executionPreference || browserLogin?.retired) return null;
      source = { type: "routine", runId: s.runId, name: s.name };
    } else {
      if (m.role === "assistant" && expected !== "assistant") return null;
      expected = m.role === "user" ? "assistant" : "user";
    }
    const message: SavedChatMessage = { id: m.id as number, role: m.role as "user" | "assistant", text: m.text, example: false, createdAt: m.createdAt,
      ...(m.automatic ? { automatic: true } : {}), ...(routineEditFeedback ? { routineEditFeedback } : {}),
      ...(interaction ? { interaction } : {}), ...(routine ? { routine } : {}), ...(routineCapture ? { routineCapture } : {}), ...(suggestedTools ? { suggestedTools } : {}), ...(executionChoice ? { executionChoice } : {}), ...(executionTask ? { executionTask } : {}), ...(executionContext ? { executionContext } : {}), ...(executionPreference?.success ? { executionPreference: executionPreference.data } : {}), ...(browserLogin ? { browserLogin } : {}), ...(source ? { source } : {}) };
    length += getPreviewMessageContent(message).length;
    if (length > MAX_CHAT_HISTORY_LENGTH || getPreviewMessageContent(message).length > (message.role === "user" ? MAX_PREVIEW_MESSAGE_LENGTH : MAX_ASSISTANT_MESSAGE_LENGTH)) return null;
    messages.push(message);
  }
  if (item.pending && expected !== "assistant") return null;
  const waitingForTools = item.waitingForTools === undefined ? undefined : parseAgentContinuation(item.waitingForTools, [...messages].reverse().find((m) => !m.source)?.suggestedTools);
  if (waitingForTools === null || waitingForTools && (item.pending || item.editRoutineId || item.error)) return null;
  return { revision: item.revision, messages, pending: item.pending, error: item.error, retryable: item.retryable,
    ...(item.pendingRequestId ? { pendingRequestId: item.pendingRequestId as string } : {}),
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
    const lastUser = messages.findLast(message => message.role === "user" && !message.source);
    const removable = retained.findIndex((group) => !(group.length === 1 && group[0].id === lastUser?.id));
    if (removable < 0) break;
    const [removed] = retained.splice(removable, 1); count -= removed.length;
    length -= removed.reduce((sum, m) => sum + getPreviewMessageContent(m).length, 0);
  }
  return retained.flat().sort((a, b) => a.id - b.id);
}
