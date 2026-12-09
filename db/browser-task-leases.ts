import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { db, agentBrowsers, agentConfig } from "@/db";
import type { BrowserTaskScope } from "@/lib/browser-task-context";
import { BrowserRuntimeError, browserProviderSchema } from "@/lib/browser-types";

export type BrowserTaskLease = { taskLeaseId: string };
export type BrowserTaskLeaseStore = {
  acquire(scope: BrowserTaskScope, leaseMs?: number): Promise<BrowserTaskLease | null>;
  renew(scope: BrowserTaskScope, taskLeaseId: string, leaseMs?: number): Promise<void>;
  release(scope: BrowserTaskScope, taskLeaseId: string): Promise<void>;
};
type BrowserTaskDatabase = Pick<typeof db, "select" | "insert" | "update">;
export const BROWSER_TASK_LEASE_MS = 90_000;

function validate(scope: BrowserTaskScope, leaseMs = BROWSER_TASK_LEASE_MS): void {
  if (!browserProviderSchema.safeParse(scope.provider).success) throw new BrowserRuntimeError("Choose a supported browser method.", 400, "BROWSER_PROVIDER_INVALID");
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error("BROWSER_TASK_LEASE_DURATION_INVALID");
}
const ownership = (scope: BrowserTaskScope) => and(
  eq(agentBrowsers.userEmail, scope.ownerEmail.trim().toLowerCase()),
  eq(agentBrowsers.agentId, scope.agentId), eq(agentBrowsers.provider, scope.provider),
);

export function createBrowserTaskLeaseStore(database: BrowserTaskDatabase = db, now = () => new Date()): BrowserTaskLeaseStore {
  return {
    async acquire(scope, leaseMs = BROWSER_TASK_LEASE_MS) {
      validate(scope, leaseMs);
      const ownerEmail = scope.ownerEmail.trim().toLowerCase();
      const [agent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
        .where(and(eq(agentConfig.userEmail, ownerEmail), eq(agentConfig.agentId, scope.agentId))).limit(1);
      if (!agent) throw new BrowserRuntimeError("This agent is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
      await database.insert(agentBrowsers).values({ agentId: scope.agentId, userEmail: ownerEmail, provider: scope.provider }).onConflictDoNothing();
      const timestamp = now(), taskLeaseId = randomUUID();
      const [record] = await database.update(agentBrowsers).set({ taskLeaseId, taskLeaseExpiresAt: new Date(timestamp.getTime() + leaseMs), updatedAt: timestamp })
        .where(and(ownership(scope),
          or(isNull(agentBrowsers.taskLeaseExpiresAt), lte(agentBrowsers.taskLeaseExpiresAt, timestamp)),
          or(isNull(agentBrowsers.leaseExpiresAt), lte(agentBrowsers.leaseExpiresAt, timestamp)),
        )).returning({ taskLeaseId: agentBrowsers.taskLeaseId });
      return record ? { taskLeaseId: record.taskLeaseId! } : null;
    },
    async renew(scope, taskLeaseId, leaseMs = BROWSER_TASK_LEASE_MS) {
      validate(scope, leaseMs); const timestamp = now();
      const [record] = await database.update(agentBrowsers).set({ taskLeaseExpiresAt: new Date(timestamp.getTime() + leaseMs), updatedAt: timestamp })
        .where(and(ownership(scope), eq(agentBrowsers.taskLeaseId, taskLeaseId), gt(agentBrowsers.taskLeaseExpiresAt, timestamp)))
        .returning({ taskLeaseId: agentBrowsers.taskLeaseId });
      if (!record) throw new BrowserRuntimeError("Browser task ownership was lost. Verify the website before retrying.", 409, "BROWSER_TASK_LEASE_LOST");
    },
    async release(scope, taskLeaseId) {
      validate(scope);
      await database.update(agentBrowsers).set({ taskLeaseId: null, taskLeaseExpiresAt: null, updatedAt: now() })
        .where(and(ownership(scope), eq(agentBrowsers.taskLeaseId, taskLeaseId)));
    },
  };
}

export const browserTaskLeaseStore = createBrowserTaskLeaseStore();
