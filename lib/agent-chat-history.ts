import { isAgentId } from "./agent-validation";
import { isDocumentSelection } from "./knowledge-files";
import { browserTargetSchema } from "./browser-types";
import { getPreviewMessageContent, MAX_ASSISTANT_MESSAGE_LENGTH, MAX_CHAT_HISTORY_LENGTH, MAX_PREVIEW_MESSAGES, MAX_PREVIEW_MESSAGE_LENGTH, type PreviewMessage } from "./agent-preview";
import { parseAgentInteraction } from "./agent-interaction";
import { parseDisplaySuggestions, parseRoutineProposal } from "./agent-routine";
import { parseAgentContinuation, type AgentContinuation } from "./agent-continuation-client";
import { parseRoutineEditFeedback } from "./agent-routine-feedback";
import { parseBrowserRoutineCapture } from "./routine-capture";
import { executionModeSchema, historicalExecutionModeSchema, isRetiredExecutionMode, executionSelectionText, parseExecutionChoice, parseExecutionTask, parseHistoricalExecutionChoice, parseHistoricalExecutionTask, type HistoricalExecutionTask, type HistoricalExecutionMode, type ExecutionMode } from "./agent-execution-choice";
import { parseHistoricalBrowserLoginChallenge } from "./browser-login-types";
import { createExecutionScope, ExecutionScopeError } from "./agent-execution-scope";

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
export type ArchivedChatMessage = { id: number; role: "user" | "assistant"; content: string; createdAt: string; routineName: string | null };
export type ChatArchivePage = { messages: ArchivedChatMessage[]; nextCursor: number | null };
export type ChatSessionSummary = { id: string; title: string; updatedAt: string; hasArchive: boolean; summarizing: boolean };
export type ChatSessionPage = { activeId: string; sessions: ChatSessionSummary[]; nextCursor: number | null; memoryReview?: boolean };
export type ChatHistorySnapshot = {
  revision: string;
  sessionId?: string;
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
  if (!isAgentId(item.revision) || item.sessionId !== undefined && !isAgentId(item.sessionId) ||
    !Array.isArray(item.messages) || item.messages.length > MAX_PREVIEW_MESSAGES ||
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
    const target = browserTargetSchema.optional().safeParse(m.browserTarget);
    if (!target.success || target.data && m.role !== "user") return null;
    if (m.documentIds !== undefined && (m.role !== "user" || target.data ||
      !/^\/docs(?:\s|$)/i.test(m.text.trim()) || !isDocumentSelection(m.documentIds))) return null;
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
      ...(target.data ? { browserTarget: target.data } : {}),
      ...(m.documentIds ? { documentIds: m.documentIds } : {}),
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
    ...(isAgentId(item.sessionId) ? { sessionId: item.sessionId } : {}),
    ...(item.pendingRequestId ? { pendingRequestId: item.pendingRequestId as string } : {}),
    ...(item.editRoutineId ? { editRoutineId: item.editRoutineId as string } : {}), ...(waitingForTools ? { waitingForTools } : {}) };
}

/** Bound only the active context. The caller saves every displaced turn before replacing it. */
export function splitChatMessages<T extends PreviewMessage>(messages: T[], reserveReply = false) {
  const groups: T[][] = [];
  let current: T[] | null = null;
  for (const message of messages) {
    if (message.source) groups.push([message]);
    else if (message.role === "user") { current = [message]; groups.push(current); }
    else if (current) { current.push(message); current = null; }
    else groups.push([message]);
  }
  // Background results must never displace a pending request or its latest reply.
  const latestTurn = groups.findLast(group => group[0].role === "user");
  const archive = new Set<T>();
  const maxMessages = MAX_PREVIEW_MESSAGES - (reserveReply ? 1 : 0);
  const maxLength = MAX_CHAT_HISTORY_LENGTH - (reserveReply ? MAX_ASSISTANT_MESSAGE_LENGTH : 0);
  let length = messages.reduce((total, message) => total + getPreviewMessageContent(message).length, 0);
  const fitsExecutionScope = () => {
    const instructions = messages.filter(message => !archive.has(message) && message.role === "user" && !message.automatic && !message.routineEditFeedback)
      .map(message => message.text);
    if (!instructions.length) return true;
    try {
      createExecutionScope(instructions);
      return true;
    } catch (error) {
      if (error instanceof ExecutionScopeError) return false;
      throw error;
    }
  };
  for (const group of groups) {
    if (messages.length - archive.size <= maxMessages && length <= maxLength && fitsExecutionScope()) break;
    if (group === latestTurn) continue;
    for (const message of group) {
      archive.add(message);
      length -= getPreviewMessageContent(message).length;
    }
  }
  return { active: messages.filter(message => !archive.has(message)), archived: messages.filter(message => archive.has(message)) };
}
