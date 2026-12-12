import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eq, getTableColumns, getTableName, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { loadModule } from "./helpers/load-ts-module.mjs";

if (process.env.AEVLO_ROUTINE_DATABASE_TEST === "1") {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
}
const schema = loadModule("db/schema.ts");
const runs = loadModule("db/routine-runs.ts");
const crud = loadModule("db/routines.ts");
const columns = getTableColumns(schema.routineRuns);

test("run receipts retain independent owned identities, unique automatic occurrences, and terminal evidence", () => {
  const config = getTableConfig(schema.routineRuns);
  assert.equal(columns.runId.primary, true);
  for (const key of ["routineId", "agentId", "userEmail", "scheduledFor", "trigger", "schedule", "status", "createdAt", "cancelRequested"]) assert.equal(columns[key].notNull, true);
  assert.equal(columns.status.default, "queued");
  assert.equal(columns.cancelRequested.default, false);
  assert.equal(columns.scheduledFor.getSQLType(), "timestamp with time zone");
  const occurrence = config.indexes.find((index) => index.config.name === "routine_runs_occurrence_unique");
  assert.equal(occurrence.config.unique, true);
  assert.deepEqual(occurrence.config.columns.map((column) => column.name), ["routineId", "scheduledFor"]);
  assert.ok(occurrence.config.where);
  const ownerReference = config.foreignKeys[0].reference();
  assert.deepEqual(Array.from(ownerReference.columns, (column) => column.name), ["agentId", "userEmail"]);
  assert.equal(ownerReference.foreignTable, schema.agentConfig);
  assert.equal(config.foreignKeys[0].onDelete, "cascade");
  assert.ok(!config.foreignKeys.some((key) => getTableName(key.reference().foreignTable) === "routines"), "Deleting a routine preserves its execution receipt.");
});

test("a same-ID Run now request that waited on the routine lock replays before stale-version or busy rejection", async () => {
  const runId = randomUUID(), routineId = randomUUID(), agentId = randomUUID(), email = "owner@example.test";
  const definition = { name: "Fixture", goal: "Review fixture", instructions: "Summarize fixture.", schedule: {
    frequency: "weekly", startDate: "2030-01-01", time: "09:00", timezone: "UTC", days: [1], monthDay: null }, tools: [] };
  let receiptReads = 0;
  const queries = [];
  const database = drizzle(async (query) => {
    queries.push(query);
    if (query.includes('from "routineRuns"')) {
      receiptReads++;
      return { rows: receiptReads === 1 ? [] : [[runId, "queued", routineId, agentId, email, "manual"]] };
    }
    assert.match(query, /for update of "routines"/);
    return { rows: [[routineId, agentId, email, definition.name, definition.goal, definition.instructions, definition.schedule, [], false, null, "2030-01-01 00:00:00", "43"]] };
  });
  database.transaction = async (operation) => operation(database);
  const result = await runs.enqueueManualRoutineRun({ runId, routineId, agentId, expectedVersion: "42" }, email, new Date("2030-01-07T09:00:00Z"), database);
  assert.equal(result.runId, runId); assert.equal(result.status, "queued");
  assert.equal(receiptReads, 2);
  assert.ok(queries.every((query) => query.startsWith("select ")), "Replaying the committed receipt must not insert or rewrite a run.");
});

test("stale reconciliation keeps a maximum-budget execution running and selects only expired work", async () => {
  const now = new Date("2030-01-07T09:00:00Z");
  const activeId = randomUUID(), expiredId = randomUUID();
  const fixtures = [
    // 900s browser + 45s cleanup + 120s connected-tool reporting.
    { runId: activeId, startedAt: new Date("2030-01-07T08:42:15Z") },
    { runId: expiredId, startedAt: new Date("2030-01-07T08:39:59Z") },
  ];
  let cutoff, selected;
  const database = drizzle(async (query, parameters) => {
    if (query.startsWith('select "runId" from "routineRuns"')) {
      assert.match(query, /"routineRuns"\."status" = \$1.*"routineRuns"\."executionLeaseExpiresAt" <= \$2.*"routineRuns"\."startedAt" <= \$3/);
      assert.equal(parameters[0], "running");
      assert.equal(new Date(parameters[1]).toISOString(), now.toISOString()); cutoff = new Date(parameters[2]);
      // Evaluate the emitted cutoff against the local fixture rows; no DB is used.
      selected = fixtures.filter((row) => row.startedAt <= cutoff).map((row) => row.runId);
      return { rows: selected.map((runId) => [runId]) };
    }
    return { rows: [] };
  });
  database.transaction = async (operation) => operation(database);
  assert.equal((await runs.enqueueDueRoutineRuns(now, 50, database)).length, 0);
  assert.deepEqual(selected, [expiredId], "In-budget work must not enter interrupted-run reconciliation.");
  assert.equal(cutoff.toISOString(), "2030-01-07T08:40:00.000Z");
});

test("the installed migration and execution persistence work in an isolated namespace and roll back all fixtures", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Set AEVLO_ROUTINE_DATABASE_TEST=1 to verify the configured database.",
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const { db } = loadModule("db/index.ts");
  t.after(() => db.$client.end());
  const namespace = `ae_run_fixture_${randomUUID().replaceAll("-", "")}`;
  assert.match(namespace, /^ae_run_fixture_[a-f0-9]{32}$/);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const migrations = [];
  for (const entry of journal.entries) {
    const source = await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8");
    const scoped = source.replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(scoped, /"public"\s*\./);
    for (const statement of scoped.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)) {
      assert.match(statement, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i);
      migrations.push(statement);
    }
  }
  const rollback = new Error("Roll back only this isolated receipt verification namespace.");
  const now = new Date("2030-01-07T09:00:00Z"), email = `runs-${randomUUID()}@example.invalid`, other = `other-${randomUUID()}@example.invalid`;
  const agentId = randomUUID(), routineId = randomUUID();
  const definition = { name: "Fixture", goal: "Review fixture", instructions: "Summarize supplied fixture content.",
    schedule: { frequency: "weekly", startDate: "2030-01-01", time: "09:00", timezone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null }, tools: [] };
  await assert.rejects(db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    for (const statement of migrations) await transaction.execute(sql.raw(statement));
    await transaction.insert(schema.users).values({ email });
    await transaction.insert(schema.agentConfig).values({ agentId, name: "Run fixture", agentImage: "fixture", userEmail: email, tools: [] });
    await transaction.insert(schema.routines).values({ ...definition, routineId, agentId, userEmail: email, isActive: true, nextRunAt: now });

    const queued = await runs.enqueueDueRoutineRuns(now, 50, transaction);
    assert.equal(queued.length, 1);
    assert.equal((await runs.enqueueDueRoutineRuns(now, 50, transaction)).length, 0);
    assert.equal((await runs.listQueuedRoutineRuns(50, transaction)).length, 1);
    const saved = await crud.getRoutineForUser(email, agentId, routineId, transaction);
    assert.equal(saved.nextRunAt.toISOString(), "2030-01-08T09:00:00.000Z");
    const claim = await runs.claimRoutineRun(queued[0].runId, now, transaction);
    assert.equal(claim.routine.goal, definition.goal);
    assert.equal(await runs.claimRoutineRun(queued[0].runId, now, transaction), null);
    assert.equal(await runs.authorizeRoutineRunDispatch(claim.runId, now, "model", claim.executionId, transaction), true);
    assert.equal(await runs.authorizeRoutineRunDispatch(claim.runId, now, "external", claim.executionId, transaction), true);
    const completed = await runs.finishRoutineRun(claim.runId, { status: "succeeded", response: "Fixture summary" }, now, claim.executionId, transaction);
    assert.equal(completed.status, "succeeded");
    assert.equal(await runs.recoverRoutineRunFailure(claim.runId, "Lost callback", now, transaction), null);
    const [history] = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId));
    assert.equal(history.messages.filter((message) => message.source?.runId === claim.runId).length, 1);
    assert.equal(history.messages[0].source.name, definition.name);
    assert.match(history.messages[0].text, /Fixture summary/);
    assert.equal(await runs.finishRoutineRun(claim.runId, { status: "succeeded", response: "Duplicate" }, now, claim.executionId, transaction), null);
    assert.equal((await runs.listRoutineRunsForUser(other, agentId, undefined, 20, transaction)).length, 0);
    assert.equal((await runs.listRoutineRunsForUser(email, randomUUID(), undefined, 20, transaction)).length, 0);
    // Receipts deliberately have no routine FK because deleting a definition
    // preserves logs. Even a mismatched private receipt must not borrow a name
    // from a different owner/agent when its own snapshot is absent.
    const otherAgentId = randomUUID(), foreignRunId = randomUUID();
    await transaction.insert(schema.users).values({ email: other });
    await transaction.insert(schema.agentConfig).values({ agentId: otherAgentId, name: "Foreign fixture", agentImage: "fixture", userEmail: other, tools: [] });
    await transaction.insert(schema.routineRuns).values({ runId: foreignRunId, routineId, agentId: otherAgentId, userEmail: other, trigger: "manual", scheduledFor: now, schedule: definition.schedule, status: "succeeded", response: "Foreign fixture result", createdAt: now, finishedAt: now });
    const foreignHistory = await runs.listRoutineRunHistoryForUser(other, otherAgentId, { limit: 20 }, transaction, now);
    assert.equal(foreignHistory.runs.length, 1);
    assert.equal(foreignHistory.runs[0].name, "Deleted routine", "Cross-owner routine names must never enter receipt history.");

    const manualId = randomUUID();
    const manual = await runs.enqueueManualRoutineRun({ runId: manualId, routineId, agentId, expectedVersion: saved.version }, email, now, transaction);
    assert.equal(manual.status, "queued");
    const replay = await runs.enqueueManualRoutineRun({ runId: manualId, routineId, agentId, expectedVersion: "1" }, email, now, transaction);
    assert.equal(replay.runId, manualId);
    await assert.rejects(runs.enqueueManualRoutineRun({ runId: randomUUID(), routineId, agentId, expectedVersion: saved.version }, email, now, transaction), (error) => error.code === "ROUTINE_RUN_BUSY");
    await assert.rejects(runs.enqueueManualRoutineRun({ runId: manualId, routineId, agentId, expectedVersion: saved.version }, other, now, transaction), (error) => error.code === "ROUTINE_RUN_CONFLICT");
    const manualClaim = await runs.claimRoutineRun(manualId, now, transaction);
    assert.equal(manualClaim.trigger, "manual");
    await runs.finishRoutineRun(manualId, { status: "succeeded", response: "Manual fixture" }, now, manualClaim.executionId, transaction);
    assert.equal((await crud.getRoutineForUser(email, agentId, routineId, transaction)).nextRunAt.getTime(), saved.nextRunAt.getTime());

    const earlyId = randomUUID();
    await transaction.insert(schema.routineRuns).values({ runId: earlyId, routineId, agentId, userEmail: email, scheduledFor: new Date(now.getTime() + 60_000), schedule: definition.schedule });
    assert.equal(await runs.claimRoutineRun(earlyId, now, transaction), null);
    assert.equal((await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, earlyId)))[0].status, "queued");
    const current = await crud.getRoutineForUser(email, agentId, routineId, transaction);
    await crud.updateRoutineForUser({ agentId, routineId, expectedVersion: current.version, isActive: false }, email, null, transaction);
    assert.equal((await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, earlyId)))[0].status, "cancelled");

    const lateRoutineId = randomUUID();
    await transaction.insert(schema.routines).values({ ...definition, routineId: lateRoutineId, agentId, userEmail: email, isActive: true, nextRunAt: new Date(now.getTime() - runs.MAX_ROUTINE_LATENESS_MS - 1) });
    assert.equal((await runs.enqueueDueRoutineRuns(now, 50, transaction)).length, 0);
    const [missed] = await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, lateRoutineId));
    assert.equal(missed.status, "blocked"); assert.equal(missed.code, "ROUTINE_WINDOW_MISSED");
    assert.equal((await crud.getRoutineForUser(email, agentId, lateRoutineId, transaction)).nextRunAt.toISOString(), "2030-01-08T09:00:00.000Z");

    const onceId = randomUUID(), onceSchedule = { frequency: "once", startDate: "2030-01-07", time: "09:00", timezone: "UTC", days: [], monthDay: null };
    await transaction.insert(schema.routines).values({ ...definition, schedule: onceSchedule, routineId: onceId, agentId, userEmail: email, isActive: true, nextRunAt: now });
    const [once] = await runs.enqueueDueRoutineRuns(now, 50, transaction);
    const onceClaim = await runs.claimRoutineRun(once.runId, now, transaction);
    assert.ok(onceClaim);
    assert.equal((await crud.getRoutineForUser(email, agentId, onceId, transaction)).isActive, true, "Pause remains available while a one-off runs.");
    await runs.finishRoutineRun(once.runId, { status: "blocked", error: "Fixture lacks needed data" }, now, onceClaim.executionId, transaction);
    const settled = await crud.getRoutineForUser(email, agentId, onceId, transaction);
    assert.equal(settled.isActive, false); assert.equal(settled.nextRunAt, null);

    const finiteSchedule = { ...definition.schedule, frequency: "daily", endDate: "2030-01-07" };
    const makeFinalOccurrence = async () => {
      const finalRoutineId = randomUUID();
      await transaction.insert(schema.routines).values({ ...definition, schedule: finiteSchedule, routineId: finalRoutineId,
        agentId, userEmail: email, isActive: true, nextRunAt: now });
      const [occurrence] = await runs.enqueueDueRoutineRuns(now, 50, transaction);
      assert.equal(occurrence.routineId, finalRoutineId);
      const pending = await crud.getRoutineForUser(email, agentId, finalRoutineId, transaction);
      assert.equal(pending.isActive, true, "A final queued occurrence remains dispatchable and pausable.");
      assert.equal(pending.nextRunAt, null);
      return { ...occurrence, saved: pending };
    };
    for (const status of ["succeeded", "blocked", "failed", "uncertain"]) {
      const final = await makeFinalOccurrence();
      if (status === "succeeded") {
        // A content edit can add the default interval without rescheduling.
        // SQL reconciliation and terminal settlement must agree with the API.
        await crud.updateRoutineForUser({ agentId, routineId: final.routineId, expectedVersion: final.saved.version,
          routine: { ...definition, instructions: "Edited final fixture instruction.", schedule: { ...finiteSchedule, repeatEvery: 1 } } }, email, undefined, transaction);
        assert.equal((await runs.enqueueDueRoutineRuns(now, 50, transaction)).length, 0);
        const [receipt] = await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, final.runId));
        assert.equal(receipt.status, "queued", "Saving every 1 does not cancel an equivalent queued schedule.");
      }
      const finalClaim = await runs.claimRoutineRun(final.runId, now, transaction);
      assert.ok(finalClaim);
      assert.equal(await runs.authorizeRoutineRunDispatch(final.runId, now, "model", finalClaim.executionId, transaction), true);
      await runs.finishRoutineRun(final.runId, { status, response: "Final fixture receipt" }, now, finalClaim.executionId, transaction);
      const retired = await crud.getRoutineForUser(email, agentId, final.routineId, transaction);
      assert.equal(retired.isActive, false, `The final ${status} receipt retires its automatic schedule.`);
      assert.equal(retired.nextRunAt, null);
      assert.equal(await runs.claimRoutineRun(final.runId, now, transaction), null);
    }

    const recoveredFinal = await makeFinalOccurrence();
    assert.ok(await runs.claimRoutineRun(recoveredFinal.runId, now, transaction));
    const expiredExecution = new Date(now.getTime() + runs.STALE_ROUTINE_RUN_MS + 1);
    await runs.recoverRoutineRunFailure(recoveredFinal.runId, "Fixture worker stopped", expiredExecution, transaction);
    assert.equal((await crud.getRoutineForUser(email, agentId, recoveredFinal.routineId, transaction)).isActive, false);
    const lateFinal = await makeFinalOccurrence();
    const lateNow = new Date(now.getTime() + runs.MAX_ROUTINE_LATENESS_MS + 1);
    assert.equal(await runs.claimRoutineRun(lateFinal.runId, lateNow, transaction), null);
    assert.equal((await crud.getRoutineForUser(email, agentId, lateFinal.routineId, transaction)).isActive, false);

    const missedFinalId = randomUUID();
    await transaction.insert(schema.routines).values({ ...definition, schedule: finiteSchedule, routineId: missedFinalId,
      agentId, userEmail: email, isActive: true, nextRunAt: now });
    assert.equal((await runs.enqueueDueRoutineRuns(lateNow, 50, transaction)).length, 0);
    assert.equal((await crud.getRoutineForUser(email, agentId, missedFinalId, transaction)).isActive, false, "A missed final occurrence retires without waiting for a worker.");

    const rescheduledFinal = await makeFinalOccurrence();
    const rescheduledClaim = await runs.claimRoutineRun(rescheduledFinal.runId, now, transaction);
    assert.ok(rescheduledClaim);
    const extendedSchedule = { ...finiteSchedule, endDate: "2030-01-08" };
    const extendedNextRun = new Date("2030-01-08T09:00:00Z");
    await crud.updateRoutineForUser({ agentId, routineId: rescheduledFinal.routineId, expectedVersion: rescheduledFinal.saved.version,
      routine: { ...definition, schedule: extendedSchedule } }, email, extendedNextRun, transaction);
    assert.equal(await runs.authorizeRoutineRunDispatch(rescheduledFinal.runId, now, "external", rescheduledClaim.executionId, transaction), false);
    await runs.finishRoutineRun(rescheduledFinal.runId, { status: "blocked", error: "Fixture was rescheduled" }, now, rescheduledClaim.executionId, transaction);
    const extended = await crud.getRoutineForUser(email, agentId, rescheduledFinal.routineId, transaction);
    assert.equal(extended.isActive, true, "An older final receipt cannot retire a rescheduled definition.");
    assert.equal(extended.nextRunAt.getTime(), extendedNextRun.getTime());

    await crud.deleteRoutineForUser({ agentId, routineId: onceId, expectedVersion: settled.version }, email, transaction);
    assert.equal((await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, once.runId))).length, 1);
    const recent = await runs.listRoutineRunHistoryForUser(email, agentId, { limit: 50 }, transaction, now);
    assert.equal(recent.runs.find((run) => run.runId === once.runId).name, definition.name, "Deleting a routine preserves its captured name.");
    const expiry = new Date(now.getTime() + 73 * 60 * 60_000);
    const pendingId = randomUUID();
    await transaction.insert(schema.routineRuns).values({ runId: pendingId, routineId, agentId, userEmail: email, trigger: "manual", scheduledFor: now, schedule: definition.schedule, definition, createdAt: now });
    await runs.pruneRoutineRunHistory(expiry, transaction);
    const [expired] = await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, claim.runId));
    assert.equal(expired.status, "succeeded"); assert.equal(expired.response, null); assert.equal(expired.error, null); assert.equal(expired.definition, null);
    assert.equal((await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.runId, pendingId)))[0].definition.name, definition.name);
    const retained = await runs.listRoutineRunHistoryForUser(email, agentId, { limit: 50 }, transaction, expiry);
    assert.ok(retained.runs.every((run) => run.status === "queued" || run.status === "running"));
    throw rollback;
  }), (error) => error === rollback);
  const namespaces = await db.execute(sql`select count(*)::int as count from pg_namespace where nspname=${namespace}`);
  const namespaceRows = Array.isArray(namespaces) ? namespaces : namespaces.rows;
  assert.equal(namespaceRows[0].count, 0);
});
