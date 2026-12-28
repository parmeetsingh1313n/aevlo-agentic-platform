import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PgDialect } from "drizzle-orm/pg-core";
import ts from "typescript";
import { loadModule } from "./helpers/load-ts-module.mjs";

const nativeRequire = createRequire(import.meta.url);
const copy = value => JSON.parse(JSON.stringify(value));
const minute = { cron: "* * * * *" };
const compact = { AEVLO_INNGEST_OWNER: "worker", AEVLO_WORKER_SCHEDULE: "compact" };
const idle = { routines: false, monitors: false, steel: false };

// Evaluate each deployment's real module-level trigger declarations in its own
// environment. Never load a configured Inngest client or database connection.
function evaluate(file, env, imports = {}) {
  const target = { exports: {} };
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process: { env },
    require(name) {
      if (name in imports) return imports[name];
      if (name === "drizzle-orm" || name === "node:crypto") return nativeRequire(name);
      if (name === "server-only" || name.startsWith("@/lib/") || name.startsWith("@/db/")) return {};
      throw new Error(`Unexpected import in ${file}: ${name}`);
    },
  }, { filename: file });
  return target.exports;
}

function registration(env, readDueScans, send) {
  const client = { inngest: { createFunction: (options, trigger, fn) => ({ ...options, trigger, fn }), send } };
  const schedule = evaluate("lib/inngest/scan-schedule.ts", env);
  const functions = evaluate("lib/inngest/functions.ts", env, {
    "./client": client, "./scan-schedule": schedule, inngest: { NonRetriableError: Error },
    "./routine-workflows": loadModule("lib/inngest/routine-workflows.ts"),
    "./monitor-workflows": loadModule("lib/inngest/monitor-workflows.ts"),
  });
  const imports = { "@/lib/inngest/client": client, "@/lib/inngest/functions": functions };
  if (env.AEVLO_INNGEST_OWNER !== "worker") {
    let registered;
    const route = evaluate("app/api/inngest/route.ts", env, {
      ...imports, "@/worker/ownership": loadModule("worker/ownership.ts"),
      "inngest/next": { serve: options => ({ GET: () => { registered = options.functions; } }) },
    });
    return route.GET().then(() => registered);
  }
  return evaluate("worker/registration.ts", env, {
    ...imports, "@/db": {}, "@/db/worker-schedule": { readDueScans }, "@/lib/inngest/scan-schedule": schedule,
  }).options.functions;
}

for (const [name, env, combined] of [
  ["compact worker", compact, true],
  ["standard worker", { ...compact, AEVLO_WORKER_SCHEDULE: "standard" }, false],
  ["default worker", { AEVLO_INNGEST_OWNER: "worker" }, false],
  ["app owner with shared compact setting", { ...compact, AEVLO_INNGEST_OWNER: "app" }, false],
  ["default app owner", { AEVLO_WORKER_SCHEDULE: "compact" }, false],
]) {
  test(`${name} registers exactly one trigger per function with no duplicate minute scans`, async () => {
    const functions = await registration(env);
    assert.equal(functions.length, combined ? 8 : 7);
    assert.deepEqual(Object.fromEntries(functions.map(({ id, trigger }) => [id, copy(trigger)])), {
      "schedule-routine-runs": combined ? { event: "aevlo/scan.routines" } : minute,
      "schedule-website-monitors": combined ? { event: "aevlo/scan.monitors" } : minute,
      "cleanup-steel-browsers": combined ? { event: "aevlo/scan.steel" } : minute,
      "cleanup-agent-history": { cron: "0 3 * * *" },
      "execute-routine-run": { event: "aevlo/routine.run" },
      "execute-website-monitor-check": { event: "aevlo/monitor.check" },
      "deliver-website-monitor-event": { event: "aevlo/monitor.deliver" },
      ...(combined && { "discover-worker-work": minute }),
    });
  });
}

const discovery = (read, send) => registration(compact, read, send).find(fn => fn.id === "discover-worker-work");

test("an idle minute makes one read and needs neither durable steps nor event publishing", async () => {
  let reads = 0;
  const job = discovery(async () => { reads++; return idle; }, () => assert.fail("Idle minutes must not publish."));
  assert.equal(job.concurrency, 1);
  assert.deepEqual(copy(await job.fn({ runId: "idle" })), { scans: [] });
  assert.equal(reads, 1);
});

test("query failure propagates for retry without publishing any scans", async () => {
  const job = discovery(async () => { throw new Error("Read failed"); }, () => assert.fail("No query result."));
  await assert.rejects(job.fn({ runId: "unavailable" }), /Read failed/);
});

test("publication failures retry identical event IDs without disclosing row data or authorizing execution", async () => {
  const batches = [];
  const due = { ...idle, routines: true, steel: true, instructions: "private", userEmail: "fixture@example.test" };
  const job = discovery(async () => due, async events => {
    batches.push(copy(events));
    if (batches.length === 1) throw new Error("Acknowledgement lost");
  });
  assert.ok(job.retries > 0);
  await assert.rejects(job.fn({ runId: "one" }), /Acknowledgement lost/);
  assert.deepEqual(copy(await job.fn({ runId: "one" })), { scans: ["routines", "steel"] });
  assert.deepEqual(batches[0], [
    { id: "scan-one-routines", name: "aevlo/scan.routines", data: {} },
    { id: "scan-one-steel", name: "aevlo/scan.steel", data: {} },
  ]);
  assert.deepEqual(batches[1], batches[0]);
  due.monitors = true;
  await job.fn({ runId: "two" });
  assert.deepEqual(batches[2], ["routines", "monitors", "steel"].map(scan => ({
    id: `scan-two-${scan}`, name: `aevlo/scan.${scan}`, data: {},
  })));
});

const tables = { "@/db": { db: {}, ...loadModule("db/schema.ts") } };
const { readDueScans } = evaluate("db/worker-schedule.ts", {}, {
  ...tables,
  "./agent-browsers": evaluate("db/agent-browsers.ts", {}, tables),
  "./routine-runs": evaluate("db/routine-runs.ts", {}, tables),
  "./website-monitors": evaluate("db/website-monitors.ts", {}, tables),
});

test("one read-only discovery query accepts postgres-js and Neon results and returns only flags", async () => {
  const row = { ...idle, monitors: true, userEmail: "fixture@example.test", sessionId: "private" };
  for (const reply of [[row], { rows: [row], rowCount: 1 }]) {
    const queries = [];
    const due = await readDueScans(new Date(), { execute: async statement => {
      queries.push(new PgDialect().sqlToQuery(statement).sql);
      return reply;
    } });
    assert.deepEqual(copy(due), { ...idle, monitors: true });
    assert.equal(queries.length, 1);
    assert.match(queries[0], /^select\s+exists/i);
    assert.doesNotMatch(queries[0], /\b(insert|update|delete|truncate)\b|select\s+\*/i);
  }
});

test("missing, partial and non-boolean query results cannot masquerade as an idle minute", async () => {
  for (const reply of [[], { rows: [] }, [{}], [{ ...idle, routines: "false" }], { rows: [{ ...idle, steel: null }] }]) {
    await assert.rejects(readDueScans(new Date(), { execute: async () => reply }), /availability/i);
  }
});
