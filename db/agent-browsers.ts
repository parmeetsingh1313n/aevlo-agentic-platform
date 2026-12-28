import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, isNotNull, lte, or, gt, notInArray, asc, desc, getTableColumns, notExists, sql } from "drizzle-orm";
import { db, agentConfig, agentBrowsers, steelBrowserSessions } from "@/db";
import { finalizeBrowserSessionSummary } from "@/db/browser-session-summaries";
import type { BrowserRecord, BrowserRecordPatch, BrowserStore, SteelBrowserRecord, SteelBrowserRegistry } from "@/lib/browser-store";
import { browserProviderSchema, type BrowserProvider } from "@/lib/browser-types";
import { getBrowserTaskLeaseId } from "@/lib/browser-task-context";

type BrowserDatabase = Pick<typeof db, "select" | "insert" | "update" | "transaction">;
function assertProvider(provider: BrowserProvider): void {
  if (!browserProviderSchema.safeParse(provider).success) throw new Error("BROWSER_PROVIDER_INVALID");
}
const scope = (email: string, agentId: string, provider: BrowserProvider) => and(
  eq(agentBrowsers.userEmail, email.trim().toLowerCase()), eq(agentBrowsers.agentId, agentId), eq(agentBrowsers.provider, provider),
);
const selection = {
  agentId: agentBrowsers.agentId, userEmail: agentBrowsers.userEmail, provider: agentBrowsers.provider,
  profileId: agentBrowsers.profileId, sessionId: agentBrowsers.sessionId, status: agentBrowsers.status,
  creationKey: agentBrowsers.creationKey, startedAt: agentBrowsers.startedAt, lastActivityAt: agentBrowsers.lastActivityAt,
  closedSessionId: agentBrowsers.closedSessionId, closeReason: agentBrowsers.closeReason,
};

export function createAgentBrowserStore(database: BrowserDatabase = db, now = () => new Date()): BrowserStore {
  return {
    async read(email, agentId, provider) {
      assertProvider(provider);
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, email.trim().toLowerCase()), eq(agentConfig.agentId, agentId))).limit(1);
      if (!agent) throw new Error("BROWSER_AGENT_NOT_FOUND");
      const [record] = await database.select(selection).from(agentBrowsers).where(scope(email, agentId, provider)).limit(1);
      return record ? { ...record, provider } : null;
    },
    async acquire(email, agentId, provider) {
      assertProvider(provider);
      const ownerEmail = email.trim().toLowerCase();
      const taskLeaseId = getBrowserTaskLeaseId(ownerEmail, agentId, provider);
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, ownerEmail), eq(agentConfig.agentId, agentId))).limit(1);
      getBrowserTaskLeaseId(ownerEmail, agentId, provider);
      if (!agent) throw new Error("BROWSER_AGENT_NOT_FOUND");
      await database.insert(agentBrowsers).values({ agentId, userEmail: ownerEmail, provider }).onConflictDoNothing();
      getBrowserTaskLeaseId(ownerEmail, agentId, provider);
      const leaseId = randomUUID();
      const timestamp = now();
      const [record] = await database.update(agentBrowsers).set({ leaseId, leaseExpiresAt: new Date(timestamp.getTime() + 180_000), updatedAt: timestamp })
        .where(and(scope(ownerEmail, agentId, provider), or(isNull(agentBrowsers.leaseExpiresAt), lte(agentBrowsers.leaseExpiresAt, timestamp)),
          taskLeaseId
            ? and(eq(agentBrowsers.taskLeaseId, taskLeaseId), gt(agentBrowsers.taskLeaseExpiresAt, timestamp))
            : or(isNull(agentBrowsers.taskLeaseExpiresAt), lte(agentBrowsers.taskLeaseExpiresAt, timestamp)),
        ))
        .returning(selection);
      try {
        getBrowserTaskLeaseId(ownerEmail, agentId, provider);
      } catch (error) {
        // A claim that settled after task loss must not outlive its task fence.
        if (record) await database.update(agentBrowsers).set({ leaseId: null, leaseExpiresAt: null, updatedAt: now() })
          .where(and(scope(ownerEmail, agentId, provider), eq(agentBrowsers.leaseId, leaseId)));
        throw error;
      }
      return record ? { leaseId, record: { ...record, provider } } : null;
    },
    async save(email, agentId, provider, leaseId, patch: BrowserRecordPatch): Promise<BrowserRecord> {
      assertProvider(provider);
      const timestamp = now();
      const write = async (connection: Pick<BrowserDatabase, "update">): Promise<BrowserRecord> => {
        const [record] = await connection.update(agentBrowsers).set({ ...patch, updatedAt: timestamp })
          .where(and(scope(email, agentId, provider), eq(agentBrowsers.leaseId, leaseId), gt(agentBrowsers.leaseExpiresAt, timestamp))).returning(selection);
        if (!record) throw new Error("BROWSER_LEASE_LOST");
        return { ...record, provider };
      };
      if (!patch.closedSessionId) return write(database);
      return database.transaction(async transaction => {
        const record = await write(transaction);
        await finalizeBrowserSessionSummary(record, timestamp, transaction);
        return record;
      });
    },
    async observeClosed(email, agentId, provider, sessionId) {
      assertProvider(provider);
      return database.transaction(async transaction => {
        const where = and(scope(email, agentId, provider), eq(agentBrowsers.sessionId, sessionId));
        const [record] = await transaction.select({ ...selection, leaseExpiresAt: agentBrowsers.leaseExpiresAt,
          taskLeaseExpiresAt: agentBrowsers.taskLeaseExpiresAt }).from(agentBrowsers).where(where).limit(1).for("update");
        if (!record || record.closedSessionId === sessionId) return true;
        const timestamp = now();
        if (record.leaseExpiresAt && record.leaseExpiresAt > timestamp ||
            record.taskLeaseExpiresAt && record.taskLeaseExpiresAt > timestamp) return false;
        // Steel still needs its normal paid-session release and registry cleanup.
        // Preserve that identity until close/ready/reconciliation performs it.
        const terminal = { closedSessionId: sessionId, closeReason: "unknown" as const };
        await transaction.update(agentBrowsers).set({ ...terminal, updatedAt: timestamp,
          ...(provider === "playwright" ? { sessionId: null, creationKey: null, status: "stopped" as const } : {}),
        }).where(where);
        await finalizeBrowserSessionSummary({ ...record, provider, ...terminal }, timestamp, transaction);
        return true;
      });
    },
    async release(email, agentId, provider, leaseId) {
      assertProvider(provider);
      await database.update(agentBrowsers).set({ leaseId: null, leaseExpiresAt: null, updatedAt: now() })
        .where(and(scope(email, agentId, provider), eq(agentBrowsers.leaseId, leaseId)));
    },
    async renew(email, agentId, provider, leaseId) {
      assertProvider(provider);
      const timestamp = now();
      const [record] = await database.update(agentBrowsers).set({ leaseExpiresAt: new Date(timestamp.getTime() + 180_000), updatedAt: timestamp })
        .where(and(scope(email, agentId, provider), eq(agentBrowsers.leaseId, leaseId), gt(agentBrowsers.leaseExpiresAt, timestamp))).returning({ agentId: agentBrowsers.agentId });
      if (!record) throw new Error("BROWSER_LEASE_LOST");
    },
  };
}
export const agentBrowserStore = createAgentBrowserStore();

// The worker's cheap EXISTS probe and the actual cleanup must see the same
// candidates, including sessions left behind by deleted agents.
export function steelCleanupCandidates(timestamp: Date) {
  const orphaned = sql<boolean>`${notExists(sql`(select 1 from ${agentConfig} where ${agentConfig.agentId} = ${steelBrowserSessions.agentId} and ${agentConfig.userEmail} = ${steelBrowserSessions.userEmail})`)}`;
  const filter = and(
    notInArray(steelBrowserSessions.state, ["closed", "rejected"]),
    or(eq(steelBrowserSessions.state, "closing"), orphaned, lte(steelBrowserSessions.expiresAt, timestamp),
      and(isNotNull(steelBrowserSessions.sessionId), or(
        lte(steelBrowserSessions.expiresAt, new Date(timestamp.getTime() + 180_000)),
        lte(steelBrowserSessions.lastActivityAt, new Date(timestamp.getTime() - 600_000))))),
  );
  return { orphaned, filter };
}

export function createSteelBrowserRegistry(database: BrowserDatabase = db): SteelBrowserRegistry {
  return {
    async begin(record) {
      const [saved] = await database.insert(steelBrowserSessions).values(record).onConflictDoNothing().returning();
      if (!saved) throw new Error("BROWSER_CREATE_ALREADY_REGISTERED");
      return saved;
    },
    async byCreation(creationKey) {
      const [record] = await database.select().from(steelBrowserSessions).where(eq(steelBrowserSessions.creationKey, creationKey)).limit(1);
      return record ?? null;
    },
    async bySession(sessionId) {
      const [record] = await database.select().from(steelBrowserSessions).where(eq(steelBrowserSessions.sessionId, sessionId)).limit(1);
      return record ?? null;
    },
    async byProfile(profileId) {
      const [record] = await database.select().from(steelBrowserSessions).where(eq(steelBrowserSessions.profileId, profileId))
        .orderBy(desc(notInArray(steelBrowserSessions.state, ["closed", "rejected"])), desc(steelBrowserSessions.updatedAt),
          desc(steelBrowserSessions.createdAt), desc(steelBrowserSessions.creationKey)).limit(1);
      return record ?? null;
    },
    async update(creationKey, patch): Promise<SteelBrowserRecord> {
      const [record] = await database.update(steelBrowserSessions).set(patch).where(eq(steelBrowserSessions.creationKey, creationKey)).returning();
      if (!record) throw new Error("BROWSER_CREATE_REGISTRY_LOST");
      return record;
    },
    async pendingCleanup(timestamp, limit) {
      const { orphaned, filter } = steelCleanupCandidates(timestamp);
      return database.select({ ...getTableColumns(steelBrowserSessions), orphaned }).from(steelBrowserSessions)
        .where(filter).orderBy(asc(steelBrowserSessions.updatedAt)).limit(Math.min(20, Math.max(1, limit)));
    },
  };
}
export const steelBrowserRegistry = createSteelBrowserRegistry();
