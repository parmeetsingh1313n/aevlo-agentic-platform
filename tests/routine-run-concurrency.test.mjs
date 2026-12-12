import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("independent PostgreSQL transactions replay one manual request, claim once, and reserve one scheduled occurrence", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Set AEVLO_ROUTINE_DATABASE_TEST=1 to verify the configured database.",
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const schema = loadModule("db/schema.ts"), runs = loadModule("db/routine-runs.ts"), crud = loadModule("db/routines.ts");
  const { createDatabase } = loadModule("db/connection.ts");
  const database = createDatabase(process.env.DATABASE_URL, { max: 3 });
  t.after(() => database.$client.end());
  const queryRows = async (query) => {
    const result = await database.execute(query);
    return Array.isArray(result) ? result : result.rows;
  };
  const namespace = `ae_run_concurrency_${randomUUID().replaceAll("-", "")}`;
  assert.match(namespace, /^ae_run_concurrency_[a-f0-9]{32}$/);
  const scope = async (operation) => database.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    return operation(transaction);
  });
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const statements = [];
  for (const entry of journal.entries) {
    const source = await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8");
    const scoped = source.replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(scoped, /"public"\s*\./);
    for (const statement of scoped.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)) {
      assert.match(statement, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i);
      statements.push(statement);
    }
  }
  let created = false;
  const agentId = randomUUID(), manualRoutineId = randomUUID(), scheduledRoutineId = randomUUID(), runId = randomUUID();
  const email = `concurrency-${randomUUID()}@example.invalid`, now = new Date("2030-01-07T09:00:00Z");
  const definition = { name: "Concurrency fixture", goal: "Review supplied fixture content", instructions: "Prepare a fixture summary.", tools: [],
    schedule: { frequency: "weekly", startDate: "2030-01-01", time: "09:00", timezone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null } };
  try {
    // Independent connections cannot see an uncommitted schema. Commit only
    // this generated fixture namespace; exact cleanup is verified below.
    await database.transaction(async (transaction) => {
      await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
      await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
      for (const statement of statements) await transaction.execute(sql.raw(statement));
      await transaction.insert(schema.users).values({ email });
      await transaction.insert(schema.agentConfig).values({ agentId, name: "Concurrency fixture", agentImage: "fixture", userEmail: email, tools: [] });
      await transaction.insert(schema.routines).values([
        { ...definition, agentId, routineId: manualRoutineId, userEmail: email, isActive: false, nextRunAt: null },
        { ...definition, agentId, routineId: scheduledRoutineId, userEmail: email, isActive: true, nextRunAt: now },
      ]);
    });
    created = true;
    const saved = await scope((transaction) => crud.getRoutineForUser(email, agentId, manualRoutineId, transaction));
    const request = { runId, routineId: manualRoutineId, agentId, expectedVersion: saved.version };
    const manualRequests = await Promise.all([0, 1].map(() => scope((transaction) => runs.enqueueManualRoutineRun(request, email, now, transaction))));
    assert.equal(manualRequests.length, 2);
    assert.ok(manualRequests.every((result) => result.runId === runId && result.status === "queued"));
    const claims = await Promise.all([0, 1].map(() => scope((transaction) => runs.claimRoutineRun(runId, now, transaction))));
    assert.equal(claims.filter(Boolean).length, 1);
    const manualClaim = claims.find(Boolean);
    await scope((transaction) => runs.finishRoutineRun(runId, { status: "succeeded", response: "Concurrency fixture completed" }, now, manualClaim.executionId, transaction));
    const scheduled = await Promise.all([0, 1].map(() => scope((transaction) => runs.enqueueDueRoutineRuns(now, 50, transaction))));
    assert.equal(scheduled.flat().length, 1);
    const [automatic] = scheduled.flat();
    const automaticClaims = await Promise.all([0, 1].map(() => scope((transaction) => runs.claimRoutineRun(automatic.runId, now, transaction))));
    assert.equal(automaticClaims.filter(Boolean).length, 1);
    const automaticClaim = automaticClaims.find(Boolean);
    const running = await scope((transaction) => crud.getRoutineForUser(email, agentId, scheduledRoutineId, transaction));
    await scope((transaction) => crud.updateRoutineForUser({ agentId, routineId: scheduledRoutineId, expectedVersion: running.version,
      routine: { ...definition, instructions: "Changed fixture instruction." } }, email, undefined, transaction));
    assert.equal(await scope((transaction) => runs.authorizeRoutineRunDispatch(automatic.runId, now, "external", automaticClaim.executionId, transaction)), false);
    await scope((transaction) => runs.finishRoutineRun(automatic.runId, { status: "blocked", error: "Fixture task changed" }, now, automaticClaim.executionId, transaction));
    const receipts = await scope((transaction) => runs.listRoutineRunsForUser(email, agentId, undefined, 20, transaction));
    assert.equal(receipts.length, 2);
    assert.equal(receipts.filter((receipt) => receipt.trigger === "manual").length, 1);
    assert.equal(receipts.filter((receipt) => receipt.trigger === "scheduled").length, 1);
  } finally {
    if (created) {
      assert.match(namespace, /^ae_run_concurrency_[a-f0-9]{32}$/);
      const [existing] = await queryRows(sql`select nspname as name from pg_namespace where nspname=${namespace}`);
      assert.equal(existing?.name, namespace, "Remove only the namespace created by this exact run.");
      await database.execute(sql.raw(`DROP SCHEMA "${namespace}" CASCADE`));
    }
    const [after] = await queryRows(sql`select count(*)::int as count from pg_namespace where nspname=${namespace}`);
    assert.equal(after.count, 0, "The generated concurrency namespace and all fixture tables must be removed.");
  }
});
