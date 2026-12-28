import "server-only";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { db, routineRuns, routines, steelBrowserSessions, websiteMonitorChecks, websiteMonitorDeliveries, websiteMonitors } from "@/db";
import type { DueScans } from "@/lib/inngest/scan-schedule";
import { steelCleanupCandidates } from "./agent-browsers";
import { expiredRoutineRunFilter } from "./routine-runs";
import { expiredMonitorDelivery } from "./website-monitors";

/** One read-only round trip. Never fetch URLs, instructions or credentials.
 * A positive result just asks the normal scan to recheck and lock rows.
 * Include manual outboxes and interrupted work even with no active schedules.
 */
export async function readDueScans(now = new Date(), database: Pick<typeof db, "execute"> = db): Promise<DueScans> {
  const dueRoutine = and(eq(routines.mode, "routine"), eq(routines.isActive, true), lte(routines.nextRunAt, now));
  const pendingRun = or(eq(routineRuns.status, "queued"), expiredRoutineRunFilter(now));
  const dueMonitor = and(eq(websiteMonitors.isActive, true), lte(websiteMonitors.nextCheckAt, now));
  const pendingCheck = or(eq(websiteMonitorChecks.status, "queued"),
    and(eq(websiteMonitorChecks.status, "running"), lte(websiteMonitorChecks.leaseExpiresAt, now)));
  const pendingDelivery = or(eq(websiteMonitorDeliveries.status, "pending"),
    and(eq(websiteMonitorDeliveries.status, "dispatched"), expiredMonitorDelivery(now)));

  const result = await database.execute<DueScans>(sql`select
    exists(select 1 from ${routines} where ${dueRoutine})
      or exists(select 1 from ${routineRuns} where ${pendingRun}) as routines,
    exists(select 1 from ${websiteMonitors} where ${dueMonitor})
      or exists(select 1 from ${websiteMonitorChecks} where ${pendingCheck})
      or exists(select 1 from ${websiteMonitorDeliveries} where ${pendingDelivery}) as monitors,
    exists(select 1 from ${steelBrowserSessions} where ${steelCleanupCandidates(now).filter}) as steel`);
  // postgres-js returns a row array, Neon returns a query result.
  const rows = result && typeof result === "object" && "rows" in result ? result.rows : result;
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || typeof row.routines !== "boolean" || typeof row.monitors !== "boolean" || typeof row.steel !== "boolean") {
    throw new Error("Worker schedule query did not return availability.");
  }
  return { routines: row.routines, monitors: row.monitors, steel: row.steel };
}
