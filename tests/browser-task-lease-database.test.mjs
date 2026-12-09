import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("PostgreSQL task claims fence operations and stale tokens in a rolled-back fixture", {
  skip: process.env.AEVLO_BROWSER_TASK_DATABASE_TEST !== "1" && "Set AEVLO_BROWSER_TASK_DATABASE_TEST=1 after applying the browser-task migration.",
}, async t => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const { db, users, agentConfig } = loadModule("db/index.ts");
  const { createBrowserTaskLeaseStore } = loadModule("db/browser-task-leases.ts");
  const { createAgentBrowserStore } = loadModule("db/agent-browsers.ts");
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  t.after(() => db.$client.end());
  const scope = { ownerEmail: `browser-task-${randomUUID()}@example.invalid`, agentId: randomUUID(), provider: "steel" };
  const rollback = new Error("Roll back browser task fixtures"); let now = new Date();
  await assert.rejects(db.transaction(async transaction => {
    await transaction.insert(users).values({ email: scope.ownerEmail });
    await transaction.insert(agentConfig).values({ agentId: scope.agentId, userEmail: scope.ownerEmail, name: "Browser lease fixture", agentImage: "fixture" });
    const tasks = createBrowserTaskLeaseStore(transaction, () => now), operations = createAgentBrowserStore(transaction, () => now);
    const [first, second] = await Promise.all([tasks.acquire(scope), tasks.acquire(scope)]); assert.ok(first); assert.equal(second, null);
    assert.equal(await operations.acquire(scope.ownerEmail, scope.agentId, scope.provider), null);
    await runWithBrowserTaskContext({ ...scope, taskLeaseId: first.taskLeaseId, signal: new AbortController().signal, assertLease() {} }, async () => {
      const action = await operations.acquire(scope.ownerEmail, scope.agentId, scope.provider); assert.ok(action);
      await operations.release(scope.ownerEmail, scope.agentId, scope.provider, action.leaseId);
    });
    await assert.rejects(tasks.renew({ ...scope, ownerEmail: "foreign@example.invalid" }, first.taskLeaseId), error => error.code === "BROWSER_TASK_LEASE_LOST");
    await tasks.release({ ...scope, ownerEmail: "foreign@example.invalid" }, first.taskLeaseId); assert.equal(await tasks.acquire(scope), null);
    now = new Date(now.getTime() + 90_000);
    await assert.rejects(tasks.renew(scope, first.taskLeaseId), error => error.code === "BROWSER_TASK_LEASE_LOST");
    const replacement = await tasks.acquire(scope); assert.ok(replacement);
    await tasks.release(scope, first.taskLeaseId); assert.equal(await tasks.acquire(scope), null);
    await tasks.release(scope, replacement.taskLeaseId);
    const action = await operations.acquire(scope.ownerEmail, scope.agentId, scope.provider); assert.ok(action);
    assert.equal(await tasks.acquire(scope), null);
    throw rollback;
  }), error => error === rollback);
});
