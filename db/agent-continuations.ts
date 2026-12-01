import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { db, agentConfig, agentContinuations } from "@/db";
import { AgentChatError, validateAgentChatInput, type ChatMessage } from "@/lib/agent-chat-validation";
import { isAgentId } from "@/lib/agent-validation";

export type AgentContinuationContext = { messages: ChatMessage[]; requiredTools: string[]; timezone: string };
type ContinuationDatabase = Pick<typeof db, "insert" | "select" | "delete">;
export const AGENT_CONTINUATION_TTL_MS = 30 * 60 * 1000;
const selection = { messages: agentContinuations.messages, requiredTools: agentContinuations.requiredTools, timezone: agentContinuations.timezone };
const ownerScope = (email: string, agentId: string) => and(eq(agentContinuations.userEmail, email.trim().toLowerCase()), eq(agentContinuations.agentId, agentId));
const liveScope = (email: string, agentId: string, id: string, now: Date) => and(ownerScope(email, agentId), eq(agentContinuations.id, id), gt(agentContinuations.expiresAt, now));

function checkedContext(value: AgentContinuationContext, agentId: string): AgentContinuationContext {
  const input = validateAgentChatInput({ agentId, messages: value.messages, timezone: value.timezone });
  if (!input || typeof value.timezone !== "string" || value.timezone.length > 80 || !Array.isArray(value.requiredTools) ||
    !value.requiredTools.length || value.requiredTools.length > 32 || value.requiredTools.some((slug) => typeof slug !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(slug)) ||
    new Set(value.requiredTools).size !== value.requiredTools.length) {
    throw new AgentChatError("This waiting task is unavailable. Send the task again to continue.", 400, false);
  }
  return { messages: input.messages, timezone: input.timezone, requiredTools: [...value.requiredTools].sort() };
}

export async function saveAgentContinuation(input: AgentContinuationContext & { agentId: string }, email: string, now = new Date(), database: ContinuationDatabase = db) {
  const context = checkedContext(input, input.agentId);
  const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
    .where(and(eq(agentConfig.userEmail, email.trim().toLowerCase()), eq(agentConfig.agentId, input.agentId))).limit(1);
  if (!agent) throw new AgentChatError("This agent is unavailable.", 404, false);
  const continuationId = randomUUID();
  const expiresAt = new Date(now.getTime() + AGENT_CONTINUATION_TTL_MS);
  // One live context per owned agent. A newer waiting task atomically replaces
  // the previous receipt, including an expired one, without accumulating text.
  await database.insert(agentContinuations).values({ ...context, id: continuationId, agentId: input.agentId, userEmail: email.trim().toLowerCase(), expiresAt })
    .onConflictDoUpdate({ target: [agentContinuations.userEmail, agentContinuations.agentId], set: { ...context, id: continuationId, expiresAt, createdAt: now } });
  return { continuationId, requiredTools: context.requiredTools, expiresAt };
}

/** Inspection never grants execution or consumes a task before access is ready. */
export async function getAgentContinuation(email: string, agentId: string, continuationId: string, now = new Date(), database: ContinuationDatabase = db): Promise<AgentContinuationContext | null> {
  if (!isAgentId(agentId) || !isAgentId(continuationId)) return null;
  const [record] = await database.select(selection).from(agentContinuations).where(liveScope(email, agentId, continuationId, now)).limit(1);
  return record ? checkedContext(record, agentId) : null;
}

/** Only one request can take a live owner's task; context is deleted first. */
export async function takeAgentContinuation(email: string, agentId: string, continuationId: string, now = new Date(), database: ContinuationDatabase = db): Promise<AgentContinuationContext | null> {
  if (!isAgentId(agentId) || !isAgentId(continuationId)) return null;
  const [record] = await database.delete(agentContinuations).where(liveScope(email, agentId, continuationId, now)).returning(selection);
  return record ? checkedContext(record, agentId) : null;
}

export async function discardAgentContinuation(email: string, agentId: string, continuationId: string, database: ContinuationDatabase = db) {
  if (!isAgentId(agentId) || !isAgentId(continuationId)) return false;
  const [record] = await database.delete(agentContinuations).where(and(ownerScope(email, agentId), eq(agentContinuations.id, continuationId)))
    .returning({ id: agentContinuations.id });
  return Boolean(record);
}

export async function revokeAgentContinuations(email: string, agentId: string, database: ContinuationDatabase = db): Promise<void> {
  if (!isAgentId(agentId)) return;
  await database.delete(agentContinuations).where(ownerScope(email, agentId));
}
