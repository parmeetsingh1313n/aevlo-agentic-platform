import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db, agentConfig, routines, routineRuns, websiteMonitors, websiteMonitorChecks, websiteMonitorEvents, websiteMonitorDeliveries,
  type WebsiteMonitorRecord, type WebsiteMonitorCheckRecord } from "@/db";
import { parseMonitorConfig, normalizeMonitorSnapshot, monitorSnapshotsEqual, nextMonitorCheck,
  type MonitorConfig, type MonitorSnapshot, type MonitorSummary, type MonitorCheckSummary, type MonitorOutcome, type ClaimedMonitorCheck } from "@/lib/website-monitor";
import { appendRoutineChatResult } from "@/db/agent-chat-history";

type MonitorDatabase = Pick<typeof db, "select" | "insert" | "update" | "delete" | "transaction">;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const MONITOR_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const MONITOR_EXECUTION_LEASE_MS = 5 * 60_000;
export const MONITOR_DELIVERY_LEASE_MS = 5 * 60_000;
const BATCH = 50;
const PREVIEW_MAX_AGE_MS = 5 * 60_000;
export class MonitorError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); this.name = "MonitorError"; }
}
const owner = (email: string) => email.trim().toLowerCase();
const validNow = (now: Date) => { if (!Number.isFinite(now.getTime())) throw new Error("A valid monitor time is required."); return now; };
const scope = (email: string, agentId: string, monitorId?: string) => and(eq(websiteMonitors.userEmail, owner(email)), eq(websiteMonitors.agentId, agentId), ...(monitorId ? [eq(websiteMonitors.monitorId, monitorId)] : []));
const notFound = () => new MonitorError("This monitor is unavailable.", 404, "MONITOR_NOT_FOUND");
const conflict = () => new MonitorError("This monitor changed. Reload it before continuing.", 409, "MONITOR_CONFLICT");
function configOrThrow(input: MonitorConfig): MonitorConfig {
  const config = parseMonitorConfig(input);
  if (!config) throw new MonitorError("Review the monitor configuration.", 400, "MONITOR_INVALID");
  return config;
}
function summary(row: WebsiteMonitorRecord): MonitorSummary {
  return { monitorId: row.monitorId, routineId: row.routineId, agentId: row.agentId, name: row.config.name, config: row.config,
    version: row.version, isActive: row.isActive, nextCheckAt: row.nextCheckAt?.toISOString() ?? null,
    previewReady: Boolean(row.previewVersion === row.version && row.previewSnapshot && row.previewedAt && Date.now() - row.previewedAt.getTime() <= PREVIEW_MAX_AGE_MS),
    previewSnapshot: row.previewVersion === row.version ? row.previewSnapshot : null, baseline: row.baseline, lastCheck: row.lastCheck };
}
function checkSummary(row: WebsiteMonitorCheckRecord): MonitorCheckSummary {
  return { checkId: row.checkId, monitorId: row.monitorId, status: row.status, scheduledFor: row.scheduledFor.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null, finishedAt: row.finishedAt?.toISOString() ?? null,
    message: row.message, code: row.code };
}
async function lockMonitor(email: string, agentId: string, monitorId: string, transaction: Transaction, expectedVersion?: string) {
  const [row] = await transaction.select().from(websiteMonitors).where(scope(email, agentId, monitorId)).limit(1).for("update");
  if (!row) throw notFound();
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw conflict();
  return row;
}
async function cancelMonitorWork(row: WebsiteMonitorRecord, now: Date, transaction: Transaction) {
  await transaction.update(websiteMonitorChecks).set({ status: "cancelled", finishedAt: now, executionId: null, leaseExpiresAt: null,
    code: "MONITOR_CANCELLED", message: "The monitor was paused, edited, or removed." }).where(and(eq(websiteMonitorChecks.monitorId, row.monitorId),
    eq(websiteMonitorChecks.agentId, row.agentId), eq(websiteMonitorChecks.userEmail, row.userEmail), sql`${websiteMonitorChecks.status} in ('queued','running')`));
  await transaction.update(websiteMonitorDeliveries).set({ status: "cancelled", finishedAt: now, result: "The monitor was paused, edited, or removed before delivery." })
    .where(and(eq(websiteMonitorDeliveries.monitorId, row.monitorId), eq(websiteMonitorDeliveries.agentId, row.agentId),
      eq(websiteMonitorDeliveries.userEmail, row.userEmail), eq(websiteMonitorDeliveries.status, "pending")));
}

export async function createMonitorForUser(email: string, agentId: string, input: MonitorConfig,
  conversion: { routineId?: string; expectedVersion?: string } = {}, database: MonitorDatabase = db): Promise<MonitorSummary> {
  const config = configOrThrow(input), now = new Date();
  return database.transaction(async transaction => {
    const [agent] = await transaction.select({ agentId: agentConfig.agentId }).from(agentConfig)
      .where(and(eq(agentConfig.userEmail, owner(email)), eq(agentConfig.agentId, agentId))).limit(1).for("update");
    if (!agent) throw new MonitorError("This agent is unavailable.", 404, "AGENT_NOT_FOUND");
    if (conversion.routineId) {
      const version = sql<string>`${routines}.${sql.identifier("xmin")}::text`;
      const [routine] = await transaction.select({ routineId: routines.routineId, browser: routines.browser, mode: routines.mode, version: version.as("version") })
        .from(routines).where(and(eq(routines.userEmail, owner(email)), eq(routines.agentId, agentId), eq(routines.routineId, conversion.routineId))).limit(1).for("update");
      if (!routine || !routine.browser || routine.mode !== "routine") throw new MonitorError("Choose an available saved browser routine.", 404, "MONITOR_NOT_FOUND");
      if (!conversion.expectedVersion || routine.version !== conversion.expectedVersion) throw conflict();
      await transaction.update(routines).set({ mode: "monitor", isActive: false, nextRunAt: null })
        .where(and(eq(routines.routineId, routine.routineId), eq(routines.agentId, agentId), eq(routines.userEmail, owner(email))));
      // Keep every receipt; remove both scheduled and manual dispatch authority.
      await transaction.update(routineRuns).set({ cancelRequested: true, status: "cancelled", finishedAt: now,
        executionId: null, executionLeaseExpiresAt: null, code: "ROUTINE_CONVERTED_TO_MONITOR", error: "This routine was converted to read-only monitoring." })
        .where(and(eq(routineRuns.routineId, routine.routineId), eq(routineRuns.agentId, agentId), eq(routineRuns.userEmail, owner(email)), sql`${routineRuns.status} in ('queued','running')`));
    }
    const [row] = await transaction.insert(websiteMonitors).values({ monitorId: randomUUID(), routineId: conversion.routineId ?? null,
      agentId, userEmail: owner(email), version: randomUUID(), config, isActive: false, createdAt: now, updatedAt: now }).returning();
    return summary(row);
  });
}
export async function listMonitorsForUser(email: string, agentId: string, database: MonitorDatabase = db): Promise<MonitorSummary[]> {
  return (await database.select().from(websiteMonitors).where(scope(email, agentId)).orderBy(desc(websiteMonitors.createdAt), desc(websiteMonitors.monitorId)).limit(200)).map(summary);
}
export async function getMonitorForUser(email: string, agentId: string, monitorId: string, database: MonitorDatabase = db): Promise<MonitorSummary | null> {
  const [row] = await database.select().from(websiteMonitors).where(scope(email, agentId, monitorId)).limit(1);
  return row ? summary(row) : null;
}
export async function updateMonitorForUser(email: string, agentId: string, monitorId: string, expectedVersion: string,
  input: MonitorConfig, database: MonitorDatabase = db): Promise<MonitorSummary> {
  const config = configOrThrow(input), now = new Date();
  return database.transaction(async transaction => {
    const current = await lockMonitor(email, agentId, monitorId, transaction, expectedVersion);
    await cancelMonitorWork(current, now, transaction);
    const [row] = await transaction.update(websiteMonitors).set({ config, version: randomUUID(), isActive: false, nextCheckAt: null,
      baseline: null, previewSnapshot: null, previewVersion: null, previewedAt: null, reconnectIncidentId: null, lastCheck: null, updatedAt: now })
      .where(scope(email, agentId, monitorId)).returning();
    return summary(row);
  });
}
/** Called only by the owned server preview path, never by a client snapshot API. */
export async function saveMonitorPreview(email: string, agentId: string, monitorId: string, expectedVersion: string,
  snapshots: MonitorSnapshot[], database: MonitorDatabase = db): Promise<MonitorSummary> {
  const now = new Date();
  return database.transaction(async transaction => {
    const current = await lockMonitor(email, agentId, monitorId, transaction, expectedVersion);
    if (current.isActive) throw new MonitorError("Pause this monitor before previewing its definition.", 409, "MONITOR_CONFLICT");
    const valid = snapshots.length === 2 ? snapshots.map(snapshot => normalizeMonitorSnapshot(current.config, snapshot)) : [];
    const times = valid.map(snapshot => snapshot ? Date.parse(snapshot.observedAt) : NaN);
    if (!valid[0] || !valid[1] || !monitorSnapshotsEqual(valid[0], valid[1]) || !times.every(time => Number.isFinite(time) && time <= now.getTime() && now.getTime() - time <= PREVIEW_MAX_AGE_MS) || times[1] <= times[0]) {
      throw new MonitorError("Two fresh, complete, equivalent observations are required before activation.", 409, "MONITOR_PREVIEW_REQUIRED");
    }
    const [row] = await transaction.update(websiteMonitors).set({ previewSnapshot: valid[1], previewVersion: current.version, previewedAt: now, updatedAt: now })
      .where(scope(email, agentId, monitorId)).returning();
    return summary(row);
  });
}
export async function setMonitorActive(email: string, agentId: string, monitorId: string, expectedVersion: string, active: boolean,
  database: MonitorDatabase = db): Promise<MonitorSummary> {
  const now = new Date();
  return database.transaction(async transaction => {
    const current = await lockMonitor(email, agentId, monitorId, transaction, expectedVersion);
    if (active && (!current.previewSnapshot || current.previewVersion !== current.version || !current.previewedAt || now.getTime() - current.previewedAt.getTime() > PREVIEW_MAX_AGE_MS)) {
      throw new MonitorError("Preview two fresh equivalent observations before activation.", 409, "MONITOR_PREVIEW_REQUIRED");
    }
    if (!active) await cancelMonitorWork(current, now, transaction);
    const [row] = await transaction.update(websiteMonitors).set({ isActive: active, nextCheckAt: active ? nextMonitorCheck(current.config, now) : null,
      ...(active && !current.baseline ? { baseline: current.previewSnapshot } : {}), updatedAt: now }).where(scope(email, agentId, monitorId)).returning();
    return summary(row);
  });
}
export async function deleteMonitorForUser(email: string, agentId: string, monitorId: string, expectedVersion: string, database: MonitorDatabase = db) {
  return database.transaction(async transaction => {
    const row = await lockMonitor(email, agentId, monitorId, transaction, expectedVersion);
    await cancelMonitorWork(row, new Date(), transaction);
    await transaction.delete(websiteMonitors).where(scope(email, agentId, monitorId));
    return { monitorId };
  });
}
export async function listMonitorChecksForUser(email: string, agentId: string, monitorId: string, database: MonitorDatabase = db): Promise<MonitorCheckSummary[]> {
  if (!await getMonitorForUser(email, agentId, monitorId, database)) throw notFound();
  const rows = await database.select().from(websiteMonitorChecks).where(and(eq(websiteMonitorChecks.userEmail, owner(email)), eq(websiteMonitorChecks.agentId, agentId),
    eq(websiteMonitorChecks.monitorId, monitorId), sql`${websiteMonitorChecks.createdAt} > ${new Date(Date.now() - MONITOR_HISTORY_RETENTION_MS).toISOString()}::timestamptz`))
    .orderBy(desc(websiteMonitorChecks.createdAt), desc(websiteMonitorChecks.checkId)).limit(100);
  const result: MonitorCheckSummary[] = [];
  for (const row of rows) {
    const [delivery] = await database.select({ status: websiteMonitorDeliveries.status, result: websiteMonitorDeliveries.result })
      .from(websiteMonitorEvents).innerJoin(websiteMonitorDeliveries, eq(websiteMonitorEvents.eventId, websiteMonitorDeliveries.eventId))
      .where(and(eq(websiteMonitorEvents.checkId, row.checkId), eq(websiteMonitorEvents.userEmail, owner(email)), eq(websiteMonitorEvents.agentId, agentId))).limit(1);
    result.push({ ...checkSummary(row), ...(delivery ? { deliveryStatus: delivery.status, deliveryMessage: delivery.result?.slice(0, 16_000) ?? null } : {}) });
  }
  return result;
}
async function insertCheck(row: WebsiteMonitorRecord, scheduledFor: Date, trigger: "scheduled" | "manual", now: Date, transaction: Transaction) {
  const [created] = await transaction.insert(websiteMonitorChecks).values({ checkId: randomUUID(), monitorId: row.monitorId, agentId: row.agentId,
    userEmail: row.userEmail, version: row.version, scheduledFor, trigger, status: "queued", createdAt: now })
    .onConflictDoNothing({ target: [websiteMonitorChecks.monitorId, websiteMonitorChecks.version, websiteMonitorChecks.scheduledFor] })
    .returning({ checkId: websiteMonitorChecks.checkId, monitorId: websiteMonitorChecks.monitorId, status: websiteMonitorChecks.status });
  return created;
}
export async function enqueueManualMonitorCheck(email: string, agentId: string, monitorId: string, expectedVersion: string, database: MonitorDatabase = db) {
  const now = new Date();
  return database.transaction(async transaction => {
    const row = await lockMonitor(email, agentId, monitorId, transaction, expectedVersion);
    if (!row.isActive) throw new MonitorError("Activate the reviewed monitor before checking now.", 409, "MONITOR_INACTIVE");
    const [busy] = await transaction.select({ checkId: websiteMonitorChecks.checkId }).from(websiteMonitorChecks)
      .where(and(eq(websiteMonitorChecks.monitorId, monitorId), sql`${websiteMonitorChecks.status} in ('queued','running')`)).limit(1);
    if (busy) throw new MonitorError("This monitor already has a queued or running check.", 409, "MONITOR_BUSY");
    const created = await insertCheck(row, now, "manual", now, transaction);
    if (!created) throw new MonitorError("This check already exists.", 409, "MONITOR_BUSY");
    return created;
  });
}
/** Advance from now; never emit a burst of historical checks. */
export async function enqueueDueMonitorChecks(now = new Date(), database: MonitorDatabase = db): Promise<{ checkId: string; monitorId: string }[]> {
  validNow(now);
  // Reconciliation uses the same monitor-before-check lock order as workers.
  // Commit each reconciliation before taking locks for the discovery batch.
  const expired = await database.select({ checkId: websiteMonitorChecks.checkId }).from(websiteMonitorChecks)
    .where(and(eq(websiteMonitorChecks.status, "running"), lte(websiteMonitorChecks.leaseExpiresAt, now))).limit(BATCH);
  for (const candidate of expired) await database.transaction(async transaction => {
    const { monitor, check } = await lockCheck(candidate.checkId, transaction);
    if (!check || check.status !== "running" || !check.leaseExpiresAt || check.leaseExpiresAt > now) return;
    const [completed] = await transaction.update(websiteMonitorChecks).set({ status: "could-not-check", finishedAt: now, leaseExpiresAt: null,
      message: "The check was interrupted before its result was confirmed.", code: "MONITOR_CHECK_INTERRUPTED" }).where(eq(websiteMonitorChecks.checkId, check.checkId)).returning();
    if (monitor && monitor.isActive && monitor.version === check.version) await transaction.update(websiteMonitors).set({ lastCheck: checkSummary(completed), updatedAt: now })
      .where(scope(monitor.userEmail, monitor.agentId, monitor.monitorId));
  });
  return database.transaction(async transaction => {
    const due = await transaction.select().from(websiteMonitors).where(and(eq(websiteMonitors.isActive, true), lte(websiteMonitors.nextCheckAt, now),
      sql`not exists (select 1 from ${websiteMonitorChecks} where ${websiteMonitorChecks.monitorId} = ${websiteMonitors.monitorId} and ${websiteMonitorChecks.status} in ('queued','running'))`))
      .orderBy(asc(websiteMonitors.nextCheckAt), asc(websiteMonitors.monitorId)).limit(BATCH).for("update", { skipLocked: true });
    const result: { checkId: string; monitorId: string }[] = [];
    for (const row of due) {
      if (!row.nextCheckAt) continue;
      // One interval of lateness is a missed occurrence, not a catch-up job.
      if (now.getTime() - row.nextCheckAt.getTime() < row.config.intervalMinutes * 60_000) {
        const created = await insertCheck(row, row.nextCheckAt, "scheduled", now, transaction);
        if (created) result.push({ checkId: created.checkId, monitorId: created.monitorId });
      }
      await transaction.update(websiteMonitors).set({ nextCheckAt: nextMonitorCheck(row.config, now), updatedAt: now }).where(scope(row.userEmail, row.agentId, row.monitorId));
    }
    return result;
  });
}
export async function listQueuedMonitorChecks(database: MonitorDatabase = db): Promise<{ checkId: string; monitorId: string }[]> {
  return database.select({ checkId: websiteMonitorChecks.checkId, monitorId: websiteMonitorChecks.monitorId }).from(websiteMonitorChecks)
    .innerJoin(websiteMonitors, and(eq(websiteMonitors.monitorId, websiteMonitorChecks.monitorId), eq(websiteMonitors.userEmail, websiteMonitorChecks.userEmail), eq(websiteMonitors.agentId, websiteMonitorChecks.agentId),
      eq(websiteMonitors.version, websiteMonitorChecks.version), eq(websiteMonitors.isActive, true)))
    .where(eq(websiteMonitorChecks.status, "queued")).orderBy(asc(websiteMonitorChecks.createdAt)).limit(BATCH);
}
async function lockCheck(checkId: string, transaction: Transaction) {
  const [identity] = await transaction.select().from(websiteMonitorChecks).where(eq(websiteMonitorChecks.checkId, checkId)).limit(1);
  if (!identity) return { monitor: null, check: null };
  const [monitor] = await transaction.select().from(websiteMonitors).where(scope(identity.userEmail, identity.agentId, identity.monitorId)).limit(1).for("update");
  const [check] = await transaction.select().from(websiteMonitorChecks).where(eq(websiteMonitorChecks.checkId, checkId)).limit(1).for("update");
  return { monitor: monitor ?? null, check: check ?? null };
}
function checkAuthorized(claim: ClaimedMonitorCheck, monitor: WebsiteMonitorRecord | null, check: WebsiteMonitorCheckRecord | null, now: Date) {
  return Boolean(monitor && check && monitor.isActive && monitor.version === claim.version && check.version === claim.version &&
    monitor.monitorId === claim.monitorId && monitor.agentId === claim.agentId && monitor.userEmail === claim.userEmail &&
    check.monitorId === claim.monitorId && check.agentId === claim.agentId && check.userEmail === claim.userEmail &&
    check.status === "running" && check.executionId === claim.executionId && check.leaseExpiresAt && check.leaseExpiresAt > now);
}
export async function claimMonitorCheck(checkId: string, now = new Date(), database: MonitorDatabase = db): Promise<ClaimedMonitorCheck | null> {
  validNow(now);
  return database.transaction(async transaction => {
    const { monitor, check } = await lockCheck(checkId, transaction);
    if (!check || check.status !== "queued" || check.scheduledFor > now) return null;
    if (!monitor || !monitor.isActive || monitor.version !== check.version) {
      await transaction.update(websiteMonitorChecks).set({ status: "cancelled", finishedAt: now, code: "MONITOR_CANCELLED" }).where(eq(websiteMonitorChecks.checkId, checkId));
      return null;
    }
    if (now.getTime() - check.scheduledFor.getTime() >= monitor.config.intervalMinutes * 60_000) {
      await transaction.update(websiteMonitorChecks).set({ status: "could-not-check", finishedAt: now, code: "MONITOR_WINDOW_MISSED", message: "This check was missed; the next scheduled check remains eligible." }).where(eq(websiteMonitorChecks.checkId, checkId));
      return null;
    }
    const executionId = randomUUID();
    await transaction.update(websiteMonitorChecks).set({ status: "running", executionId, startedAt: now, leaseExpiresAt: new Date(now.getTime() + Math.max(MONITOR_EXECUTION_LEASE_MS, (monitor.config.limits.timeoutSeconds + 90) * 1000)) })
      .where(eq(websiteMonitorChecks.checkId, checkId));
    return { checkId, monitorId: monitor.monitorId, agentId: monitor.agentId, userEmail: monitor.userEmail, version: monitor.version,
      executionId, scheduledFor: check.scheduledFor, config: monitor.config, baseline: monitor.baseline };
  });
}
export async function authorizeMonitorCheck(claim: ClaimedMonitorCheck, database: MonitorDatabase = db): Promise<boolean> {
  const now = new Date();
  return database.transaction(async transaction => {
    const { monitor, check } = await lockCheck(claim.checkId, transaction);
    if (!checkAuthorized(claim, monitor, check, now)) return false;
    await transaction.update(websiteMonitorChecks).set({ leaseExpiresAt: new Date(now.getTime() + Math.max(MONITOR_EXECUTION_LEASE_MS, (monitor!.config.limits.timeoutSeconds + 90) * 1000)) })
      .where(and(eq(websiteMonitorChecks.checkId, claim.checkId), eq(websiteMonitorChecks.executionId, claim.executionId)));
    return true;
  });
}
/** A durable execution retry reconciles its receipt without collecting again. */
export async function recoverInterruptedMonitorCheck(checkId: string, message: string, now = new Date(), database: MonitorDatabase = db): Promise<boolean> {
  validNow(now);
  return database.transaction(async transaction => {
    const { monitor, check } = await lockCheck(checkId, transaction);
    if (!check || check.status !== "running" || check.leaseExpiresAt && Number.isFinite(check.leaseExpiresAt.getTime()) && check.leaseExpiresAt > now) return false;
    const [completed] = await transaction.update(websiteMonitorChecks).set({ status: "could-not-check", finishedAt: now, leaseExpiresAt: null,
      message: message.trim().slice(0, 16_000), code: "MONITOR_CHECK_INTERRUPTED", matched: false }).where(eq(websiteMonitorChecks.checkId, checkId)).returning();
    if (monitor && monitor.isActive && monitor.version === check.version) await transaction.update(websiteMonitors).set({ lastCheck: checkSummary(completed), updatedAt: now })
      .where(scope(monitor.userEmail, monitor.agentId, monitor.monitorId));
    return true;
  });
}
export const recoverMonitorCheckFailure = recoverInterruptedMonitorCheck;
/** Baseline, event, chat and notification intent commit under one definition fence. */
export async function finishMonitorCheck(claim: ClaimedMonitorCheck, input: MonitorOutcome, now = new Date(), database: MonitorDatabase = db): Promise<boolean> {
  validNow(now);
  return database.transaction(async transaction => {
    const { monitor, check } = await lockCheck(claim.checkId, transaction);
    if (!checkAuthorized(claim, monitor, check, now) || !monitor || !check) return false;
    const statusValid = input.status === "unchanged" || input.status === "changed";
    const snapshot = statusValid ? normalizeMonitorSnapshot(monitor.config, input.snapshot) : null;
    const outcome: MonitorOutcome = statusValid && !snapshot ? { status: "could-not-check", message: "The observation was incomplete; the last valid baseline was preserved.", code: "MONITOR_INVALID_SNAPSHOT" } : input;
    const matched = Boolean(snapshot && monitor.baseline && outcome.matched);
    const status = snapshot && !monitor.baseline ? "unchanged" : outcome.status;
    const message = outcome.message.trim().slice(0, 16_000);
    const code = outcome.code && /^[A-Z][A-Z0-9_]{0,63}$/.test(outcome.code) ? outcome.code : null;
    const [completed] = await transaction.update(websiteMonitorChecks).set({ status, snapshot, message, code, matched, finishedAt: now, leaseExpiresAt: null })
      .where(and(eq(websiteMonitorChecks.checkId, claim.checkId), eq(websiteMonitorChecks.executionId, claim.executionId))).returning();
    const reconnect = outcome.status === "reconnection-required" && !monitor.reconnectIncidentId;
    const eventId = matched || reconnect ? randomUUID() : null;
    await transaction.update(websiteMonitors).set({ ...(snapshot ? { baseline: snapshot, reconnectIncidentId: null } : reconnect ? { reconnectIncidentId: eventId } : {}),
      lastCheck: checkSummary(completed), updatedAt: now }).where(scope(monitor.userEmail, monitor.agentId, monitor.monitorId));
    if (eventId) {
      const [event] = await transaction.insert(websiteMonitorEvents).values({ eventId, checkId: check.checkId, monitorId: monitor.monitorId, agentId: monitor.agentId,
        userEmail: monitor.userEmail, version: monitor.version, kind: reconnect ? "reconnect" : "matched", message, createdAt: now })
        .onConflictDoNothing({ target: websiteMonitorEvents.checkId }).returning({ eventId: websiteMonitorEvents.eventId });
      if (event) {
        // Existing source IDs are display-only and keep monitor notices out of task context.
        await appendRoutineChatResult(monitor.userEmail, monitor.agentId, event.eventId, message || (reconnect ? "Reconnect the monitored website to continue checking." : "The monitored condition matched."), monitor.config.name, now, transaction);
        if (matched && monitor.config.notification.tools.length) await transaction.insert(websiteMonitorDeliveries).values({ eventId: event.eventId, monitorId: monitor.monitorId,
          agentId: monitor.agentId, userEmail: monitor.userEmail, version: monitor.version, tools: monitor.config.notification.tools, message, status: "pending", createdAt: now })
          .onConflictDoNothing({ target: websiteMonitorDeliveries.eventId });
      }
    }
    return true;
  });
}

export type ClaimedMonitorDelivery = { eventId: string; monitorId: string; agentId: string; userEmail: string; version: string; executionId: string; message: string; tools: string[]; createdAt: Date };
export type MonitorDeliveryOutcome = { status: "delivered" | "failed" | "uncertain"; message?: string };
export const expiredMonitorDelivery = (now: Date) => or(isNull(websiteMonitorDeliveries.dispatchedAt),
  lte(websiteMonitorDeliveries.dispatchedAt, new Date(now.getTime() - MONITOR_DELIVERY_LEASE_MS)));
export async function listPendingMonitorDeliveries(database: MonitorDatabase = db): Promise<{ eventId: string; monitorId: string }[]> {
  const now = new Date();
  // Reconcile before discovery commits; expired external requests stay uncertain
  // and can never re-enter the pending outbox or interrupt a live dispatcher.
  await database.update(websiteMonitorDeliveries).set({ status: "uncertain", finishedAt: now,
    result: "The worker stopped before confirming notification delivery. No external action was repeated." })
    .where(and(eq(websiteMonitorDeliveries.status, "dispatched"), expiredMonitorDelivery(now)));
  return database.select({ eventId: websiteMonitorDeliveries.eventId, monitorId: websiteMonitorDeliveries.monitorId }).from(websiteMonitorDeliveries)
    .where(eq(websiteMonitorDeliveries.status, "pending")).orderBy(asc(websiteMonitorDeliveries.createdAt)).limit(BATCH);
}
async function lockDelivery(eventId: string, transaction: Transaction) {
  const [identity] = await transaction.select().from(websiteMonitorDeliveries).where(eq(websiteMonitorDeliveries.eventId, eventId)).limit(1);
  if (!identity) return { monitor: null, delivery: null };
  const [monitor] = await transaction.select().from(websiteMonitors).where(scope(identity.userEmail, identity.agentId, identity.monitorId)).limit(1).for("update");
  const [delivery] = await transaction.select().from(websiteMonitorDeliveries).where(eq(websiteMonitorDeliveries.eventId, eventId)).limit(1).for("update");
  return { monitor: monitor ?? null, delivery: delivery ?? null };
}
export async function claimMonitorDelivery(eventId: string, database: MonitorDatabase = db): Promise<ClaimedMonitorDelivery | null> {
  return database.transaction(async transaction => {
    const { monitor, delivery } = await lockDelivery(eventId, transaction);
    if (!delivery || delivery.status !== "pending") return null;
    const [agent] = await transaction.select({ tools: agentConfig.tools }).from(agentConfig)
      .where(and(eq(agentConfig.agentId, delivery.agentId), eq(agentConfig.userEmail, delivery.userEmail))).limit(1);
    if (!monitor || !monitor.isActive || monitor.version !== delivery.version || !agent || !delivery.tools?.length || !delivery.tools.every(tool => agent.tools.includes(tool))) {
      await transaction.update(websiteMonitorDeliveries).set({ status: "cancelled", finishedAt: new Date(), result: "The reviewed monitor or its tool access changed before delivery." }).where(eq(websiteMonitorDeliveries.eventId, eventId));
      return null;
    }
    const executionId = randomUUID();
    await transaction.update(websiteMonitorDeliveries).set({ status: "dispatched", executionId, dispatchedAt: new Date() }).where(eq(websiteMonitorDeliveries.eventId, eventId));
    return { eventId, monitorId: delivery.monitorId, agentId: delivery.agentId, userEmail: delivery.userEmail, version: delivery.version,
      executionId, message: delivery.message ?? "", tools: delivery.tools, createdAt: delivery.createdAt };
  });
}
export async function authorizeMonitorDelivery(claim: ClaimedMonitorDelivery, database: MonitorDatabase = db): Promise<boolean> {
  return database.transaction(async transaction => {
    const { monitor, delivery } = await lockDelivery(claim.eventId, transaction);
    if (!monitor || !delivery || !monitor.isActive || monitor.version !== claim.version || delivery.version !== claim.version ||
      delivery.monitorId !== claim.monitorId || delivery.agentId !== claim.agentId || delivery.userEmail !== claim.userEmail ||
      delivery.status !== "dispatched" || delivery.executionId !== claim.executionId) return false;
    const [agent] = await transaction.select({ tools: agentConfig.tools }).from(agentConfig)
      .where(and(eq(agentConfig.agentId, delivery.agentId), eq(agentConfig.userEmail, delivery.userEmail))).limit(1);
    return Boolean(agent && delivery.tools?.every(tool => agent.tools.includes(tool)));
  });
}
export async function finishMonitorDelivery(eventId: string, executionId: string, outcome: MonitorDeliveryOutcome, database: MonitorDatabase = db): Promise<boolean> {
  if (!["delivered", "failed", "uncertain"].includes(outcome.status)) throw new Error("Choose a terminal delivery outcome.");
  const [row] = await database.update(websiteMonitorDeliveries).set({ status: outcome.status, finishedAt: new Date(), result: outcome.message?.slice(0, 16_000) ?? null })
    .where(and(eq(websiteMonitorDeliveries.eventId, eventId), eq(websiteMonitorDeliveries.status, "dispatched"), eq(websiteMonitorDeliveries.executionId, executionId)))
    .returning({ eventId: websiteMonitorDeliveries.eventId });
  return Boolean(row);
}
export async function recoverInterruptedMonitorDelivery(eventId: string, message: string, now = new Date(), database: MonitorDatabase = db): Promise<boolean> {
  validNow(now);
  const [row] = await database.update(websiteMonitorDeliveries).set({ status: "uncertain", finishedAt: now, result: message.trim().slice(0, 16_000) })
    .where(and(eq(websiteMonitorDeliveries.eventId, eventId), eq(websiteMonitorDeliveries.status, "dispatched"), expiredMonitorDelivery(now))).returning({ eventId: websiteMonitorDeliveries.eventId });
  return Boolean(row);
}
/** Scrub expired metadata, retaining occurrence/event tombstones and unresolved dispatches. */
export async function pruneMonitorHistory(now = new Date(), database: MonitorDatabase = db): Promise<number> {
  const cutoff = new Date(validNow(now).getTime() - MONITOR_HISTORY_RETENTION_MS);
  // Release definition locks before pruning child receipts. Workers always
  // acquire definitions first; taking them after child locks can deadlock.
  await database.update(websiteMonitors).set({ previewSnapshot: null, previewVersion: null, previewedAt: null }).where(lte(websiteMonitors.previewedAt, cutoff));
  await database.update(websiteMonitors).set({ lastCheck: null }).where(sql`coalesce(${websiteMonitors.lastCheck}->>'finishedAt', ${websiteMonitors.lastCheck}->>'scheduledFor') <= ${cutoff.toISOString()}`);
  return database.transaction(async transaction => {
    const checks = await transaction.update(websiteMonitorChecks).set({ snapshot: null, message: null, code: null }).where(and(lte(websiteMonitorChecks.createdAt, cutoff),
      sql`${websiteMonitorChecks.status} not in ('queued','running')`, sql`(${websiteMonitorChecks.snapshot} is not null or ${websiteMonitorChecks.message} is not null or ${websiteMonitorChecks.code} is not null)`))
      .returning({ checkId: websiteMonitorChecks.checkId });
    await transaction.update(websiteMonitorEvents).set({ message: null }).where(and(lte(websiteMonitorEvents.createdAt, cutoff),
      sql`not exists (select 1 from ${websiteMonitorDeliveries} where ${websiteMonitorDeliveries.eventId} = ${websiteMonitorEvents.eventId} and ${websiteMonitorDeliveries.status} in ('pending','dispatched','uncertain'))`));
    await transaction.update(websiteMonitorDeliveries).set({ message: null, tools: null, result: null }).where(and(lte(websiteMonitorDeliveries.createdAt, cutoff),
      sql`${websiteMonitorDeliveries.status} in ('delivered','failed','cancelled')`));
    return checks.length;
  });
}
