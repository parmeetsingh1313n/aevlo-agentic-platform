import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadModule } from "./helpers/load-ts-module.mjs";

const filename = fileURLToPath(new URL("../lib/inngest/functions.ts", import.meta.url));
const source = readFileSync(filename, "utf8");
const nativeRequire = createRequire(filename);
const copy = value => JSON.parse(JSON.stringify(value));
const empty = { checked: 0, closed: 0, uncertain: 0, failed: 0 };

/** Run the registered workflow without importing database or browser I/O. */
function cleanupWorkflow(reconcile) {
  const target = { exports: {} };
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  });
  const unused = new Proxy({}, { get: () => () => assert.fail("Browser cleanup must not execute unrelated history or routine work.") });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports,
    require(name) {
      if (name === "@/lib/browser-runtime") return { reconcileSteelBrowserSessions: reconcile };
      if (name === "./client") return loadModule("lib/inngest/client.ts");
      if (name === "./routine-workflows") return loadModule("lib/inngest/routine-workflows.ts");
      if (name === "./monitor-workflows") return loadModule("lib/inngest/monitor-workflows.ts");
      if (name === "./scan-schedule") return loadModule("lib/inngest/scan-schedule.ts");
      if (["@/db/routine-runs", "@/db/agent-chat-history", "@/lib/routine-execution", "@/db/website-monitors", "@/lib/website-monitor-execution"].includes(name)) return unused;
      return nativeRequire(name);
    },
  }, { filename });
  return target.exports.cleanupSteelBrowsers;
}

/** Match Inngest's persisted JSON results: failed callbacks are not cached. */
function fixture(replies) {
  const cache = new Map();
  const executions = [];
  const reconciliations = [];
  let activeStep;
  const workflow = cleanupWorkflow(async limit => {
    assert.ok(activeStep, "Each cleanup call must run inside a durable step.");
    reconciliations.push({ step: activeStep, limit });
    const reply = replies.shift();
    assert.notEqual(reply, undefined, "Cleanup exceeded its available batch or retried completed work.");
    if (reply instanceof Error) throw reply;
    return copy(reply);
  });
  const step = {
    async run(id, callback) {
      if (cache.has(id)) return copy(cache.get(id));
      assert.equal(activeStep, undefined, "Slow session releases must not overlap.");
      executions.push(id);
      activeStep = id;
      try {
        const result = await callback();
        cache.set(id, copy(result));
        return copy(result);
      } finally { activeStep = undefined; }
    },
  };
  return { run: () => workflow.fn({ step }), cache, executions, reconciliations };
}

for (const [name, replies, expected] of [
  ["closed sessions", [
    { checked: 1, closed: 1, uncertain: 0, failed: 0 },
    { checked: 1, closed: 1, uncertain: 0, failed: 0 },
  ], { checked: 2, closed: 2, uncertain: 0, failed: 0 }],
  ["uncertain and failed sessions", [
    { checked: 1, closed: 0, uncertain: 1, failed: 0 },
    { checked: 1, closed: 0, uncertain: 0, failed: 1 },
  ], { checked: 2, closed: 0, uncertain: 1, failed: 1 }],
]) {
  test(`cleanup gives two ${name} separate one-session steps and preserves their durable totals`, async () => {
    const f = fixture([...replies]);
    assert.deepEqual(copy(await f.run()), expected);
    assert.equal(f.executions.length, 2);
    assert.notEqual(f.executions[0], f.executions[1], "Separate batches need distinct durable step IDs.");
    assert.deepEqual(f.reconciliations, [
      { step: f.executions[0], limit: 1 },
      { step: f.executions[1], limit: 1 },
    ]);
    assert.deepEqual(copy(await f.run()), expected);
    assert.equal(f.reconciliations.length, 2, "Replaying durable results must not release sessions again.");
  });
}

test("an empty cleanup batch stops before reserving a second durable invocation", async () => {
  const f = fixture([empty]);
  assert.deepEqual(copy(await f.run()), empty);
  assert.equal(f.executions.length, 1);
  assert.equal(f.reconciliations.length, 1);
  assert.equal(f.reconciliations[0].limit, 1);
  assert.deepEqual(copy(await f.run()), empty);
  assert.equal(f.reconciliations.length, 1);
});

test("an empty second cleanup batch retains the first session's outcome", async () => {
  const closed = { checked: 1, closed: 1, uncertain: 0, failed: 0 };
  const f = fixture([closed, empty]);
  assert.deepEqual(copy(await f.run()), closed);
  assert.equal(f.executions.length, 2);
  assert.equal(f.reconciliations.length, 2);
});

test("retrying an interrupted second cleanup step keeps the first session's completed receipt", async () => {
  const f = fixture([
    { checked: 1, closed: 1, uncertain: 0, failed: 0 },
    new Error("Second cleanup invocation interrupted."),
    { checked: 1, closed: 0, uncertain: 0, failed: 1 },
  ]);
  await assert.rejects(f.run, /Second cleanup invocation interrupted/);
  assert.equal(f.cache.size, 1);
  assert.deepEqual(copy(await f.run()), { checked: 2, closed: 1, uncertain: 0, failed: 1 });
  assert.deepEqual(f.reconciliations, [
    { step: f.executions[0], limit: 1 },
    { step: f.executions[1], limit: 1 },
    { step: f.executions[1], limit: 1 },
  ]);
});
