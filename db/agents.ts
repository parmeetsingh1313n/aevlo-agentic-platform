import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, agentConfig, agentContinuations, agentBrowsers, agentDesktops, agentChatHistory, routines, routineRuns, users } from "@/db";
import { AgentConflictError, AgentNotFoundError, AgentUpdateConflictError, isAgentId, type CreateAgentInput, type UpdateAgentInput } from "@/lib/agent-validation";
import { AgentDeletionError, assertAgentDeletionIdle, assertAgentDeletionSessionsClosed, type AgentDeletionState } from "@/lib/agent-deletion-state";

type AgentDatabase = Pick<typeof db, "insert" | "select" | "update">;
type AgentDeletionDatabase = Pick<typeof db, "transaction">;
type AgentDeletionReadDatabase = Pick<typeof db, "select">;
export type AgentOwner = { email: string; name?: string | null };

// xmin identifies the transaction that created the current PostgreSQL row
// version. Keep it as opaque text: it is an edit-session token, not a durable
// revision number, and multiple writes in one transaction can share it.
const agentVersion = sql<string>`${agentConfig}.${sql.identifier("xmin")}::text`;
const agentSelection = {
  id: agentConfig.id, agentId: agentConfig.agentId, name: agentConfig.name,
  description: agentConfig.description, agentImage: agentConfig.agentImage,
  createdAt: agentConfig.createdAt, userEmail: agentConfig.userEmail, tools: agentConfig.tools,
  version: agentVersion.as("version"),
};

export async function listAgentsForUser(email: string, database: AgentDatabase = db) {
  return database.select(agentSelection).from(agentConfig)
    .where(eq(agentConfig.userEmail, email.trim().toLowerCase()))
    .orderBy(desc(agentConfig.createdAt), desc(agentConfig.id));
}

export async function getAgentForUser(email: string, agentId: string, database: AgentDatabase = db) {
  const normalizedId = agentId.trim().toLowerCase();
  if (!isAgentId(normalizedId)) return null;
  const [agent] = await database.select(agentSelection).from(agentConfig)
    .where(and(eq(agentConfig.userEmail, email.trim().toLowerCase()), eq(agentConfig.agentId, normalizedId)))
    .limit(1);
  return agent || null;
}

export async function createAgent(input: CreateAgentInput, owner: AgentOwner, database: AgentDatabase = db) {
  const userEmail = owner.email.trim().toLowerCase();
  // Older authenticated sessions may predate user persistence. Preserve any
  // existing profile, credits and creation time while satisfying the owner FK.
  await database.insert(users).values({ email: userEmail, name: owner.name?.trim() || null })
    .onConflictDoNothing({ target: users.email });
  const [created] = await database.insert(agentConfig).values({ ...input, userEmail })
    .onConflictDoNothing({ target: agentConfig.agentId }).returning(agentSelection);
  if (created) return { agent: created, created: true };

  const existing = await getAgentForUser(userEmail, input.agentId, database);
  if (existing && existing.name === input.name && existing.description === input.description && existing.agentImage === input.agentImage) {
    return { agent: existing, created: false };
  }
  throw new AgentConflictError();
}

export async function updateAgentForUser(input: UpdateAgentInput, email: string, database: AgentDatabase = db) {
  const userEmail = email.trim().toLowerCase();
  const agentId = input.agentId.trim().toLowerCase();
  const [updated] = await database.update(agentConfig)
    .set({ name: input.name, description: input.description, agentImage: input.agentImage })
    .where(and(
      eq(agentConfig.userEmail, userEmail),
      eq(agentConfig.agentId, agentId),
      eq(agentVersion, input.expectedVersion),
      eq(agentConfig.name, input.expected.name),
      input.expected.description === null
        ? isNull(agentConfig.description)
        : eq(agentConfig.description, input.expected.description),
      eq(agentConfig.agentImage, input.expected.agentImage),
    ))
    .returning(agentSelection);
  if (updated) return updated;

  const existing = await getAgentForUser(userEmail, agentId, database);
  if (!existing) throw new AgentNotFoundError();
  // A response may have been lost after an earlier successful PUT. Replaying
  // its desired values is safe, while a stale different draft must not write.
  if (existing.name === input.name && existing.description === input.description && existing.agentImage === input.agentImage) {
    return existing;
  }
  throw new AgentUpdateConflictError();
}

/** Remove the definition and its private children together, scoped to its owner. */
export async function deleteAgentForUser(email: string, agentId: string, database: AgentDeletionDatabase = db) {
  const normalizedId = agentId.trim().toLowerCase();
  const userEmail = email.trim().toLowerCase();
  if (!isAgentId(normalizedId)) throw new AgentNotFoundError();
  return database.transaction(async transaction => {
    const scope = and(eq(agentConfig.userEmail, userEmail), eq(agentConfig.agentId, normalizedId));
    // Block new FK-backed runtime rows, including providers with no saved row.
    // Fail fast on contention so a routine-first scheduler cannot deadlock
    // while trying to insert its occurrence under this agent's FK.
    const [owned] = await transaction.select({ agentId: agentConfig.agentId }).from(agentConfig)
      .where(scope).limit(1).for("update", { noWait: true });
    if (!owned) throw new AgentNotFoundError();
    // Match scheduler order: lock definitions before their run receipts.
    await transaction.select({ routineId: routines.routineId }).from(routines)
      .where(and(eq(routines.userEmail, userEmail), eq(routines.agentId, normalizedId))).for("update", { noWait: true });
    const state = await readAgentDeletionState(userEmail, normalizedId, transaction, true);
    assertAgentDeletionIdle(state);
    assertAgentDeletionSessionsClosed(state);
    await transaction.select({ id: agentContinuations.id }).from(agentContinuations)
      .where(and(eq(agentContinuations.userEmail, userEmail), eq(agentContinuations.agentId, normalizedId))).for("update", { noWait: true });
    // These older FKs use NO ACTION. Newer private tables (run receipts,
    // chat history and runtime identities) already cascade from agentConfig.
    await transaction.delete(routines).where(and(eq(routines.userEmail, userEmail), eq(routines.agentId, normalizedId)));
    await transaction.delete(agentContinuations).where(and(eq(agentContinuations.userEmail, userEmail), eq(agentContinuations.agentId, normalizedId)));
    const [deleted] = await transaction.delete(agentConfig).where(scope).returning({ agentId: agentConfig.agentId });
    if (!deleted) throw new AgentNotFoundError();
    // Provider cleanup registries intentionally survive deletion. Their
    // existing cleanup workers retain the identity needed to release sessions.
    return deleted;
  }).catch((error: unknown) => {
    const databaseError = error as { code?: string; cause?: { code?: string } };
    if ((databaseError.cause?.code ?? databaseError.code) === "55P03") throw new AgentDeletionError();
    throw error;
  });
}

/** Used before lifecycle cleanup, and rechecked under locks before final deletion. */
export async function readAgentDeletionState(email: string, agentId: string, database: AgentDeletionReadDatabase = db, lock = false): Promise<AgentDeletionState> {
  const owner = email.trim().toLowerCase();
  const browsersQuery = database.select().from(agentBrowsers).where(and(eq(agentBrowsers.userEmail, owner), eq(agentBrowsers.agentId, agentId)));
  const browsers = await (lock ? browsersQuery.for("update", { noWait: true }) : browsersQuery);
  const desktopsQuery = database.select().from(agentDesktops).where(and(eq(agentDesktops.userEmail, owner), eq(agentDesktops.agentId, agentId)));
  const desktops = await (lock ? desktopsQuery.for("update", { noWait: true }) : desktopsQuery);
  const runsQuery = database.select({ status: routineRuns.status }).from(routineRuns).where(and(eq(routineRuns.userEmail, owner), eq(routineRuns.agentId, agentId)));
  const runs = await (lock ? runsQuery.for("update", { noWait: true }) : runsQuery);
  const chatsQuery = database.select({ pendingRequestId: agentChatHistory.pendingRequestId, pendingStartedAt: agentChatHistory.pendingStartedAt }).from(agentChatHistory)
    .where(and(eq(agentChatHistory.userEmail, owner), eq(agentChatHistory.agentId, agentId)));
  const chats = await (lock ? chatsQuery.for("update", { noWait: true }) : chatsQuery);
  return { browsers, desktops, runs, chats };
}
