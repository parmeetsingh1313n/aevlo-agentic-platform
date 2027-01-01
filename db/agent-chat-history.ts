import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { db, agentChatArchive, agentChatCheckpoints, agentChatHistory, agentChatMemory, agentConfig, browserSessionSummaries, type AgentChatHistoryRecord } from "@/db";
import { redactConversationDetails } from "@/lib/agent-memory-context";
import { AgentChatError, type AgentChatInput, type ChatMessage } from "@/lib/agent-chat-validation";
import { CHAT_PENDING_TIMEOUT_MS, EXECUTION_CHOICE_TIMEOUT_MS, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, getFailedExecutionSelection, parseChatHistorySnapshot, splitChatMessages, type ChatArchivePage, type ChatHistorySnapshot, type SavedChatMessage } from "@/lib/agent-chat-history";
import { getPreviewMessageContent, isRetiredExecutionRetry, MAX_ASSISTANT_MESSAGE_LENGTH, MAX_PREVIEW_MESSAGES } from "@/lib/agent-preview";
import type { AgentReply } from "@/lib/agent-response";
import { discardAgentContinuation, revokeAgentContinuations, saveAgentContinuation, type AgentContinuationContext } from "@/db/agent-continuations";
import { executionSelectionText, isRetiredExecutionMode, parseExecutionChoice, parseExecutionTask, type ExecutionChoice, type ExecutionMode, type ExecutionTask } from "@/lib/agent-execution-choice";
import { validTimezone } from "@/lib/agent-routine";
import { isBrowserResumeAcknowledgement } from "@/lib/agent-browser-resume";
import { parseBrowserLoginChallenge, type BrowserLoginChallenge } from "@/lib/browser-login-types";

type HistoryDatabase = Pick<typeof db, "select" | "insert" | "update" | "transaction">;
type HistoryTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const ownerScope = (email: string, agentId: string) => and(eq(agentChatHistory.agentId, agentId), eq(agentChatHistory.userEmail, email.trim().toLowerCase()));
const unconfirmed = "This request stopped before its result was confirmed. Check connected services before repeating its work, or start a new conversation.";

export class ChatHistoryConflict extends AgentChatError {
  constructor(readonly history: ChatHistorySnapshot) { super("The saved conversation changed. Review the latest messages before continuing.", 409, false); }
}
export class ExecutionChoiceUnavailable extends AgentChatError {
  readonly code = "EXECUTION_CHOICE_UNAVAILABLE";
  constructor(readonly history: ChatHistorySnapshot) { super(EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, 409, false); }
}
export function chatHistorySnapshot(row: AgentChatHistoryRecord): ChatHistorySnapshot {
  const snapshot = { revision: row.revision, sessionId: row.sessionId, messages: row.messages, pending: Boolean(row.pendingRequestId), error: row.error, retryable: row.retryable,
    ...(row.pendingRequestId ? { pendingRequestId: row.pendingRequestId } : {}),
    ...(row.editRoutineId ? { editRoutineId: row.editRoutineId } : {}), ...(row.waitingForTools ? { waitingForTools: row.waitingForTools } : {}) };
  return parseChatHistorySnapshot(snapshot) ?? snapshot;
}
export async function lockHistory(email: string, agentId: string, transaction: HistoryTransaction): Promise<AgentChatHistoryRecord> {
  const owner = email.trim().toLowerCase();
  const [agent] = await transaction.select({ agentId: agentConfig.agentId }).from(agentConfig)
    .where(and(eq(agentConfig.agentId, agentId), eq(agentConfig.userEmail, owner))).limit(1);
  if (!agent) throw new AgentChatError("This agent is unavailable.", 404, false);
  await transaction.insert(agentChatHistory).values({ agentId, userEmail: owner, revision: randomUUID() }).onConflictDoNothing({ target: agentChatHistory.agentId });
  const [row] = await transaction.select().from(agentChatHistory).where(ownerScope(owner, agentId)).limit(1).for("update");
  if (!row) throw new AgentChatError("This agent is unavailable.", 404, false);
  return row;
}
async function recoverStaleRequest(row: AgentChatHistoryRecord, now: Date, transaction: HistoryTransaction): Promise<AgentChatHistoryRecord> {
  if (!Number.isFinite(now.getTime())) throw new Error("A valid history time is required.");
  if (!row.pendingRequestId || !row.pendingStartedAt || now.getTime() - row.pendingStartedAt.getTime() < CHAT_PENDING_TIMEOUT_MS) return row;
  const [updated] = await transaction.update(agentChatHistory).set({ revision: randomUUID(), updatedAt: now,
    pendingRequestId: null, pendingStartedAt: null, error: unconfirmed, retryable: false })
    .where(ownerScope(row.userEmail, row.agentId)).returning();
  return updated;
}

/** Move display content under the same row lock as the active history write.
 * No executable tasks, login challenges or continuation identities cross this boundary. */
async function archiveMessages(row: AgentChatHistoryRecord, messages: SavedChatMessage[], transaction: HistoryTransaction) {
  if (!messages.length) return;
  await transaction.insert(agentChatArchive).values(messages.map(message => ({
    userEmail: row.userEmail, agentId: row.agentId, sessionId: row.sessionId, role: message.role, content: getPreviewMessageContent(message),
    contextEligible: !message.source && !message.example && !message.automatic && !message.routineEditFeedback && !message.browserLogin && !message.executionChoice,
    createdAt: new Date(message.createdAt), runId: message.source?.runId, routineName: message.source?.name,
  })));
}
async function appendMessage(row: AgentChatHistoryRecord, message: SavedChatMessage, transaction: HistoryTransaction) {
  const { active, archived } = splitChatMessages([...row.messages, message]);
  await archiveMessages(row, archived, transaction);
  return active;
}
const archiveScope = (email: string, agentId: string) => and(eq(agentChatArchive.agentId, agentId), eq(agentChatArchive.userEmail, email.trim().toLowerCase()));
export async function getAgentChatArchive(email: string, agentId: string, before?: number, database: HistoryDatabase = db, sessionId?: string): Promise<ChatArchivePage> {
  const pageSize = 20;
  const { id, role, content, createdAt, routineName } = agentChatArchive;
  // A summary card is already visible in the active chat. Its archive copy
  // remains eligible for memory and becomes visible after a new chat starts.
  const visibleCard = database.select({ id: browserSessionSummaries.id }).from(browserSessionSummaries)
    .where(and(eq(browserSessionSummaries.archiveId, id), eq(browserSessionSummaries.agentId, agentId),
      eq(browserSessionSummaries.userEmail, email.trim().toLowerCase()), eq(browserSessionSummaries.archived, false)));
  const rows = await database.select({ id, role, content, createdAt, routineName }).from(agentChatArchive)
    .where(and(archiveScope(email, agentId), notExists(visibleCard), before === undefined ? undefined : lt(id, before),
      sessionId ? eq(agentChatArchive.sessionId, sessionId) : undefined))
    .orderBy(desc(id)).limit(pageSize + 1);
  const messages = rows.slice(0, pageSize).map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
  return { messages, nextCursor: rows.length > pageSize ? messages[pageSize - 1].id : null };
}
/** Keep the latest browser result available even if an otherwise successful
 * general-purpose compaction omits it. Fetch both in one owner-scoped read. */
export async function getAgentChatMemoryState(email: string, agentId: string, database: HistoryDatabase = db) {
  const owner = email.trim().toLowerCase();
  const latestBrowser = database.select({ content: agentChatArchive.content }).from(browserSessionSummaries)
    .innerJoin(agentChatArchive, eq(browserSessionSummaries.archiveId, agentChatArchive.id))
    .where(and(archiveScope(owner, agentId), eq(agentChatArchive.contextEligible, true),
      eq(browserSessionSummaries.agentId, agentId), eq(browserSessionSummaries.userEmail, owner)))
    .orderBy(desc(browserSessionSummaries.archiveId)).limit(1);
  const [memory] = await database.select({
    throughId: agentChatMemory.throughId, summary: agentChatMemory.summary,
    latestBrowser: sql<string | null>`(${latestBrowser})`,
  }).from(agentConfig).leftJoin(agentChatMemory, and(eq(agentChatMemory.agentId, agentConfig.agentId), eq(agentChatMemory.userEmail, agentConfig.userEmail)))
    .where(and(eq(agentConfig.agentId, agentId), eq(agentConfig.userEmail, owner))).limit(1);
  return memory && (memory.throughId !== null || memory.latestBrowser) ? { ...memory, summary: memory.summary ?? "" } : null;
}
// New session messages are already in the checkpoint chain. Only legacy
// history and separate browser receipts belong in the old compactor.
const legacyMemory = () => or(isNull(agentChatArchive.sessionId), sql`exists (select 1 from ${browserSessionSummaries}
  where ${browserSessionSummaries.archiveId} = ${agentChatArchive.id}
    and ${browserSessionSummaries.agentId} = ${agentChatArchive.agentId}
    and ${browserSessionSummaries.userEmail} = ${agentChatArchive.userEmail})`);
export async function getAgentChatMemoryBatch(email: string, agentId: string, afterId: number, database: HistoryDatabase = db) {
  return database.select({ id: agentChatArchive.id, role: agentChatArchive.role, content: agentChatArchive.content }).from(agentChatArchive)
    .where(and(archiveScope(email, agentId), legacyMemory(), eq(agentChatArchive.contextEligible, true), gt(agentChatArchive.id, afterId)))
    .orderBy(asc(agentChatArchive.id)).limit(MAX_PREVIEW_MESSAGES + 1);
}
export async function getRecentAgentChatMemory(email: string, agentId: string, database: HistoryDatabase = db, afterId = 0) {
  const rows = await database.select({ role: agentChatArchive.role, content: agentChatArchive.content }).from(agentChatArchive)
    .where(and(archiveScope(email, agentId), legacyMemory(), eq(agentChatArchive.contextEligible, true), gt(agentChatArchive.id, afterId)))
    .orderBy(desc(agentChatArchive.id)).limit(24);
  return rows.reverse();
}
export async function saveAgentChatMemory(email: string, agentId: string, expectedThroughId: number | null,
  memory: { throughId: number; summary: string }, database: HistoryDatabase = db): Promise<boolean> {
  const owner = email.trim().toLowerCase();
  if (expectedThroughId === null) {
    const [created] = await database.insert(agentChatMemory).values({ agentId, userEmail: owner, ...memory })
      .onConflictDoNothing({ target: agentChatMemory.agentId }).returning({ agentId: agentChatMemory.agentId });
    return Boolean(created);
  }
  const [updated] = await database.update(agentChatMemory).set(memory)
    .where(and(eq(agentChatMemory.agentId, agentId), eq(agentChatMemory.userEmail, owner), eq(agentChatMemory.throughId, expectedThroughId)))
    .returning({ agentId: agentChatMemory.agentId });
  return Boolean(updated);
}
const checkpointScope = (row: AgentChatHistoryRecord) => and(eq(agentChatCheckpoints.agentId, row.agentId), eq(agentChatCheckpoints.userEmail, row.userEmail));
async function coveredId(row: AgentChatHistoryRecord, transaction: HistoryTransaction) {
  if (!row.memoryHead) return 0;
  const [head] = await transaction.select({ through: agentChatCheckpoints.throughMessageId }).from(agentChatCheckpoints)
    .where(and(checkpointScope(row), eq(agentChatCheckpoints.sessionId, row.sessionId), eq(agentChatCheckpoints.id, row.memoryHead))).limit(1);
  return head?.through ?? 0;
}
async function nextMessageId(row: AgentChatHistoryRecord, transaction: HistoryTransaction) {
  return (row.messages.at(-1)?.id ?? await coveredId(row, transaction)) + 1;
}

// Write the pending, redacted delta in the very same transaction as the
// reply. No provider calls while the conversation is locked. The first
// checkpoint after upgrade also covers the existing active transcript.
async function queueCheckpoint(row: AgentChatHistoryRecord, messages: SavedChatMessage[], requestId: string,
  now: Date, transaction: HistoryTransaction) {
  const through = await coveredId(row, transaction);
  const turns = messages.filter(item => item.id > through && !item.source && !item.example);
  const last = turns.findLast(item => item.role === "assistant");
  if (!last) return row.memoryHead;
  const delta = turns.filter(item => item.id <= last.id && !item.automatic && !item.routineEditFeedback)
    .map(item => ({ role: item.role, content: item.browserLogin ? "The agent paused for sign-in."
      : item.executionChoice ? "The agent asked how to perform the task. No method was authorized by this question."
      : redactConversationDetails(getPreviewMessageContent(item), { omitCredentialClauses: true }) }));
  const [checkpoint] = await transaction.insert(agentChatCheckpoints).values({
    agentId: row.agentId, userEmail: row.userEmail, requestId, sessionId: row.sessionId, parentId: row.memoryHead,
    throughMessageId: last.id, delta, createdAt: now,
  }).returning({ id: agentChatCheckpoints.id });
  return checkpoint.id;
}
const modelMessages = (messages: SavedChatMessage[]): ChatMessage[] => messages.filter((m) => !m.source).map((m) => ({ role: m.role, content: getPreviewMessageContent(m) }));
const sameMessages = (left: ChatMessage[], right: ChatMessage[]) => left.length === right.length && left.every((m, i) => m.role === right[i].role && m.content === right[i].content);

function liveExecutionChoice(row: AgentChatHistoryRecord, choiceId: string, now: Date) {
  if (row.pendingRequestId || row.editRoutineId) return null;
  const turns = row.messages.filter(item => !item.source && !item.example);
  const failed = getFailedExecutionSelection(chatHistorySnapshot(row));
  const message = failed?.choiceId === choiceId ? turns.at(-2) : turns.at(-1);
  const age = message ? now.getTime() - Date.parse(message.createdAt) : NaN;
  return message?.role === "assistant" && parseExecutionChoice(message.executionChoice)?.id === choiceId && age >= 0 && age < EXECUTION_CHOICE_TIMEOUT_MS
    ? { message, ...(failed ? { retryMode: failed.mode } : {}) } : null;
}
/** The task and choices come from saved owner-scoped history, never client text. */
export async function getAgentExecutionChoice(email: string, agentId: string, choiceId: string, now = new Date(), database: HistoryDatabase = db): Promise<{ choice: ExecutionChoice; messages: ChatMessage[]; userInstructions: string[]; timezone: string; retryMode?: ExecutionMode } | null> {
  return database.transaction(async (transaction) => {
    const row = await recoverStaleRequest(await lockHistory(email, agentId, transaction), now, transaction);
    const live = liveExecutionChoice(row, choiceId, now);
    const message = live?.message;
    const choice = parseExecutionChoice(message?.executionChoice);
    if (!message || !choice) return null;
    const index = row.messages.findIndex((item) => item.id === message.id);
    const prior = row.messages.slice(0, index).filter(item => !item.source);
    const userInstructions = prior.filter((item, position) => {
      if (item.role !== "user" || item.automatic || item.routineEditFeedback) return false;
      // Older method-selection rows predate automatic stamping. They only
      // choose a method and must not become task instructions or context.
      const previousChoice = prior[position - 1]?.executionChoice;
      return !previousChoice?.options.some(option => getPreviewMessageContent(item) === executionSelectionText(option.id));
    }).map(getPreviewMessageContent);
    return { choice, messages: modelMessages(prior), userInstructions, ...(live?.retryMode ? { retryMode: live.retryMode } : {}),
      timezone: choice.timezone && validTimezone(choice.timezone) ? choice.timezone : "UTC" };
  });
}

/** Only an unfinished, recent server-authored task can retain its chosen mode. */
export async function getAgentActiveExecution(email: string, agentId: string, now = new Date(), database: HistoryDatabase = db): Promise<ExecutionTask | null> {
  return database.transaction(async transaction => {
    const row = await recoverStaleRequest(await lockHistory(email, agentId, transaction), now, transaction);
    if (row.pendingRequestId || row.editRoutineId) return null;
    const turns = row.messages.filter(message => !message.source && !message.example);
    const latest = turns.at(-1);
    // A failed assessment may leave one acknowledgement behind the browser
    // pause. Never scan past more user turns: an intervening Stop or uncertain
    // result may have revoked that older task before the latest error.
    const recovering = Boolean(row.error && row.retryable && latest?.role === "user" && !latest.automatic &&
      !latest.routineEditFeedback && isBrowserResumeAcknowledgement(latest.text));
    const message = recovering ? turns.at(-2) : !row.error ? latest : undefined;
    if (message?.role !== "assistant") return null;
    const age = now.getTime() - Date.parse(message.createdAt);
    if (!Number.isFinite(age) || age < 0 || age >= EXECUTION_CHOICE_TIMEOUT_MS) return null;
    const task = parseExecutionTask(message.executionTask);
    return recovering && task?.mode === "automatic" ? null : task;
  });
}

export async function getAgentChatHistory(email: string, agentId: string, now = new Date(), database: HistoryDatabase = db): Promise<ChatHistorySnapshot> {
  return database.transaction(async (transaction) => chatHistorySnapshot(await recoverStaleRequest(await lockHistory(email, agentId, transaction), now, transaction)));
}

/** Reserve before dispatch; a duplicate/stale browser never repeats external work. */
export async function reserveAgentChatTurn(email: string, input: AgentChatInput, now = new Date(), database: HistoryDatabase = db): Promise<{ history: ChatHistorySnapshot; requestId: string; memoryHead?: number; replay?: AgentReply; steeringHistory?: SavedChatMessage[]; steeringTask?: ExecutionTask }> {
  if (!input.historyRevision || !input.requestId) throw new AgentChatError("Reload the saved conversation before sending a message.", 409, false);
  return database.transaction(async (transaction) => {
    const row = await recoverStaleRequest(await lockHistory(email, input.agentId, transaction), now, transaction);
    if (row.lastRequestId === input.requestId && row.lastReply && !row.pendingRequestId) return { requestId: input.requestId!, history: chatHistorySnapshot(row), replay: row.lastReply };
    const steeringHistory = input.steeringRequestId ? row.messages.filter(message => !message.source && !message.example) : undefined;
    const interruptedUser = steeringHistory?.findLast(message => message.role === "user");
    const interruptedAge = interruptedUser ? now.getTime() - Date.parse(interruptedUser.createdAt) : NaN;
    const interruptedReply = steeringHistory?.at(-1);
    const retiredSteering = isRetiredExecutionMode(interruptedUser?.executionContext?.mode) ||
      isRetiredExecutionMode(interruptedReply?.executionTask?.mode) || isRetiredExecutionMode(interruptedReply?.executionPreference) ||
      interruptedReply?.executionChoice?.options.some(option => isRetiredExecutionMode(option.id));
    if (input.steeringRequestId && (row.lastRequestId !== input.steeringRequestId || row.pendingRequestId || row.editRoutineId ||
      retiredSteering ||
      !(row.lastReply || row.error.startsWith("Stopped.") && !row.retryable) ||
      !Number.isFinite(interruptedAge) || interruptedAge < 0 || interruptedAge >= EXECUTION_CHOICE_TIMEOUT_MS)) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const steeringTask = interruptedUser ? parseExecutionTask(interruptedUser.executionContext) : null;
    if (row.revision !== input.historyRevision || row.pendingRequestId || row.lastRequestId === input.requestId && !row.lastReply) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const [alreadyCompleted] = await transaction.select({ id: agentChatCheckpoints.id }).from(agentChatCheckpoints)
      .where(and(checkpointScope(row), eq(agentChatCheckpoints.requestId, input.requestId!))).limit(1);
    if (alreadyCompleted) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const prior = modelMessages(row.messages);
    const choice = input.executionChoiceId ? liveExecutionChoice(row, input.executionChoiceId, now) : null;
    if (input.executionChoiceId && (!choice?.message.executionChoice || !input.executionMode || choice.retryMode && choice.retryMode !== input.executionMode || !choice.message.executionChoice.options.some((option) => option.id === input.executionMode && option.available))) throw new ExecutionChoiceUnavailable(chatHistorySnapshot(row));
    const incoming = input.continuationId ? [...prior, { role: "user" as const, content: "Required tools are connected. Continue my previous request using the details already provided." }]
      : input.executionChoiceId && input.executionMode ? choice?.retryMode ? prior : [...prior, { role: "user" as const, content: executionSelectionText(input.executionMode) }] : input.messages;
    const retry = prior.at(-1)?.role === "user" && row.retryable &&
      (Boolean(choice?.retryMode) || sameMessages(modelMessages(splitChatMessages(row.messages, true).active), incoming));
    // A new request identity does not reactivate retired task or pause metadata.
    if ((retry || input.continuationId) && isRetiredExecutionRetry(row.messages))
      throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const turns = row.messages.filter(item => !item.source && !item.example);
    // Matching text alone cannot move a failed command to another browser or main chat.
    const previousTarget = turns.at(-1)?.browserTarget;
    if (retry && turns.at(-1)?.documentIds?.join() !== input.documentIds?.join())
      throw new ChatHistoryConflict(chatHistorySnapshot(row));
    if (retry && (previousTarget?.provider !== input.browserTarget?.provider || previousTarget?.sessionId !== input.browserTarget?.sessionId))
      throw new ChatHistoryConflict(chatHistorySnapshot(row));
    // A saved method click must be retried by its identity, never as task text.
    if (retry && !input.executionChoiceId && turns.at(-1)?.automatic && turns.at(-2)?.executionChoice)
      throw new ChatHistoryConflict(chatHistorySnapshot(row));
    if (incoming.at(-1)?.role !== "user") throw new ChatHistoryConflict(chatHistorySnapshot(row));
    if (input.continuationId && row.waitingForTools?.id !== input.continuationId) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const user: SavedChatMessage = { id: await nextMessageId(row, transaction), role: "user", text: incoming.at(-1)!.content, example: false, createdAt: now.toISOString(),
      ...(input.browserTarget ? { browserTarget: input.browserTarget } : {}),
      ...(input.documentIds ? { documentIds: input.documentIds } : {}),
      ...(input.continuationId || input.executionChoiceId || input.routineEditFeedback ? { automatic: true } : {}), ...(input.routineEditFeedback ? { routineEditFeedback: input.routineEditFeedback } : {}) };
    // Recompute the exact bounded context from the locked row. A client cannot
    // omit, edit or inject historical turns when the conversation rolls over.
    const { active, archived } = splitChatMessages(retry ? row.messages : [...row.messages, user], true);
    if (!input.executionChoiceId && !input.continuationId && !sameMessages(modelMessages(active), incoming))
      throw new ChatHistoryConflict(chatHistorySnapshot(row));
    // On upgrade, checkpoint just the displaced prefix. The remaining turns
    // are still verbatim in the active window while this summary is pending.
    const memoryHead = archived.length ? await queueCheckpoint(row, archived, randomUUID(), now, transaction) : row.memoryHead;
    await archiveMessages(row, archived, transaction);
    // The history lock orders revocation before any newer turn can save access
    // context. A separate handler-side revoke could delete that newer context.
    if (!input.continuationId) await revokeAgentContinuations(email, input.agentId, transaction);
    const [updated] = await transaction.update(agentChatHistory).set({ messages: active, revision: randomUUID(), memoryHead,
      pendingRequestId: input.requestId, pendingStartedAt: now, lastRequestId: null, lastReply: null, lastReplyAt: null, error: "", retryable: true,
      waitingForTools: null, editRoutineId: input.editRoutineId ?? null, updatedAt: now }).where(ownerScope(email, input.agentId)).returning();
    return { history: chatHistorySnapshot(updated), requestId: input.requestId!,
      ...(memoryHead ? { memoryHead } : {}),
      ...(steeringHistory ? { steeringHistory } : {}), ...(steeringTask ? { steeringTask } : {}) };
  });
}

/** Record actual dispatch authority under its request fence; metadata does not change visible history. */
export async function recordAgentChatExecution(email: string, agentId: string, requestId: string, task: ExecutionTask, now = new Date(), database: HistoryDatabase = db): Promise<void> {
  const executionContext = parseExecutionTask(task);
  if (!executionContext) throw new AgentChatError("This task context is unavailable. Send your task again.", 400, false);
  await database.transaction(async transaction => {
    const row = await recoverStaleRequest(await lockHistory(email, agentId, transaction), now, transaction);
    const latest = row.messages.findLast(message => !message.source && !message.example);
    if (row.pendingRequestId !== requestId || row.editRoutineId || latest?.role !== "user" || latest.routineEditFeedback) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    const messages = row.messages.map(message => message.id === latest.id ? { ...message, executionContext } : message);
    // Text, pending identity and revision remain unchanged. The row lock makes
    // Stop/Clear win before any stopped executor can acquire new task context.
    await transaction.update(agentChatHistory).set({ messages, updatedAt: now }).where(ownerScope(email, agentId)).returning();
  });
}

export async function finishAgentChatTurn(email: string, agentId: string, requestId: string, reply: AgentReply, now = new Date(), database: HistoryDatabase = db,
  continuationContext?: AgentContinuationContext, onCommitted?: (id: number) => void): Promise<ChatHistorySnapshot> {
  let head: number | null = null;
  const result = await database.transaction(async (transaction) => {
    const row = await lockHistory(email, agentId, transaction);
    // Clearing or lease recovery invalidates old replies; they never resurrect history.
    if (row.pendingRequestId !== requestId) return chatHistorySnapshot(row);
    // Context and its displayed ID commit together after the request fence. A
    // late cleared reply cannot replace the newer conversation's waiting task.
    const pending = continuationContext ? await saveAgentContinuation({ ...continuationContext, agentId }, email, now, transaction) : undefined;
    const savedReply: AgentReply = pending ? { ...reply, continuation: { id: pending.continuationId, requiredTools: pending.requiredTools } } : reply;
    const message: SavedChatMessage = { id: await nextMessageId(row, transaction), role: "assistant", text: reply.response.trim(), example: false, createdAt: now.toISOString(),
      ...(reply.interaction ? { interaction: reply.interaction } : {}), ...(reply.routine ? { routine: reply.routine } : {}), ...(reply.routineCapture ? { routineCapture: reply.routineCapture } : {}), ...(reply.suggestedTools ? { suggestedTools: reply.suggestedTools } : {}), ...(reply.executionChoice ? { executionChoice: reply.executionChoice } : {}), ...(reply.executionTask ? { executionTask: reply.executionTask } : {}), ...(reply.executionPreference ? { executionPreference: reply.executionPreference } : {}), ...(reply.browserLogin ? { browserLogin: reply.browserLogin } : {}) };
    const snapshot: ChatHistorySnapshot = { revision: randomUUID(), messages: await appendMessage(row, message, transaction), pending: false, error: "", retryable: true,
      ...(row.editRoutineId ? { editRoutineId: row.editRoutineId } : {}), ...(savedReply.continuation ? { waitingForTools: savedReply.continuation } : {}) };
    if (!parseChatHistorySnapshot(snapshot)) throw new AgentChatError("We could not save this reply. Check connected services before repeating the task.", 502, false);
    head = await queueCheckpoint(row, [...row.messages, message], requestId, now, transaction);
    const [updated] = await transaction.update(agentChatHistory).set({ memoryHead: head, messages: snapshot.messages, revision: snapshot.revision, pendingRequestId: null, pendingStartedAt: null,
      lastRequestId: requestId, lastReply: savedReply, lastReplyAt: now, waitingForTools: savedReply.continuation ?? null, error: "", retryable: true, updatedAt: now }).where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
  if (head) onCommitted?.(head);
  return result;
}

export async function failAgentChatTurn(email: string, agentId: string, requestId: string, error: string, retryable: boolean, now = new Date(), database: HistoryDatabase = db): Promise<ChatHistorySnapshot> {
  return database.transaction(async (transaction) => {
    const row = await lockHistory(email, agentId, transaction);
    if (row.pendingRequestId !== requestId) return chatHistorySnapshot(row);
    const [updated] = await transaction.update(agentChatHistory).set({ revision: randomUUID(), pendingRequestId: null, pendingStartedAt: null,
      lastRequestId: requestId, error: error.slice(0, 1000), retryable, waitingForTools: null, updatedAt: now }).where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
}

/** Stop only the named owned run; late saves cannot replace its cancellation. */
export async function cancelAgentChatTurn(email: string, agentId: string, requestId: string, now = new Date(), database: HistoryDatabase = db): Promise<ChatHistorySnapshot> {
  return database.transaction(async transaction => {
    const row = await lockHistory(email, agentId, transaction);
    if (row.pendingRequestId !== requestId) return chatHistorySnapshot(row);
    await revokeAgentContinuations(email, agentId, transaction);
    const [updated] = await transaction.update(agentChatHistory).set({ revision: randomUUID(), pendingRequestId: null, pendingStartedAt: null,
      lastRequestId: requestId, lastReply: null, lastReplyAt: null, waitingForTools: null,
      error: "Stopped. Any action already submitted may have completed. Check its result before repeating it.", retryable: false, updatedAt: now })
      .where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
}

export async function clearAgentChatHistory(email: string, agentId: string, expectedRevision: string, now = new Date(),
  database: HistoryDatabase = db, resumeSessionId?: string, onCommitted?: (id: number) => void): Promise<ChatHistorySnapshot> {
  let head: number | null = null;
  const result = await database.transaction(async (transaction) => {
    const row = await lockHistory(email, agentId, transaction);
    if (row.revision !== expectedRevision) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    if (resumeSessionId && (row.pendingRequestId || row.sessionId === resumeSessionId)) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    // A pre-upgrade conversation may not yet have a checkpoint.
    head = await queueCheckpoint(row, row.messages, randomUUID(), now, transaction);
    let memoryHead = head;
    if (resumeSessionId) {
      const [owned] = await transaction.select({ id: agentChatArchive.id }).from(agentChatArchive)
        .where(and(archiveScope(email, agentId), eq(agentChatArchive.sessionId, resumeSessionId))).limit(1);
      if (!owned) throw new AgentChatError("This conversation is unavailable.", 404, false);
      const [latest] = await transaction.select({ id: agentChatCheckpoints.id }).from(agentChatCheckpoints)
        .where(and(checkpointScope(row), eq(agentChatCheckpoints.sessionId, resumeSessionId))).orderBy(desc(agentChatCheckpoints.id)).limit(1);
      memoryHead = latest?.id ?? null;
    }
    await archiveMessages(row, row.messages, transaction);
    await transaction.update(browserSessionSummaries).set({ archived: true })
      .where(and(eq(browserSessionSummaries.agentId, agentId), eq(browserSessionSummaries.userEmail, row.userEmail),
        eq(browserSessionSummaries.archived, false), isNotNull(browserSessionSummaries.archiveId)));
    await revokeAgentContinuations(email, agentId, transaction);
    const [updated] = await transaction.update(agentChatHistory).set({ revision: randomUUID(), sessionId: resumeSessionId ?? randomUUID(), memoryHead, messages: [], pendingRequestId: null, pendingStartedAt: null,
      lastRequestId: null, lastReply: null, lastReplyAt: null, editRoutineId: null, waitingForTools: null, error: "", retryable: true, updatedAt: now }).where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
  if (head) onCommitted?.(head);
  return result;
}

export async function updateAgentChatContext(email: string, agentId: string, expectedRevision: string, change: { exitRoutineEdit?: boolean; cancelContinuationId?: string }, now = new Date(), database: HistoryDatabase = db): Promise<ChatHistorySnapshot> {
  return database.transaction(async (transaction) => {
    const row = await lockHistory(email, agentId, transaction);
    if (row.revision !== expectedRevision || row.pendingRequestId) throw new ChatHistoryConflict(chatHistorySnapshot(row));
    if (change.cancelContinuationId && row.waitingForTools?.id !== change.cancelContinuationId) return chatHistorySnapshot(row);
    if (change.cancelContinuationId) await discardAgentContinuation(email, agentId, change.cancelContinuationId, transaction);
    const latest = [...row.messages].reverse().find(message => !message.source);
    const messages = change.cancelContinuationId ? row.messages.map(message => {
      if (message.id !== latest?.id || message.role !== "assistant" || !message.executionTask) return message;
      const cancelled = { ...message };
      delete cancelled.executionTask;
      return cancelled;
    }) : row.messages;
    const [updated] = await transaction.update(agentChatHistory).set({ revision: randomUUID(), updatedAt: now,
      ...(change.exitRoutineEdit ? { editRoutineId: null } : {}), ...(change.cancelContinuationId ? {
        messages, waitingForTools: null, lastReply: null, lastRequestId: null, lastReplyAt: null,
      } : {}) }).where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
}

/** Routine results are display-only messages, deduplicated by the durable run identity. */
export async function appendRoutineChatResult(email: string, agentId: string, runId: string, text: string, name: string, now = new Date(), database: HistoryDatabase = db,
  options: { browserLogin?: BrowserLoginChallenge } = {}): Promise<ChatHistorySnapshot> {
  return database.transaction(async (transaction) => {
    const row = await recoverStaleRequest(await lockHistory(email, agentId, transaction), now, transaction);
    if (row.messages.some((m) => m.source?.runId === runId)) return chatHistorySnapshot(row);
    const [archived] = await transaction.select({ id: agentChatArchive.id }).from(agentChatArchive)
      .where(and(archiveScope(email, agentId), eq(agentChatArchive.runId, runId))).limit(1);
    if (archived) return chatHistorySnapshot(row);
    const browserLogin = parseBrowserLoginChallenge(options.browserLogin);
    const message: SavedChatMessage = { id: await nextMessageId(row, transaction), role: "assistant", text: text.trim().slice(0, MAX_ASSISTANT_MESSAGE_LENGTH), example: false,
      createdAt: now.toISOString(), source: { type: "routine", runId, name: name.trim().slice(0, 120) || "Routine" }, ...(browserLogin ? { browserLogin } : {}) };
    if (!message.text) return chatHistorySnapshot(row);
    const [updated] = await transaction.update(agentChatHistory).set({ messages: await appendMessage(row, message, transaction), revision: randomUUID(), updatedAt: now })
      .where(ownerScope(email, agentId)).returning();
    return chatHistorySnapshot(updated);
  });
}

/** Recover abandoned requests without expiring any conversation content. */
export async function recoverStaleAgentChatRequests(now = new Date(), database: HistoryDatabase = db): Promise<number> {
  const candidates = await database.select({ agentId: agentChatHistory.agentId, userEmail: agentChatHistory.userEmail }).from(agentChatHistory)
    .where(and(isNotNull(agentChatHistory.pendingRequestId), lte(agentChatHistory.pendingStartedAt, new Date(now.getTime() - CHAT_PENDING_TIMEOUT_MS))))
    .orderBy(agentChatHistory.updatedAt, agentChatHistory.agentId).limit(500);
  let changed = 0;
  for (const candidate of candidates) await database.transaction(async (transaction) => {
    const row = await lockHistory(candidate.userEmail, candidate.agentId, transaction);
    const updated = await recoverStaleRequest(row, now, transaction);
    if (updated.revision !== row.revision) changed++;
  });
  return changed;
}
