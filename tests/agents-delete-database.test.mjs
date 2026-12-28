import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { eq, sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";
let fixtureDatabaseClient;
after(() => fixtureDatabaseClient?.end());

test("agent deletion removes its routines and private children atomically while preserving other agents", {
  skip: process.env.AEVLO_DATABASE_TEST !== "1" && "Set AEVLO_DATABASE_TEST=1 to verify the configured database.",
}, async () => {
  const { default: nextEnvironment } = await import("@next/env");
  nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const { db, agentConfig, users, routines, routineRuns, agentContinuations, agentChatHistory, agentChatArchive, agentChatMemory, agentBrowsers, steelBrowserSessions } = loadModule("db/index.ts");
  const { deleteAgentForUser } = loadModule("db/agents.ts");
  const { AgentNotFoundError } = loadModule("lib/agent-validation.ts");
  const { AgentDeletionError } = loadModule("lib/agent-deletion-state.ts");
  const { claimRoutineRun, authorizeRoutineRunDispatch, enqueueManualRoutineRun } = loadModule("db/routine-runs.ts");
  const { createSteelBrowserRegistry } = loadModule("db/agent-browsers.ts");
  fixtureDatabaseClient = db.$client;
  const fixtureId = randomUUID();
  const email = `delete-agent-${fixtureId}@example.invalid`;
  const foreignEmail = `delete-agent-other-${fixtureId}@example.invalid`;
  const agentId = randomUUID(), otherAgentId = randomUUID(), foreignAgentId = randomUUID();
  const schedule = { frequency: "once", startDate: "2030-12-01", time: "09:30", timezone: "Asia/Kolkata", days: [], monthDay: null };
  const rollback = new Error("Roll back deletion fixtures.");
  await assert.rejects(db.transaction(async tx => {
    await tx.insert(users).values([{ email }, { email: foreignEmail }]);
    await tx.insert(agentConfig).values([
      { agentId, userEmail: email, name: "Delete fixture", agentImage: "fixture" },
      { agentId: otherAgentId, userEmail: email, name: "Keep fixture", agentImage: "fixture" },
      { agentId: foreignAgentId, userEmail: foreignEmail, name: "Foreign fixture", agentImage: "fixture" },
    ]);
    let removedRoutineId, removedRunId;
    for (const [id, owner] of [[agentId, email], [otherAgentId, email], [foreignAgentId, foreignEmail]]) {
      const routineId = randomUUID();
      const runId = randomUUID();
      if (id === agentId) { removedRoutineId = routineId; removedRunId = runId; }
      await tx.insert(routines).values({ routineId, agentId: id, userEmail: owner, name: "Fixture", goal: "Fixture", instructions: "Fixture", schedule });
      await tx.insert(routineRuns).values({ runId, routineId, agentId: id, userEmail: owner, scheduledFor: new Date("2030-12-01T04:00:00Z"), schedule });
      await tx.insert(agentContinuations).values({ id: randomUUID(), agentId: id, userEmail: owner, messages: [], requiredTools: [], timezone: "Asia/Kolkata", expiresAt: new Date("2030-12-01") });
      await tx.insert(agentChatHistory).values({ agentId: id, userEmail: owner, revision: randomUUID() });
      const [archived] = await tx.insert(agentChatArchive).values({ agentId: id, userEmail: owner, role: "user", content: "Saved question", createdAt: new Date() }).returning();
      await tx.insert(agentChatMemory).values({ agentId: id, userEmail: owner, throughId: archived.id, summary: "Fixture memory" });
      await tx.insert(agentBrowsers).values({ agentId: id, userEmail: owner, provider: "steel" });
    }
    await assert.rejects(deleteAgentForUser(foreignEmail, agentId, tx), AgentNotFoundError);
    await assert.rejects(deleteAgentForUser(email, "invalid", tx), AgentNotFoundError);
    assert.equal((await tx.select().from(routines).where(eq(routines.agentId, agentId))).length, 1);
    // Recent browser/chat execution and a running routine retain their fence.
    await tx.update(agentBrowsers).set({ taskLeaseId: randomUUID(), taskLeaseExpiresAt: new Date(Date.now() + 60_000) }).where(eq(agentBrowsers.agentId, agentId));
    await assert.rejects(deleteAgentForUser(email, agentId, tx), AgentDeletionError);
    await tx.update(agentBrowsers).set({ taskLeaseExpiresAt: new Date(Date.now() - 60_000), sessionId: "fixture-live-browser" }).where(eq(agentBrowsers.agentId, agentId));
    await assert.rejects(deleteAgentForUser(email, agentId, tx), AgentDeletionError);
    await tx.update(agentBrowsers).set({ sessionId: null }).where(eq(agentBrowsers.agentId, agentId));
    await tx.update(agentChatHistory).set({ pendingRequestId: randomUUID(), pendingStartedAt: new Date() }).where(eq(agentChatHistory.agentId, agentId));
    await assert.rejects(deleteAgentForUser(email, agentId, tx), AgentDeletionError);
    await tx.update(agentChatHistory).set({ pendingStartedAt: new Date(Date.now() - 24 * 60_000) }).where(eq(agentChatHistory.agentId, agentId));
    await tx.update(routineRuns).set({ status: "running" }).where(eq(routineRuns.agentId, agentId));
    await assert.rejects(deleteAgentForUser(email, agentId, tx), AgentDeletionError);
    assert.equal((await tx.select().from(agentConfig).where(eq(agentConfig.agentId, agentId))).length, 1);
    await tx.update(routineRuns).set({ status: "queued" }).where(eq(routineRuns.agentId, agentId));
    // A legacy inconsistent child must never make an owner-scoped deletion
    // remove another user's data or leave the agent partly erased on failure.
    const inconsistentRoutineId = randomUUID();
    await tx.insert(routines).values({ routineId: inconsistentRoutineId, agentId, userEmail: foreignEmail, name: "Legacy inconsistent fixture", goal: "Fixture", instructions: "Fixture", schedule });
    await assert.rejects(deleteAgentForUser(email, agentId, tx), error => (error.cause?.code ?? error.code) === "23503");
    assert.equal((await tx.select().from(agentConfig).where(eq(agentConfig.agentId, agentId))).length, 1);
    assert.equal((await tx.select().from(routines).where(eq(routines.agentId, agentId))).length, 2);
    assert.equal((await tx.select().from(agentContinuations).where(eq(agentContinuations.agentId, agentId))).length, 1);
    await tx.delete(routines).where(eq(routines.routineId, inconsistentRoutineId));
    const orphanKey = randomUUID();
    await tx.insert(steelBrowserSessions).values({ creationKey: orphanKey, agentId, userEmail: email, ownerKey: fixtureId, sessionId: `fixture-${orphanKey}`, state: "running", lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 60 * 60_000) });
    const result = await deleteAgentForUser(` ${email.toUpperCase()} `, ` ${agentId.toUpperCase()} `, tx);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { agentId });
    for (const table of [agentConfig, routines, routineRuns, agentContinuations, agentChatHistory, agentChatArchive, agentChatMemory, agentBrowsers]) {
      assert.equal((await tx.select().from(table).where(eq(table.agentId, agentId))).length, 0);
      assert.equal((await tx.select().from(table).where(eq(table.agentId, otherAgentId))).length, 1);
      assert.equal((await tx.select().from(table).where(eq(table.agentId, foreignAgentId))).length, 1);
    }
    assert.equal(await claimRoutineRun(removedRunId, new Date(), tx), null);
    assert.equal(await authorizeRoutineRunDispatch(removedRunId, new Date(), "external", undefined, tx), false);
    await assert.rejects(enqueueManualRoutineRun({ runId: randomUUID(), routineId: removedRoutineId, agentId, expectedVersion: "stale" }, email, new Date(), tx), error => error.code === "ROUTINE_NOT_FOUND");
    assert.equal((await tx.select().from(routineRuns).where(eq(routineRuns.agentId, agentId))).length, 0);
    const orphan = (await createSteelBrowserRegistry(tx).pendingCleanup(new Date(), 500)).find(row => row.creationKey === orphanKey);
    assert.equal(orphan?.orphaned, true, "Unexpired, recently active Steel sessions retain a cleanup identity after deletion.");
    await assert.rejects(deleteAgentForUser(email, agentId, tx), AgentNotFoundError);
    throw rollback;
  }), error => error === rollback);
  assert.equal((await db.select().from(users).where(eq(users.email, email))).length, 0);
});

test("deletion fences new private rows and fails promptly when a scheduler holds a routine lock", {
  skip: process.env.AEVLO_DATABASE_TEST !== "1" && "Set AEVLO_DATABASE_TEST=1 to verify the configured database.",
}, async () => {
  const { default: nextEnvironment } = await import("@next/env");
  nextEnvironment.loadEnvConfig(process.cwd(), true);
  const { db, agentConfig, users, routines, routineRuns, agentBrowsers } = loadModule("db/index.ts");
  const { deleteAgentForUser } = loadModule("db/agents.ts");
  const { AgentDeletionError } = loadModule("lib/agent-deletion-state.ts");
  const agentId = randomUUID(), routineId = randomUUID();
  const email = `delete-agent-lock-${randomUUID()}@example.invalid`;
  const schedule = { frequency: "once", startDate: "2030-12-01", time: "09:30", timezone: "Asia/Kolkata", days: [], monthDay: null };
  const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
  fixtureDatabaseClient = db.$client;
  await db.insert(users).values({ email });
  await db.insert(agentConfig).values({ agentId, userEmail: email, name: "Deletion contention fixture", agentImage: "fixture" });
  await db.insert(routines).values({ routineId, agentId, userEmail: email, name: "Fixture", goal: "Fixture", instructions: "Fixture", schedule });
  try {
    const locked = gate(), releaseLock = gate();
    const scanner = db.transaction(async tx => {
      await tx.select().from(routines).where(eq(routines.routineId, routineId)).for("update");
      locked.resolve();
      await releaseLock.promise;
      await tx.insert(routineRuns).values({ runId: randomUUID(), routineId, agentId, userEmail: email, scheduledFor: new Date("2030-12-01T04:00:00Z"), schedule });
    });
    await locked.promise;
    try {
      await assert.rejects(Promise.race([
        deleteAgentForUser(email, agentId),
        new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("Deletion waited on a routine lock.")), 15_000); timer.unref(); }),
      ]), error => error instanceof AgentDeletionError);
    } finally { releaseLock.resolve(); await scanner; }
    assert.equal((await db.select().from(agentConfig).where(eq(agentConfig.agentId, agentId))).length, 1);

    const fenced = gate(), finish = gate();
    const deletion = deleteAgentForUser(email, agentId, { transaction: callback => db.transaction(async tx => {
      const guarded = new Proxy(tx, { get(target, property) {
        if (property !== "delete") return Reflect.get(target, property, target);
        return table => table !== routines ? target.delete(table) : {
          where: condition => (async () => { fenced.resolve(); await finish.promise; return target.delete(table).where(condition); })(),
        };
      } });
      return callback(guarded);
    }) });
    await fenced.promise;
    try {
      await assert.rejects(db.transaction(async tx => {
        await tx.execute(sql`set local lock_timeout = '250ms'`);
        await tx.insert(agentBrowsers).values({ agentId, userEmail: email, provider: "steel", taskLeaseId: randomUUID(), taskLeaseExpiresAt: new Date(Date.now() + 60_000) });
      }), error => (error.cause?.code ?? error.code) === "55P03", "New browser acquisition is fenced until deletion commits.");
    } finally { finish.resolve(); await deletion; }
    assert.equal((await db.select().from(agentBrowsers).where(eq(agentBrowsers.agentId, agentId))).length, 0);
  } finally {
    // This separately committed concurrency fixture is always removed by its exact owner.
    await db.delete(routines).where(eq(routines.agentId, agentId));
    await db.delete(agentConfig).where(eq(agentConfig.agentId, agentId));
    await db.delete(users).where(eq(users.email, email));
  }
});
