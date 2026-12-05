import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { db, agentConfig, agentDesktops } from "@/db";
import type { DesktopRecord, DesktopRecordPatch, DesktopStore } from "@/lib/desktop-store";

type DesktopDatabase = Pick<typeof db, "select" | "insert" | "update">;
const scope = (email: string, agentId: string) => and(eq(agentDesktops.userEmail, email.trim().toLowerCase()), eq(agentDesktops.agentId, agentId));
const selection = {
  agentId: agentDesktops.agentId, userEmail: agentDesktops.userEmail,
  sessionId: agentDesktops.sessionId, status: agentDesktops.status, creationKey: agentDesktops.creationKey,
  startedAt: agentDesktops.startedAt, lastActivityAt: agentDesktops.lastActivityAt,
};

export function createAgentDesktopStore(database: DesktopDatabase = db, now = () => new Date()): DesktopStore {
  return {
    async read(email, agentId) {
      const [record] = await database.select(selection).from(agentDesktops).where(scope(email, agentId)).limit(1);
      return record ?? null;
    },
    async acquire(email, agentId) {
      const ownerEmail = email.trim().toLowerCase();
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, ownerEmail), eq(agentConfig.agentId, agentId))).limit(1);
      if (!agent) throw new Error("DESKTOP_AGENT_NOT_FOUND");
      await database.insert(agentDesktops).values({ agentId, userEmail: ownerEmail }).onConflictDoNothing({ target: agentDesktops.agentId });
      const leaseId = randomUUID();
      const timestamp = now();
      const [record] = await database.update(agentDesktops).set({ leaseId, leaseExpiresAt: new Date(timestamp.getTime() + 180_000), updatedAt: timestamp })
        .where(and(scope(ownerEmail, agentId), or(isNull(agentDesktops.leaseExpiresAt), lte(agentDesktops.leaseExpiresAt, timestamp))))
        .returning(selection);
      return record ? { leaseId, record } : null;
    },
    async save(email, agentId, leaseId, patch: DesktopRecordPatch): Promise<DesktopRecord> {
      const [record] = await database.update(agentDesktops).set({ ...patch, updatedAt: now() })
        .where(and(scope(email, agentId), eq(agentDesktops.leaseId, leaseId))).returning(selection);
      if (!record) throw new Error("DESKTOP_LEASE_LOST");
      return record;
    },
    async release(email, agentId, leaseId) {
      await database.update(agentDesktops).set({ leaseId: null, leaseExpiresAt: null, updatedAt: now() })
        .where(and(scope(email, agentId), eq(agentDesktops.leaseId, leaseId)));
    },
  };
}

export const agentDesktopStore = createAgentDesktopStore();
