import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
import { browserLeaseDatabase, deferred, loadBrowserDatabaseModule, owner, waitFor } from "./helpers/browser-lease-fixture.mjs";

const timestamp = new Date("2026-12-07T10:00:00Z");

test("a whole-task claim atomically excludes another task and a live operation", async () => {
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(); const store = createBrowserTaskLeaseStore(f.database, () => timestamp);
  const [first, second] = await Promise.all([store.acquire(owner, 90_000), store.acquire(owner, 90_000)]);
  assert.ok(first?.taskLeaseId); assert.equal(second, null);
  assert.equal(f.row().taskLeaseExpiresAt.getTime(), timestamp.getTime() + 90_000);
  await store.release(owner, first.taskLeaseId);
  const operations = loadBrowserDatabaseModule("db/agent-browsers.ts").createAgentBrowserStore(f.database, () => timestamp);
  const operation = await operations.acquire(owner.ownerEmail, owner.agentId, owner.provider);
  assert.ok(operation); assert.equal(await store.acquire(owner, 90_000), null);
  await operations.release(owner.ownerEmail, owner.agentId, owner.provider, operation.leaseId);
  assert.ok(await store.acquire(owner, 90_000));
});

test("only the owning task context can acquire operations between task actions", async () => {
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const f = browserLeaseDatabase(), tasks = createBrowserTaskLeaseStore(f.database, () => timestamp);
  const operations = loadBrowserDatabaseModule("db/agent-browsers.ts").createAgentBrowserStore(f.database, () => timestamp);
  const task = await tasks.acquire(owner, 90_000);
  assert.equal(await operations.acquire(owner.ownerEmail, owner.agentId, owner.provider), null);
  const context = { ...owner, taskLeaseId: task.taskLeaseId, signal: new AbortController().signal, assertLease() {} };
  await runWithBrowserTaskContext(context, async () => {
    for (let index = 0; index < 2; index++) {
      const action = await operations.acquire(owner.ownerEmail, owner.agentId, owner.provider); assert.ok(action);
      await operations.release(owner.ownerEmail, owner.agentId, owner.provider, action.leaseId);
    }
    await assert.rejects(operations.acquire("another@example.test", owner.agentId, owner.provider), error => error.code === "BROWSER_TASK_OWNER_MISMATCH");
  });
  await runWithBrowserTaskContext({ ...context, taskLeaseId: "another-task" }, async () => {
    assert.equal(await operations.acquire(owner.ownerEmail, owner.agentId, owner.provider), null);
  });
});

test("wrong owner and expired task tokens cannot renew or release the current fence", async () => {
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  let now = timestamp; const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database, () => now);
  const task = await store.acquire(owner, 90_000);
  const wrong = { ...owner, ownerEmail: "other@example.test" };
  await assert.rejects(store.renew(wrong, task.taskLeaseId, 90_000), error => error.code === "BROWSER_TASK_LEASE_LOST");
  await store.release(wrong, task.taskLeaseId); assert.equal(f.row().taskLeaseId, task.taskLeaseId);
  now = new Date(timestamp.getTime() + 30_000); await store.renew(owner, task.taskLeaseId, 90_000);
  assert.equal(f.row().taskLeaseExpiresAt.getTime(), timestamp.getTime() + 120_000);
  now = new Date(timestamp.getTime() + 120_000);
  await assert.rejects(store.renew(owner, task.taskLeaseId, 90_000), error => error.code === "BROWSER_TASK_LEASE_LOST");
  const replacement = await store.acquire(owner, 90_000); assert.ok(replacement);
  await store.release(owner, task.taskLeaseId); assert.equal(f.row().taskLeaseId, replacement.taskLeaseId);
});

test("task runner holds its fence between actions and through independent cancelled-task cleanup", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { getBrowserTaskLeaseId } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database);
  const withLease = createBrowserTaskLeaseRunner({ store });
  const started = deferred(), finish = deferred(), cleanupStarted = deferred(), cleanupFinish = deferred(), controller = new AbortController();
  let trustedId;
  const first = withLease({ ...owner, signal: controller.signal, cleanup: async signal => {
    assert.equal(signal.aborted, false); assert.equal(getBrowserTaskLeaseId(owner.ownerEmail, owner.agentId, owner.provider), trustedId);
    cleanupStarted.resolve(); await cleanupFinish.promise;
  } }, async signal => {
    trustedId = getBrowserTaskLeaseId(` ${owner.ownerEmail.toUpperCase()} `, owner.agentId, owner.provider);
    assert.ok(trustedId); started.resolve(); await finish.promise;
    assert.equal(signal.aborted, true); return "finished";
  });
  const failure = assert.rejects(first, error => error.code === "BROWSER_CANCELLED");
  await started.promise;
  await assert.rejects(withLease(owner, async () => assert.fail("Competing task cannot act")), error => error.code === "BROWSER_BUSY");
  controller.abort(); finish.resolve(); await cleanupStarted.promise;
  await assert.rejects(withLease(owner, async () => assert.fail("Cleanup still owns the task")), error => error.code === "BROWSER_BUSY");
  cleanupFinish.resolve(); await failure;
  assert.equal(await withLease(owner, async () => "next-task"), "next-task");
});

test("lost heartbeat aborts actions and never releases before the callback settles", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { assertBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), realStore = createBrowserTaskLeaseStore(f.database);
  const aborted = deferred(), finish = deferred(); let taskSignal;
  const store = { ...realStore, renew: async () => { throw new Error("Storage unavailable"); } };
  const withLease = createBrowserTaskLeaseRunner({ store, heartbeatMs: 5 });
  const running = withLease(owner, async signal => {
    taskSignal = signal; signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    await finish.promise;
    assert.throws(() => assertBrowserTaskContext(owner.ownerEmail, owner.agentId, owner.provider), error => error.code === "BROWSER_TASK_LEASE_LOST");
    return "unverified";
  });
  const failure = assert.rejects(running, error => error.code === "BROWSER_TASK_LEASE_LOST");
  await waitFor(aborted.promise); assert.equal(taskSignal.aborted, true); assert.ok(f.row().taskLeaseId);
  assert.equal(await realStore.acquire(owner, 90_000), null);
  finish.resolve(); await failure; assert.equal(f.row().taskLeaseId, null);
});

test("cleanup failure releases the task and successful output becomes uncertainty", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database), withLease = createBrowserTaskLeaseRunner({ store });
  await assert.rejects(withLease({ ...owner, cleanup: async () => { throw new Error("Close unavailable"); } }, async () => "completed"), error => error.code === "BROWSER_TASK_CLEANUP_FAILED");
  assert.equal(f.row().taskLeaseId, null);
  assert.equal(await withLease(owner, async () => "later"), "later");
});

test("unconfirmed release retains the fence and cannot turn completed actions into success", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), realStore = createBrowserTaskLeaseStore(f.database);
  const withLease = createBrowserTaskLeaseRunner({ store: { ...realStore, release: async () => { throw new Error("Storage unavailable"); } } });
  await assert.rejects(withLease(owner, async () => "completed"), error => error.code === "BROWSER_TASK_RELEASE_FAILED");
  assert.ok(f.row().taskLeaseId); assert.equal(await realStore.acquire(owner, 90_000), null);
});

test("successful heartbeats preserve a task beyond its original lease deadline", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { assertBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database), withLease = createBrowserTaskLeaseRunner({ store, leaseMs: 200, heartbeatMs: 25 });
  const result = await withLease(owner, async signal => {
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal(signal.aborted, false); assertBrowserTaskContext(owner.ownerEmail, owner.agentId, owner.provider);
    assert.equal(await store.acquire(owner, 90_000), null); return "still-owned";
  });
  assert.equal(result, "still-owned"); assert.equal(f.row().taskLeaseId, null);
});

test("a hanging heartbeat cannot keep expired task authority alive", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { assertBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database), hung = deferred();
  const withLease = createBrowserTaskLeaseRunner({ store: { ...store, renew: () => hung.promise }, leaseMs: 100, heartbeatMs: 10 });
  await assert.rejects(withLease(owner, async signal => {
    const aborted = deferred(); signal.addEventListener("abort", () => aborted.resolve(), { once: true }); await waitFor(aborted.promise);
    assert.throws(() => assertBrowserTaskContext(owner.ownerEmail, owner.agentId, owner.provider), error => error.code === "BROWSER_TASK_LEASE_LOST");
    return "unverified";
  }), error => error.code === "BROWSER_TASK_LEASE_LOST");
  assert.equal(f.row().taskLeaseId, null); hung.resolve();
});

test("released async continuations cannot reuse a task token", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { assertBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database), withLease = createBrowserTaskLeaseRunner({ store });
  const resume = deferred(); let continuation;
  assert.equal(await withLease(owner, async () => {
    continuation = resume.promise.then(() => assertBrowserTaskContext(owner.ownerEmail, owner.agentId, owner.provider)); return "done";
  }), "done");
  const rejected = assert.rejects(continuation, error => error.code === "BROWSER_TASK_LEASE_LOST");
  resume.resolve(); await rejected;
});

test("maintenance callbacks leave task context and still respect the durable live fence", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const { getBrowserTaskLeaseId, runOutsideBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const f = browserLeaseDatabase(), store = createBrowserTaskLeaseStore(f.database), withLease = createBrowserTaskLeaseRunner({ store });
  const operations = loadBrowserDatabaseModule("db/agent-browsers.ts").createAgentBrowserStore(f.database);
  await withLease(owner, async () => {
    assert.ok(getBrowserTaskLeaseId(owner.ownerEmail, owner.agentId, owner.provider));
    await runOutsideBrowserTaskContext(async () => {
      assert.equal(getBrowserTaskLeaseId(owner.ownerEmail, owner.agentId, owner.provider), undefined);
      assert.equal(await operations.acquire(owner.ownerEmail, owner.agentId, owner.provider), null);
    });
    assert.ok(getBrowserTaskLeaseId(owner.ownerEmail, owner.agentId, owner.provider));
  });
});

test("lease loss during operation acquisition prevents a late claim", async () => {
  const { createBrowserTaskLeaseStore } = loadBrowserDatabaseModule("db/browser-task-leases.ts");
  const { runWithBrowserTaskContext } = loadModule("lib/browser-task-context.ts");
  const { BrowserRuntimeError } = loadModule("lib/browser-types.ts");
  const f = browserLeaseDatabase(), tasks = createBrowserTaskLeaseStore(f.database), task = await tasks.acquire(owner);
  const started = deferred(), resume = deferred(); let lost = false;
  const database = { ...f.database, select: selection => ({ from: table => ({ where: condition => ({ limit: async limit => {
    started.resolve(); await resume.promise; return f.database.select(selection).from(table).where(condition).limit(limit);
  } }) }) }) };
  const operations = loadBrowserDatabaseModule("db/agent-browsers.ts").createAgentBrowserStore(database);
  await runWithBrowserTaskContext({ ...owner, taskLeaseId: task.taskLeaseId, signal: new AbortController().signal,
    assertLease() { if (lost) throw new BrowserRuntimeError("Lost task", 409, "BROWSER_TASK_LEASE_LOST"); } }, async () => {
    const action = operations.acquire(owner.ownerEmail, owner.agentId, owner.provider);
    const failure = assert.rejects(action, error => error.code === "BROWSER_TASK_LEASE_LOST");
    await started.promise; lost = true; resume.resolve(); await failure;
  });
  assert.equal(f.row().leaseId, null);
});
