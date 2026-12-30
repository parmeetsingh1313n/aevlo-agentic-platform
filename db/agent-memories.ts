import "server-only";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db, agentConfig, agentChatCheckpoints, agentChatHistory, agentMemoryProfiles } from "@/db";
import {
  applyMemoryAction, groundedSuggestions, MemoryError, queueSuggestions, readMemoryData,
  type AgentMemoryData, type MemoryAction, type MemorySuggestion,
} from "@/lib/agent-memory-profile";
import { redactConversationDetails } from "@/lib/agent-memory-context";

type Database = Pick<typeof db, "select" | "transaction">;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const owned = (owner: string, agentId: string) => and(eq(agentConfig.agentId, agentId), eq(agentConfig.userEmail, owner));
const scoped = (owner: string, agentId: string) => and(eq(agentMemoryProfiles.agentId, agentId), eq(agentMemoryProfiles.userEmail, owner));
const unavailable = () => new MemoryError("This agent is unavailable.", 404);
const conflict = () => new MemoryError("Memory changed while you were editing. Refresh to review the latest version.", 409);

export async function readAgentMemory(email: string, agentId: string, database: Pick<Database, "select"> = db) {
  const owner = email.trim().toLowerCase();
  const [row] = await database.select({ data: agentMemoryProfiles.data, revision: agentMemoryProfiles.revision })
    .from(agentConfig).leftJoin(agentMemoryProfiles, scoped(owner, agentId)).where(owned(owner, agentId)).limit(1);
  if (!row) throw unavailable();
  return { data: readMemoryData(row.data), revision: row.revision ?? 0 };
}

export async function readMemoryHistory(email: string, agentId: string, database: Pick<Database, "select"> = db) {
  const owner = email.trim().toLowerCase();
  const [row] = await database.select({
    head: agentChatHistory.memoryHead, sessionId: agentChatHistory.sessionId,
    messages: agentChatHistory.messages, pending: agentChatHistory.pendingRequestId, summary: agentChatCheckpoints.summary,
  }).from(agentChatHistory).leftJoin(agentChatCheckpoints, and(
    eq(agentChatCheckpoints.agentId, agentId), eq(agentChatCheckpoints.userEmail, owner),
    eq(agentChatCheckpoints.id, agentChatHistory.memoryHead),
  )).where(and(eq(agentChatHistory.agentId, agentId), eq(agentChatHistory.userEmail, owner))).limit(1);
  return {
    head: row?.head ?? 0, sessionId: row?.sessionId ?? "",
    firstActive: row?.messages.find(item => !item.source)?.id ?? Number.MAX_SAFE_INTEGER,
    updating: Boolean(row?.pending || row?.head && !row.summary),
    recap: row?.head && row.summary ? { head: row.head, text: redactConversationDetails(row.summary, { omitCredentialClauses: true }) } : null,
  };
}

// Lock the owner first, even when the profile hasn't been created yet. Background
// suggestions and manual writes use the same lock order and never hold it over HTTP.
async function lockProfile(tx: Transaction, owner: string, agentId: string) {
  const [agent] = await tx.select({ id: agentConfig.agentId }).from(agentConfig).where(owned(owner, agentId)).for("no key update");
  if (!agent) throw unavailable();
  return readAgentMemory(owner, agentId, tx);
}

async function save(tx: Transaction, owner: string, agentId: string, data: AgentMemoryData, revision: number, updatedAt: Date) {
  const fields = { data, revision: revision + 1, updatedAt };
  const [result] = await tx.insert(agentMemoryProfiles).values({ ...fields, agentId, userEmail: owner })
    .onConflictDoUpdate({ target: agentMemoryProfiles.agentId, set: fields, setWhere: and(
      scoped(owner, agentId), eq(agentMemoryProfiles.revision, revision),
    ) }).returning({ revision: agentMemoryProfiles.revision });
  if (!result) throw conflict();
  return { data, revision: result.revision };
}

export async function changeAgentMemory(email: string, agentId: string, revision: number, action: MemoryAction, database: Database = db) {
  const owner = email.trim().toLowerCase();
  return database.transaction(async tx => {
    const current = await lockProfile(tx, owner, agentId);
    if (revision !== current.revision) throw conflict();
    const checkpoint = and(eq(agentChatCheckpoints.agentId, agentId), eq(agentChatCheckpoints.userEmail, owner));
    // finishAgentChatTurn holds the same history lock while assigning a
    // checkpoint. Observe either its pending request or its committed ID.
    const [active] = await tx.select({ head: agentChatHistory.memoryHead, pending: agentChatHistory.pendingRequestId })
      .from(agentChatHistory).where(and(eq(agentChatHistory.agentId, agentId), eq(agentChatHistory.userEmail, owner))).for("update");
    if (action.action === "recap") {
      if (active?.head !== action.head || active.pending) throw conflict();
      if (redactConversationDetails(action.text, { omitCredentialClauses: true }) !== action.text || /[\u0000\p{Cs}]/u.test(action.text)) {
        throw new MemoryError("Remove credentials, private links and contact details from the recap.");
      }
      const [changed] = await tx.update(agentChatCheckpoints).set({ summary: action.text || "Earlier recap cleared by the user." })
        .where(and(checkpoint, eq(agentChatCheckpoints.id, action.head), isNotNull(agentChatCheckpoints.summary)))
        .returning({ id: agentChatCheckpoints.id });
      if (!changed) throw conflict();
    }
    const [last] = await tx.select({ id: agentChatCheckpoints.id }).from(agentChatCheckpoints).where(checkpoint)
      .orderBy(desc(agentChatCheckpoints.id)).limit(1);
    const now = new Date();
    const data = applyMemoryAction(current.data, action, last?.id ?? 0, now.toISOString(), active?.pending);
    return save(tx, owner, agentId, data, revision, now);
  });
}

/** Only the winning checkpoint may add proposals. Never auto-approve a model result. */
export async function storeMemorySuggestions(email: string, agentId: string,
  row: { id: number; requestId: string; delta: { role: string; content: string }[] | null }, suggestions: MemorySuggestion[], database: Database = db) {
  const valid = groundedSuggestions(suggestions, row.delta ?? []);
  if (!valid.length) return;
  const owner = email.trim().toLowerCase();
  await database.transaction(async tx => {
    const current = await lockProfile(tx, owner, agentId);
    if (current.data.ignoreRequestId && current.data.ignoreRequestId === row.requestId) return;
    const now = new Date();
    const data = queueSuggestions(current.data, row.id, valid, now.toISOString());
    if (data !== current.data) await save(tx, owner, agentId, data, current.revision, now);
  });
}
