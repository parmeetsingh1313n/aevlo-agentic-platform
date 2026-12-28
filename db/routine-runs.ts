import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lt, lte, or, sql, type SQLWrapper } from "drizzle-orm";
import { db, routines, routineRuns, agentConfig, agentBrowsers, type RoutineRunRecord } from "@/db";
import { RoutineError, sameRoutineFields, sameRoutineSchedule, type RoutineFields, type RoutineRecordSummary } from "@/lib/agent-routines-validation";
import { nextRoutineRun } from "@/lib/routine-schedule";
import { formatRoutineHistoryCursor, ROUTINE_HISTORY_RETENTION_MS, routineRunChatText, type RoutineHistoryCursor } from "@/lib/routine-run-validation";
import { appendRoutineChatResult } from "@/db/agent-chat-history";
import { parseBrowserLoginChallenge, type BrowserLoginChallenge } from "@/lib/browser-login-types";
import { parseRoutineBrowserCheckpoint } from "@/lib/routine-browser-checkpoint";
import { sanitizeRoutineRunDetails, type RoutineRunDetails } from "@/lib/routine-run-details";

export type RoutineRunStatus = RoutineRunRecord["status"];
export type RoutineRunOutcome = { status: "succeeded" | "blocked" | "failed" | "uncertain"; response?: string; error?: string; code?: string; browserLogin?: BrowserLoginChallenge; details?: RoutineRunDetails };
export type ClaimedRoutineRun = { runId: string; routineId: string; agentId: string; userEmail: string; scheduledFor: Date; routine: RoutineRecordSummary; trigger: "scheduled" | "manual"; executionId: string };
type RunDatabase = Pick<typeof db, "select" | "update" | "insert" | "transaction">;
type RunTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type ReadDatabase = Pick<typeof db, "select">;
export const MAX_SCHEDULED_ROUTINE_BATCH = 50;
// Keep the full 1,065s browser/cleanup/reporting workflow inside the worker's
// 1,200s request and termination grace before reconciling an interrupted run.
export const STALE_ROUTINE_RUN_MS = 20 * 60_000;
export const MAX_ROUTINE_LATENESS_MS = 15 * 60_000;
const version = sql<string>`${routines}.${sql.identifier("xmin")}::text`;
const routineSelection = { routineId: routines.routineId, agentId: routines.agentId, userEmail: routines.userEmail, name: routines.name,
  goal: routines.goal, instructions: routines.instructions, schedule: routines.schedule, tools: routines.tools, isActive: routines.isActive,
  nextRunAt: routines.nextRunAt, createdAt: routines.createdAt, version: version.as("version"), browser: routines.browser, mode: routines.mode };
const limitBatch = (limit: number) => Math.min(MAX_SCHEDULED_ROUTINE_BATCH, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : MAX_SCHEDULED_ROUTINE_BATCH));
const validNow = (now: Date) => { if (!Number.isFinite(now.getTime())) throw new Error("A valid scheduler time is required."); return now; };
const fields = (routine: RoutineFields): RoutineFields => ({ name: routine.name, goal: routine.goal, instructions: routine.instructions, schedule: routine.schedule, tools: routine.tools, ...(routine.browser ? { browser: routine.browser } : {}) });
const runScope = (run: Pick<RoutineRunRecord, "routineId" | "agentId" | "userEmail">) => and(eq(routines.routineId, run.routineId), eq(routines.agentId, run.agentId), eq(routines.userEmail, run.userEmail));
async function recordTerminalRunChat(run: Pick<RoutineRunRecord, "runId" | "agentId" | "userEmail" | "definition">,
  status: RoutineRunStatus, response: string | null | undefined, error: string | null | undefined, now: Date, transaction: RunTransaction, browserLogin?: BrowserLoginChallenge) {
  const name = run.definition?.name || "Routine";
  await appendRoutineChatResult(run.userEmail, run.agentId, run.runId, routineRunChatText(name, status, response, error), name, now, transaction, { browserLogin });
}

/** Match the API's default interval without changing previously saved JSON. */
function sameSavedSchedule(left: SQLWrapper, right: SQLWrapper) {
  return sql`(${left} - 'repeatEvery') = (${right} - 'repeatEvery')
    and coalesce(${left} -> 'repeatEvery', '1'::jsonb) = coalesce(${right} -> 'repeatEvery', '1'::jsonb)`;
}

/** Keep the final occurrence dispatchable until its terminal receipt is saved. */
async function settleAutomaticSchedule(run: Pick<RoutineRunRecord, "routineId" | "agentId" | "userEmail" | "trigger" | "schedule">, transaction: RunTransaction) {
  if (run.trigger !== "scheduled") return;
  await transaction.update(routines).set({ isActive: false, nextRunAt: null })
    .where(and(runScope(run), eq(routines.isActive, true), isNull(routines.nextRunAt),
      sameSavedSchedule(routines.schedule, sql`${JSON.stringify(run.schedule)}::jsonb`)));
}

/** Always lock a definition before its receipt, matching routine edits and scans. */
export async function lockRoutineAndRun(runId: string, transaction: RunTransaction) {
  const [identity] = await transaction.select().from(routineRuns).where(eq(routineRuns.runId, runId)).limit(1);
  if (!identity) return { run: null, routine: null };
  const [routine] = await transaction.select({ ...routineSelection, agentTools: agentConfig.tools }).from(routines).innerJoin(agentConfig,
    and(eq(agentConfig.agentId, routines.agentId), eq(agentConfig.userEmail, routines.userEmail)))
    .where(runScope(identity)).limit(1).for("update", { of: routines });
  const [run] = await transaction.select().from(routineRuns).where(eq(routineRuns.runId, runId)).limit(1).for("update");
  return { run: run ?? null, routine: routine ?? null };
}

export function routineRunLeaseActive(run: RoutineRunRecord, executionId: string | undefined, now: Date): boolean {
  return Boolean(executionId && run.status === "running" && run.executionId === executionId && run.executionLeaseExpiresAt && run.executionLeaseExpiresAt > now);
}

export function routineRunDefinitionAuthorized(run: RoutineRunRecord, routine: Awaited<ReturnType<typeof lockRoutineAndRun>>["routine"]): boolean {
  return Boolean(routine && routine.mode !== "monitor" && run.definition && !run.cancelRequested && sameRoutineFields(routine, run.definition) &&
    (run.trigger !== "scheduled" || routine.isActive) && run.definition.tools.every(slug => routine.agentTools.includes(slug)));
}

function expiredRoutineRun(run: RoutineRunRecord, now: Date): boolean {
  return run.status === "running" && Boolean(run.executionLeaseExpiresAt ? run.executionLeaseExpiresAt <= now :
    run.startedAt && run.startedAt.getTime() <= now.getTime() - STALE_ROUTINE_RUN_MS);
}

async function liveRoutineBrowserTask(run: RoutineRunRecord, now: Date, transaction: RunTransaction): Promise<boolean> {
  const provider = run.definition?.browser?.provider;
  if (!provider) return false;
  const [browser] = await transaction.select({ taskLeaseId: agentBrowsers.taskLeaseId, taskLeaseExpiresAt: agentBrowsers.taskLeaseExpiresAt })
    .from(agentBrowsers).where(and(eq(agentBrowsers.userEmail, run.userEmail), eq(agentBrowsers.agentId, run.agentId), eq(agentBrowsers.provider, provider))).limit(1).for("update");
  return Boolean(browser?.taskLeaseId && browser.taskLeaseExpiresAt && browser.taskLeaseExpiresAt > now);
}

function interruptedOutcome(run: RoutineRunRecord, message: string): RoutineRunOutcome {
  const checkpoint = parseRoutineBrowserCheckpoint(run.browserCheckpoint);
  if (checkpoint?.receipt) {
    const receipt = checkpoint.receipt;
    const response = [receipt.response, ...(receipt.evidence ?? []).map(source => `${source.detail}\n${source.url}`)].join("\n\n").slice(0, 16_000);
    const uncertain = checkpoint.deliveryStartedAt || checkpoint.cleanupState === "pending" || checkpoint.cleanupState === "uncertain" ||
      receipt.resultType === "completed" && checkpoint.cleanupState !== "confirmed" || receipt.resultType === "uncertain";
    const status = uncertain ? "uncertain" : receipt.resultType === "completed" ?
      run.cancelRequested || run.definition?.tools.length ? "blocked" : "succeeded" : receipt.resultType;
    const error = uncertain ? "The saved browser result was recovered, but cleanup or connected delivery remains unconfirmed. No action was repeated." :
      status === "blocked" && receipt.resultType === "completed" ? "The browser result was recovered. Remaining delivery was stopped; no action was repeated." : status === "succeeded" ? undefined : receipt.response;
    return { status, response, error, code: uncertain ? "ROUTINE_RECOVERY_UNCERTAIN" : "ROUTINE_BROWSER_RECEIPT_RESTORED",
      details: { version: 1, steps: [{ name: "Recovered browser result", phase: "browser", status: receipt.resultType === "completed" ? "succeeded" : receipt.resultType },
        { name: "Browser cleanup", phase: "cleanup", status: checkpoint.cleanupState === "confirmed" ? "succeeded" : checkpoint.cleanupState === "retained" ? "blocked" : "uncertain" }],
        evidence: receipt.evidence ?? [], recovery: { status: "receipt-restored", reason: error ?? "Recovered the persisted browser receipt without repeating its actions." } } };
  }
  return { status: run.actionStartedAt ? "uncertain" : "failed", error: message, code: "ROUTINE_RUN_INTERRUPTED",
    details: { version: 1, steps: [{ name: "Interrupted execution", phase: "recovery", status: run.actionStartedAt ? "uncertain" : "failed" }], evidence: [],
      recovery: { status: "interrupted", reason: "The execution lease expired without a terminal browser receipt. No action was repeated." } } };
}

export function expiredRoutineRunFilter(now: Date) {
  const cutoff = new Date(now.getTime() - STALE_ROUTINE_RUN_MS);
  return and(eq(routineRuns.status, "running"), or(lte(routineRuns.executionLeaseExpiresAt, now),
    and(isNull(routineRuns.executionLeaseExpiresAt), lte(routineRuns.startedAt, cutoff))));
}

async function reconcileRoutineRuns(now: Date, database: RunDatabase) {
  // JSONB ignores key order. Persisted schedule weekdays are normalized by the
  // routine API; omitted and explicit every-one intervals share one identity.
  // Release receipt locks before any later definition lock to avoid opposing
  // lock order with a worker or an owner editing the same routine.
  await database.transaction(async (transaction) => {
    const cancelled = await transaction.update(routineRuns).set({ status: "cancelled", finishedAt: now, code: "ROUTINE_NO_LONGER_SCHEDULED", error: "The saved routine was removed, deactivated, or rescheduled before execution." })
    .where(and(eq(routineRuns.status, "queued"), sql`not exists (select 1 from ${routines} where ${routines.routineId} = ${routineRuns.routineId}
      and ${routines.agentId} = ${routineRuns.agentId} and ${routines.userEmail} = ${routineRuns.userEmail}
      and ${routines.mode} = 'routine' and (${routineRuns.trigger} = 'manual' or ${routines.isActive} = true) and ${sameSavedSchedule(routines.schedule, routineRuns.schedule)})`)).returning();
    for (const run of cancelled) await recordTerminalRunChat(run, "cancelled", null, run.error, now, transaction);
  });
  const interrupted = await database.select({ runId: routineRuns.runId }).from(routineRuns)
    .where(expiredRoutineRunFilter(now))
    .orderBy(asc(routineRuns.startedAt), asc(routineRuns.runId)).limit(MAX_SCHEDULED_ROUTINE_BATCH);
  for (const candidate of interrupted) await database.transaction(async (transaction) => {
    const { run } = await lockRoutineAndRun(candidate.runId, transaction);
    if (!run || !expiredRoutineRun(run, now) || await liveRoutineBrowserTask(run, now, transaction)) return;
    const outcome = interruptedOutcome(run, run.actionStartedAt ? "This run stopped before its outcome was confirmed. Check connected services before repeating its work." : "This run stopped before any external action was dispatched.");
    await transaction.update(routineRuns).set({ status: outcome.status, response: outcome.response ?? null, finishedAt: now, code: outcome.code, error: outcome.error ?? null,
      details: sanitizeRoutineRunDetails(outcome.details) }).where(eq(routineRuns.runId, run.runId));
    await settleAutomaticSchedule(run, transaction);
    await recordTerminalRunChat(run, outcome.status, outcome.response, outcome.error, now, transaction);
  });
}

/** Reserve one due occurrence per routine and advance from now without a catch-up burst. */
export async function enqueueDueRoutineRuns(now = new Date(), limit = MAX_SCHEDULED_ROUTINE_BATCH, database: RunDatabase = db): Promise<{ runId: string; routineId: string }[]> {
  validNow(now);
  await reconcileRoutineRuns(now, database);
  return database.transaction(async (transaction) => {
    const due = await transaction.select(routineSelection).from(routines).innerJoin(agentConfig,
      and(eq(agentConfig.agentId, routines.agentId), eq(agentConfig.userEmail, routines.userEmail)))
      .where(and(eq(routines.mode, "routine"), eq(routines.isActive, true), lte(routines.nextRunAt, now), sql`not exists (select 1 from ${routineRuns}
        where ${routineRuns.routineId} = ${routines.routineId} and ${routineRuns.status} in ('queued', 'running'))`))
      .orderBy(asc(routines.nextRunAt), asc(routines.routineId)).limit(limitBatch(limit)).for("update", { of: routines, skipLocked: true });
    const queued: { runId: string; routineId: string }[] = [];
    for (const routine of due) {
      if (!routine.nextRunAt) continue;
      const nextRunAt = nextRoutineRun(routine.schedule, now);
      const missed = now.getTime() - routine.nextRunAt.getTime() > MAX_ROUTINE_LATENESS_MS;
      const [run] = await transaction.insert(routineRuns).values({ runId: randomUUID(), routineId: routine.routineId, agentId: routine.agentId,
        userEmail: routine.userEmail, scheduledFor: routine.nextRunAt, schedule: routine.schedule, definition: fields(routine), status: missed ? "blocked" : "queued", createdAt: now,
        ...(missed ? { finishedAt: now, code: "ROUTINE_WINDOW_MISSED", error: "This occurrence was missed while the scheduler was unavailable. Future scheduled occurrences remain eligible." } : {}) })
        .onConflictDoNothing({ target: [routineRuns.routineId, routineRuns.scheduledFor], where: sql`${routineRuns.trigger} = 'scheduled'` }).returning({ runId: routineRuns.runId, routineId: routineRuns.routineId });
      // An occurrence already reserved or completed is never redispatched.
      // Advancing its due cursor also prevents a historical receipt blocking
      // a later valid occurrence after a manually restored schedule.
      await transaction.update(routines).set({ nextRunAt, ...(!nextRunAt && (missed || !run) ? { isActive: false } : {}) }).where(runScope(routine));
      if (run && !missed) queued.push(run);
      if (run && missed) await recordTerminalRunChat({ ...run, agentId: routine.agentId, userEmail: routine.userEmail, definition: fields(routine) }, "blocked", null,
        "This occurrence was missed while the scheduler was unavailable. Future scheduled occurrences remain eligible.", now, transaction);
    }
    return queued;
  });
}

/** Queued rows remain publishable until a worker starts; event IDs use runId. */
export async function listQueuedRoutineRuns(limit = MAX_SCHEDULED_ROUTINE_BATCH, database: ReadDatabase = db): Promise<{ runId: string; routineId: string }[]> {
  return database.select({ runId: routineRuns.runId, routineId: routineRuns.routineId }).from(routineRuns).where(and(eq(routineRuns.status, "queued"),
    sql`exists (select 1 from ${routines} where ${routines.routineId} = ${routineRuns.routineId} and ${routines.agentId} = ${routineRuns.agentId}
      and ${routines.userEmail} = ${routineRuns.userEmail} and ${routines.mode} = 'routine')`))
    .orderBy(asc(routineRuns.createdAt), asc(routineRuns.runId)).limit(limitBatch(limit));
}

/** Run now is an owned, version-checked manual receipt; automatic timing stays unchanged. */
export async function enqueueManualRoutineRun(input: { runId: string; routineId: string; agentId: string; expectedVersion: string }, email: string,
  now = new Date(), database: RunDatabase = db): Promise<{ runId: string; status: RoutineRunStatus }> {
  validNow(now);
  const owner = email.trim().toLowerCase();
  return database.transaction(async (transaction) => {
    const replay = async () => {
      const [existing] = await transaction.select({ runId: routineRuns.runId, status: routineRuns.status, routineId: routineRuns.routineId,
        agentId: routineRuns.agentId, userEmail: routineRuns.userEmail, trigger: routineRuns.trigger }).from(routineRuns).where(eq(routineRuns.runId, input.runId)).limit(1);
      if (!existing) return null;
      if (existing.userEmail !== owner || existing.agentId !== input.agentId || existing.routineId !== input.routineId || existing.trigger !== "manual") {
        throw new RoutineError("This run request is unavailable.", 409, "ROUTINE_RUN_CONFLICT");
      }
      return { runId: existing.runId, status: existing.status };
    };
    const existing = await replay();
    if (existing) return existing;
    const [routine] = await transaction.select(routineSelection).from(routines).innerJoin(agentConfig,
      and(eq(agentConfig.agentId, routines.agentId), eq(agentConfig.userEmail, routines.userEmail)))
      .where(and(eq(routines.routineId, input.routineId), eq(routines.agentId, input.agentId), eq(routines.userEmail, owner))).limit(1).for("update", { of: routines });
    if (!routine || routine.mode === "monitor") throw new RoutineError("This routine is unavailable.", 404, "ROUTINE_NOT_FOUND");
    // A same-ID request can commit while this transaction waits on the
    // definition lock. Replay it before version and busy checks.
    const afterLock = await replay();
    if (afterLock) return afterLock;
    if (routine.version !== input.expectedVersion) throw new RoutineError("This routine changed since it was loaded. Reload it before running.", 409, "ROUTINE_CONFLICT");
    const [busy] = await transaction.select({ runId: routineRuns.runId }).from(routineRuns)
      .where(and(eq(routineRuns.routineId, input.routineId), sql`${routineRuns.status} in ('queued', 'running')`)).limit(1);
    if (busy) throw new RoutineError("This routine already has a queued or running occurrence.", 409, "ROUTINE_RUN_BUSY");
    const [created] = await transaction.insert(routineRuns).values({ runId: input.runId, routineId: input.routineId, agentId: input.agentId,
      userEmail: owner, trigger: "manual", scheduledFor: now, schedule: routine.schedule, definition: fields(routine), status: "queued", createdAt: now })
      .onConflictDoNothing({ target: routineRuns.runId }).returning({ runId: routineRuns.runId, status: routineRuns.status });
    if (created) return created;
    // A concurrent request with the same id may have committed while this
    // transaction waited on the routine. Its immutable identity must match.
    const concurrent = await replay();
    if (concurrent) return concurrent;
    throw new RoutineError("This run request conflicts with another occurrence.", 409, "ROUTINE_RUN_CONFLICT");
  });
}

/** The exclusive running transition commits before any provider/model action. */
export async function claimRoutineRun(runId: string, now = new Date(), database: RunDatabase = db): Promise<ClaimedRoutineRun | null> {
  validNow(now);
  return database.transaction(async (transaction) => {
    const { run, routine } = await lockRoutineAndRun(runId, transaction);
    if (!run || run.status !== "queued" || run.scheduledFor.getTime() > now.getTime()) return null;
    if (!routine || routine.mode === "monitor" || run.cancelRequested || run.trigger === "scheduled" && !routine.isActive || !sameRoutineSchedule(routine.schedule, run.schedule)) {
      await transaction.update(routineRuns).set({ status: "cancelled", finishedAt: now, code: "ROUTINE_NO_LONGER_SCHEDULED", error: "The saved routine was removed, deactivated, or rescheduled before execution." }).where(eq(routineRuns.runId, runId));
      await recordTerminalRunChat(run, "cancelled", null, "The saved routine was removed, deactivated, or rescheduled before execution.", now, transaction);
      return null;
    }
    if (now.getTime() - run.scheduledFor.getTime() > MAX_ROUTINE_LATENESS_MS) {
      await transaction.update(routineRuns).set({ status: "blocked", finishedAt: now, code: "ROUTINE_WINDOW_MISSED",
        error: "This occurrence waited too long to execute. Review the routine before requesting another run." }).where(eq(routineRuns.runId, runId));
      await settleAutomaticSchedule(run, transaction);
      await recordTerminalRunChat(run, "blocked", null, "This occurrence waited too long to execute. Review the routine before requesting another run.", now, transaction);
      return null;
    }
    const executionId = randomUUID();
    await transaction.update(routineRuns).set({ status: "running", startedAt: now, definition: fields(routine), executionId,
      executionLeaseExpiresAt: new Date(now.getTime() + STALE_ROUTINE_RUN_MS) }).where(eq(routineRuns.runId, runId));
    const summary: RoutineRecordSummary = { ...fields(routine), routineId: routine.routineId, agentId: routine.agentId,
      isActive: routine.isActive, nextRunAt: routine.nextRunAt, createdAt: routine.createdAt, version: routine.version };
    return { runId, routineId: run.routineId, agentId: run.agentId, userEmail: routine.userEmail, scheduledFor: run.scheduledFor, routine: summary, trigger: run.trigger, executionId };
  });
}

/** Recheck the captured task immediately before model/provider dispatch. */
export async function authorizeRoutineRunDispatch(runId: string, now = new Date(), phase: "model" | "external" = "model", executionId?: string, database: RunDatabase = db): Promise<boolean> {
  validNow(now);
  return database.transaction(async (transaction) => {
    const { run, routine } = await lockRoutineAndRun(runId, transaction);
    if (!run || !routineRunLeaseActive(run, executionId, now) || !routineRunDefinitionAuthorized(run, routine)) return false;
    if (phase === "external") {
      const checkpoint = parseRoutineBrowserCheckpoint(run.browserCheckpoint);
      await transaction.update(routineRuns).set({ actionStartedAt: run.actionStartedAt ?? now,
        ...(checkpoint?.receipt ? { browserCheckpoint: { ...checkpoint, deliveryStartedAt: checkpoint.deliveryStartedAt ?? now.toISOString() } } : {}) })
        .where(and(eq(routineRuns.runId, runId), eq(routineRuns.executionId, executionId!)));
    }
    return true;
  });
}

/** Cancellation stops subsequent dispatches; it cannot undo an earlier service action. */
export async function cancelPendingRoutineRunsForUser(email: string, agentId: string, routineId: string, cancelQueued = true,
  database: RunDatabase = db): Promise<void> {
  const scope = and(eq(routineRuns.userEmail, email.trim().toLowerCase()), eq(routineRuns.agentId, agentId), eq(routineRuns.routineId, routineId));
  const now = new Date();
  await database.transaction(async (transaction) => {
    if (cancelQueued) {
      const cancelled = await transaction.update(routineRuns).set({ status: "cancelled", finishedAt: now, cancelRequested: true,
        code: "ROUTINE_CANCELLED", error: "This occurrence was cancelled before execution." }).where(and(scope, eq(routineRuns.status, "queued"))).returning();
      for (const run of cancelled) await recordTerminalRunChat(run, "cancelled", null, run.error, now, transaction);
    }
    await transaction.update(routineRuns).set({ cancelRequested: true }).where(and(scope, eq(routineRuns.status, "running")));
  });
}

/** Only the running owner can finish; lost replies and duplicate events cannot reopen a run. */
export async function finishRoutineRun(runId: string, outcome: RoutineRunOutcome, now = new Date(), executionId?: string, database: RunDatabase = db): Promise<{ runId: string; status: RoutineRunStatus } | null> {
  validNow(now);
  if (!['succeeded', 'blocked', 'failed', 'uncertain'].includes(outcome.status)) throw new Error("Choose a terminal routine outcome.");
  return database.transaction(async (transaction) => {
    const { run } = await lockRoutineAndRun(runId, transaction);
    if (!run || !routineRunLeaseActive(run, executionId, now)) return null;
    if (run.cancelRequested && outcome.status === "succeeded") outcome = { ...outcome, status: "blocked", code: "ROUTINE_CANCELLED", error: "This occurrence was stopped. Confirmed results were retained; no further work was authorized." };
    const code = outcome.code && /^[A-Z][A-Z0-9_]{0,63}$/.test(outcome.code) ? outcome.code : null;
    const challenge = !run.cancelRequested && outcome.status === "blocked" && code === "ROUTINE_BROWSER_LOGIN_REQUIRED" ? parseBrowserLoginChallenge(outcome.browserLogin) : null;
    const browserLogin = challenge && challenge.provider === run.definition?.browser?.provider ? challenge : undefined;
    const [finished] = await transaction.update(routineRuns).set({ status: outcome.status, response: outcome.response?.slice(0, 16_000) ?? null,
      error: outcome.error?.slice(0, 1000) ?? null, code: run.cancelRequested && code === null ? "ROUTINE_CANCELLED" : code, finishedAt: now,
      details: sanitizeRoutineRunDetails(outcome.details) }).where(and(eq(routineRuns.runId, runId), eq(routineRuns.status, "running"), eq(routineRuns.executionId, executionId!)))
      .returning({ runId: routineRuns.runId, status: routineRuns.status });
    await settleAutomaticSchedule(run, transaction);
    if (finished) await recordTerminalRunChat(run, outcome.status, outcome.response?.slice(0, 16_000), outcome.error?.slice(0, 1000), now, transaction, browserLogin);
    return finished ?? null;
  });
}

/** Inngest's terminal failure hook never reopens an occurrence for dispatch. */
async function recoverFailure(runId: string, message: string, now: Date, database: RunDatabase): Promise<{ runId: string; status: RoutineRunStatus } | null> {
  validNow(now);
  return database.transaction(async (transaction) => {
    const { run } = await lockRoutineAndRun(runId, transaction);
    if (!run || !expiredRoutineRun(run, now) || await liveRoutineBrowserTask(run, now, transaction)) return null;
    const outcome = interruptedOutcome(run, message.slice(0, 1000));
    const [finished] = await transaction.update(routineRuns).set({ status: outcome.status, response: outcome.response ?? null, error: outcome.error?.slice(0, 1000) ?? null,
      code: outcome.code, details: sanitizeRoutineRunDetails(outcome.details), finishedAt: now })
      .where(eq(routineRuns.runId, runId)).returning({ runId: routineRuns.runId, status: routineRuns.status });
    await settleAutomaticSchedule(run, transaction);
    if (finished) await recordTerminalRunChat(run, outcome.status, outcome.response, outcome.error, now, transaction);
    return finished ?? null;
  });
}

export async function recoverRoutineRunFailure(runId: string, message: string, now = new Date(), database: RunDatabase = db) {
  return recoverFailure(runId, message, now, database);
}

/** A duplicate event cannot turn a not-yet-due queued occurrence into failure. */
export async function recoverInterruptedRoutineRun(runId: string, message: string, now = new Date(), database: RunDatabase = db) {
  return recoverFailure(runId, message, now, database);
}

/** Owner-scoped receipts expose no private routing definition through event payloads. */
export async function listRoutineRunsForUser(email: string, agentId: string, routineId?: string, limit = 20, database: ReadDatabase = db,
  options: { before?: RoutineHistoryCursor; now?: Date } = {}) {
  const cutoff = new Date(validNow(options.now ?? new Date()).getTime() - ROUTINE_HISTORY_RETENTION_MS);
  return database.select({ runId: routineRuns.runId, routineId: routineRuns.routineId, agentId: routineRuns.agentId, status: routineRuns.status, scheduledFor: routineRuns.scheduledFor,
    name: sql<string>`coalesce(${routineRuns.definition}->>'name', ${routines.name}, 'Deleted routine')`,
    trigger: routineRuns.trigger, createdAt: routineRuns.createdAt, startedAt: routineRuns.startedAt, finishedAt: routineRuns.finishedAt, response: routineRuns.response, error: routineRuns.error, code: routineRuns.code, details: routineRuns.details })
    .from(routineRuns).leftJoin(routines, and(eq(routines.routineId, routineRuns.routineId), eq(routines.agentId, routineRuns.agentId), eq(routines.userEmail, routineRuns.userEmail)))
    .where(and(eq(routineRuns.userEmail, email.trim().toLowerCase()), eq(routineRuns.agentId, agentId), ...(routineId ? [eq(routineRuns.routineId, routineId)] : []),
      or(sql`${routineRuns.status} in ('queued', 'running')`, sql`coalesce(${routineRuns.finishedAt}, ${routineRuns.createdAt}) > ${cutoff.toISOString()}::timestamptz`),
      ...(options.before ? [or(lt(routineRuns.createdAt, new Date(options.before.createdAt)), and(eq(routineRuns.createdAt, new Date(options.before.createdAt)), lt(routineRuns.runId, options.before.runId)))] : [])))
    .orderBy(sql`${routineRuns.createdAt} desc`, sql`${routineRuns.runId} desc`).limit(Math.min(51, Math.max(1, Math.floor(limit))));
}

export async function listRoutineRunHistoryForUser(email: string, agentId: string, options: { before?: RoutineHistoryCursor; limit: number }, database: ReadDatabase = db, now = new Date()) {
  const limit = limitBatch(options.limit);
  const found = await listRoutineRunsForUser(email, agentId, undefined, limit + 1, database, { before: options.before, now });
  const runs = found.slice(0, limit);
  return { runs, nextCursor: found.length > limit && runs.length ? formatRoutineHistoryCursor({ ...runs[runs.length - 1], createdAt: runs[runs.length - 1].createdAt.toISOString() }) : null };
}

/** Keep minimal occurrence identities so an expired log can never dispatch again. */
export async function pruneRoutineRunHistory(now = new Date(), database: Pick<typeof db, "update"> = db) {
  const cutoff = new Date(validNow(now).getTime() - ROUTINE_HISTORY_RETENTION_MS);
  const expired = await database.update(routineRuns).set({ response: null, error: null, definition: null, browserCheckpoint: null, details: null })
    .where(and(sql`${routineRuns.status} not in ('queued', 'running')`, sql`coalesce(${routineRuns.finishedAt}, ${routineRuns.createdAt}) <= ${cutoff.toISOString()}::timestamptz`,
      or(sql`${routineRuns.response} is not null`, sql`${routineRuns.error} is not null`, sql`${routineRuns.definition} is not null`, sql`${routineRuns.browserCheckpoint} is not null`, sql`${routineRuns.details} is not null`)))
    .returning({ runId: routineRuns.runId });
  return expired.length;
}
