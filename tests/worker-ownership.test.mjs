import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { loadModule } from "./helpers/load-ts-module.mjs";

function nextRoute(owner) {
  const calls = [];
  const target = { exports: {} };
  const source = readFileSync(new URL("../app/api/inngest/route.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  runInNewContext(compiled.outputText, { module: target, exports: target.exports, Response,
    process: { env: owner === undefined ? {} : { AEVLO_INNGEST_OWNER: owner } },
    require: (name) => {
      if (name === "inngest/next") return { serve: (options) => { calls.push(options); return Object.fromEntries(["GET", "POST", "PUT"].map((method) => [method, async () => Response.json({ method })])); } };
      if (name === "@/lib/inngest/client") return { inngest: {} };
      if (name === "@/lib/inngest/functions") return { scheduleRoutineRuns: {}, executeRoutineRun: {}, cleanupAgentHistory: {}, cleanupSteelBrowsers: {}, scheduleWebsiteMonitors: {}, executeWebsiteMonitorCheck: {}, deliverWebsiteMonitorEvent: {} };
      if (name === "@/worker/ownership") return loadModule("worker/ownership.ts");
      throw new Error(`Unexpected import ${name}`);
    },
  });
  return { route: target.exports, calls };
}

test("worker ownership disables every Next registration method before creating an adapter", async () => {
  const { route, calls } = nextRoute("worker");
  for (const method of ["GET", "POST", "PUT"]) assert.equal((await route[method](new Request("http://localhost/api/inngest"))).status, 503);
  assert.equal(calls.length, 0);
  assert.equal(route.maxDuration, 300);
});

test("the default app owner serves all seven routine and monitor functions through one adapter", async () => {
  const { route, calls } = nextRoute();
  for (const method of ["GET", "POST", "PUT"]) assert.equal((await (await route[method](new Request("http://localhost/api/inngest"))).json()).method, method);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].functions.length, 7);
  assert.ok(calls[0].functions.every(Boolean));
});

test("an invalid owner fails closed instead of exposing a second registration endpoint", async () => {
  const { route, calls } = nextRoute("typo");
  assert.equal((await route.GET(new Request("http://localhost/api/inngest"))).status, 503);
  assert.equal(calls.length, 0);
});

test("enabled workers require sole ownership and production signing configuration", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  assert.throws(() => workerConfiguration({}), /AEVLO_INNGEST_OWNER/);
  assert.throws(() => workerConfiguration({ AEVLO_INNGEST_OWNER: "worker", NODE_ENV: "production" }), /INNGEST_SIGNING_KEY/);
  assert.throws(() => workerConfiguration({ AEVLO_INNGEST_OWNER: "worker", NODE_ENV: "production", INNGEST_SIGNING_KEY: "fixture", INNGEST_DEV: "1" }), /INNGEST_DEV/);
  assert.equal(workerConfiguration({ AEVLO_WORKER_JOBS_ENABLED: "0", NODE_ENV: "test" }).jobsEnabled, false);
  const configured = workerConfiguration({ AEVLO_INNGEST_OWNER: "worker", NODE_ENV: "production", INNGEST_SIGNING_KEY: "fixture",
    DATABASE_URL: "postgresql://worker:synthetic-password@127.0.0.1:5432/worker_fixture", INNGEST_EVENT_KEY: "synthetic-event-key" });
  assert.equal(configured.requestTimeoutMs, 1_200_000);
  assert.equal(configured.shutdownTimeoutMs, 1_200_000);
  assert.throws(() => workerConfiguration({ AEVLO_WORKER_JOBS_ENABLED: "0", PORT: "not-a-port" }), /PORT/);
});

test("the worker registers routine and monitor job IDs on its sole signed Inngest path", () => {
  const client = { createFunction: (options) => ({ id: options.id }) };
  const noExecution = () => assert.fail("Manifest inspection cannot execute a job, database query, or provider call.");
  const functions = { exports: {} };
  const source = readFileSync(new URL("../lib/inngest/functions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  // Keep the actual job declarations and workflow factory. Replace only the
  // SDK construction and external execution boundaries; no live imports occur.
  runInNewContext(compiled.outputText, { module: functions, exports: functions.exports,
    require: (name) => {
      if (name === "./client") return { inngest: client };
      if (name === "inngest") return { NonRetriableError: Error };
      if (name === "./routine-workflows") return loadModule("lib/inngest/routine-workflows.ts");
      if (name === "./monitor-workflows") return loadModule("lib/inngest/monitor-workflows.ts");
      if (name === "./scan-schedule") return loadModule("lib/inngest/scan-schedule.ts");
      if (name === "@/db/routine-runs" || name === "@/db/agent-chat-history") return new Proxy({}, { get: () => noExecution });
      if (name === "@/lib/routine-execution") return { executeScheduledRoutine: noExecution };
      if (name === "@/db/website-monitors" || name === "@/lib/website-monitor-execution") return new Proxy({}, { get: () => noExecution });
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const registration = { exports: {} };
  const registrationSource = readFileSync(new URL("../worker/registration.ts", import.meta.url), "utf8");
  const registrationCompiled = ts.transpileModule(registrationSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  runInNewContext(registrationCompiled.outputText, { module: registration, exports: registration.exports,
    process: { env: { INNGEST_SIGNING_KEY: "synthetic-signing-key" } },
    require: (name) => {
      if (name === "@/lib/inngest/client") return { inngest: client };
      if (name === "@/lib/inngest/functions") return functions.exports;
      if (name === "@/lib/inngest/scan-schedule") return loadModule("lib/inngest/scan-schedule.ts");
      if (name === "@/db") return { db: { $client: { end: noExecution } } };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const { options } = registration.exports;
  assert.deepEqual(Array.from(options.functions, (fn) => fn.id), ["schedule-routine-runs", "execute-routine-run", "cleanup-agent-history", "cleanup-steel-browsers", "schedule-website-monitors", "execute-website-monitor-check", "deliver-website-monitor-event"]);
  assert.equal(options.client, client);
  assert.equal(options.servePath, "/api/inngest");
  assert.equal(options.signingKey, "synthetic-signing-key");
});
