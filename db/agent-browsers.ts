import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lte, or, gt } from "drizzle-orm";
import { db, agentConfig, agentBrowsers } from "@/db";
import type { BrowserRecord, BrowserRecordPatch, BrowserStore } from "@/lib/browser-store";
import type { BrowserProvider } from "@/lib/browser-types";

type BrowserDatabase = Pick<typeof db, "select" | "insert" | "update">;
const scope = (email: string, agentId: string, provider: BrowserProvider) => and(
  eq(agentBrowsers.userEmail, email.trim().toLowerCase()), eq(agentBrowsers.agentId, agentId), eq(agentBrowsers.provider, provider),
);
const selection = {
  agentId: agentBrowsers.agentId, userEmail: agentBrowsers.userEmail, provider: agentBrowsers.provider,
  profileId: agentBrowsers.profileId, sessionId: agentBrowsers.sessionId, status: agentBrowsers.status,
  creationKey: agentBrowsers.creationKey, startedAt: agentBrowsers.startedAt, lastActivityAt: agentBrowsers.lastActivityAt,
};

export function createAgentBrowserStore(database: BrowserDatabase = db, now = () => new Date()): BrowserStore {
  return {
    async read(email, agentId, provider) {
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, email.trim().toLowerCase()), eq(agentConfig.agentId, agentId))).limit(1);
      if (!agent) throw new Error("BROWSER_AGENT_NOT_FOUND");
      const [record] = await database.select(selection).from(agentBrowsers).where(scope(email, agentId, provider)).limit(1);
      return record ?? null;
    },
    async acquire(email, agentId, provider) {
      const ownerEmail = email.trim().toLowerCase();
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, ownerEmail), eq(agentConfig.agentId, agentId))).limit(1);
      if (!agent) throw new Error("BROWSER_AGENT_NOT_FOUND");
      await database.insert(agentBrowsers).values({ agentId, userEmail: ownerEmail, provider }).onConflictDoNothing();
      const leaseId = randomUUID();
      const timestamp = now();
      const [record] = await database.update(agentBrowsers).set({ leaseId, leaseExpiresAt: new Date(timestamp.getTime() + 180_000), updatedAt: timestamp })
        .where(and(scope(ownerEmail, agentId, provider), or(isNull(agentBrowsers.leaseExpiresAt), lte(agentBrowsers.leaseExpiresAt, timestamp))))
        .returning(selection);
      return record ? { leaseId, record } : null;
    },
    async save(email, agentId, provider, leaseId, patch: BrowserRecordPatch): Promise<BrowserRecord> {
      const timestamp = now();
      const [record] = await database.update(agentBrowsers).set({ ...patch, updatedAt: timestamp })
        .where(and(scope(email, agentId, provider), eq(agentBrowsers.leaseId, leaseId), gt(agentBrowsers.leaseExpiresAt, timestamp))).returning(selection);
      if (!record) throw new Error("BROWSER_LEASE_LOST");
      return record;
    },
    async release(email, agentId, provider, leaseId) {
      await database.update(agentBrowsers).set({ leaseId: null, leaseExpiresAt: null, updatedAt: now() })
        .where(and(scope(email, agentId, provider), eq(agentBrowsers.leaseId, leaseId)));
    },
  };
}
export const agentBrowserStore = createAgentBrowserStore();
