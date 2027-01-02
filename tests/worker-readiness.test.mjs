import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const production = {
  NODE_ENV: "production", AEVLO_INNGEST_OWNER: "worker",
  INNGEST_SIGNING_KEY: `signkey-test-${"0".repeat(64)}`,
  INNGEST_EVENT_KEY: "synthetic-event-key",
  DATABASE_URL: "postgresql://worker:synthetic-password@127.0.0.1:5432/worker_fixture",
};

test("production startup fails closed for missing, malformed, or scaffold core job configuration", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  for (const value of [undefined, "", "  ", "postgresql://placeholder-url", "postgresql://postgres:your_password@localhost:5432/your_database", "https://worker.invalid/db", "postgresql://worker:password@localhost", "postgresql://worker:password@localhost:99999/jobs", "not-a-url"]) {
    assert.throws(() => workerConfiguration({ ...production, DATABASE_URL: value }), /DATABASE_URL/);
  }
  for (const value of [undefined, "", "  ", "your_inngest_event_key_here", "replace-me", "<INNGEST_EVENT_KEY>"]) {
    assert.throws(() => workerConfiguration({ ...production, INNGEST_EVENT_KEY: value }), /INNGEST_EVENT_KEY/);
  }
  for (const value of [undefined, "", "  ", "your_inngest_signing_key_here", " your_inngest_signing_key_here ", "placeholder", "change-me", "replace-me", "<INNGEST_SIGNING_KEY>"]) {
    assert.throws(() => workerConfiguration({ ...production, INNGEST_SIGNING_KEY: value }), /INNGEST_SIGNING_KEY/);
  }
  assert.equal(workerConfiguration(production).jobsEnabled, true);
  for (const schedule of ["", "Compact", "unknown"]) {
    assert.throws(() => workerConfiguration({ ...production, AEVLO_WORKER_SCHEDULE: schedule }), /AEVLO_WORKER_SCHEDULE/);
  }
  for (const schedule of ["standard", "compact"]) {
    assert.equal(workerConfiguration({ ...production, AEVLO_WORKER_SCHEDULE: schedule }).readiness.status, "ready");
  }
  assert.equal(workerConfiguration({ ...production, DATABASE_URL: "postgres://worker:fixture@localhost/jobs" }).jobsEnabled, true);
  assert.throws(() => workerConfiguration({ ...production, NODE_ENV: undefined, DATABASE_URL: undefined }), /DATABASE_URL/);
});

test("development keeps keyless local jobs and disabled jobs do not read credentials", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  assert.equal(workerConfiguration({ NODE_ENV: "development", AEVLO_INNGEST_OWNER: "worker" }).jobsEnabled, true);
  const env = new Proxy({ AEVLO_WORKER_JOBS_ENABLED: "0" }, { get(target, property) {
    if (property === "AEVLO_INNGEST_OWNER" || /KEY|DATABASE_URL|BASE_URL/.test(String(property))) assert.fail(`Disabled jobs read ${String(property)}`);
    return target[property];
  } });
  const config = workerConfiguration(env);
  assert.equal(config.jobsEnabled, false);
  assert.equal(config.readiness?.status, "not-ready");
  assert.deepEqual(JSON.parse(JSON.stringify(config.readiness.issues)), [{ code: "JOBS_DISABLED" }]);
});

test("invalid readiness reports use static codes and variable names instead of environment values or parse errors", () => {
  const { workerReadiness } = loadModule("worker/readiness.ts");
  const report = workerReadiness({ ...production, DATABASE_URL: "https://private-host.invalid/private-secret?token=secret-marker", INNGEST_EVENT_KEY: "your_inngest_event_key_here" });
  assert.equal(report.status, "not-ready");
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues)), [
    { code: "CONFIGURATION_INVALID", variable: "DATABASE_URL" },
    { code: "CONFIGURATION_INVALID", variable: "INNGEST_EVENT_KEY" },
  ]);
  for (const marker of ["private-host", "private-secret", "secret-marker", "your_inngest_event_key_here", production.INNGEST_SIGNING_KEY]) assert.ok(!JSON.stringify(report).includes(marker));
});

test("a scaffold signing key cannot produce a ready report", () => {
  const { workerReadiness } = loadModule("worker/readiness.ts");
  const report = workerReadiness({ ...production, INNGEST_SIGNING_KEY: "your_inngest_signing_key_here" });
  assert.equal(report.status, "not-ready");
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues)), [{ code: "CONFIGURATION_INVALID", variable: "INNGEST_SIGNING_KEY" }]);
  assert.ok(!JSON.stringify(report).includes("your_inngest_signing_key_here"));
});

test("event keys preserve one raw URL path segment without whitespace, controls, or normalization", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  const { workerReadiness } = loadModule("worker/readiness.ts");
  for (const value of ["../", ".", "..", "synthetic/key", "synthetic\\key", "synthetic-event-key?query", "synthetic-event-key#fragment", "synthetic%2Fkey", "synthetic%key", "synthetic\nkey", "synthetic\tkey", "synthetic\u0000key", "synthetic\u007fkey", "synthetic\u0085key", " synthetic-event-key", "synthetic-event-key "]) {
    assert.throws(() => workerConfiguration({ ...production, INNGEST_EVENT_KEY: value }), /INNGEST_EVENT_KEY/);
    const report = workerReadiness({ ...production, INNGEST_EVENT_KEY: value });
    assert.equal(report.status, "not-ready");
    assert.deepEqual(JSON.parse(JSON.stringify(report.issues)), [{ code: "CONFIGURATION_INVALID", variable: "INNGEST_EVENT_KEY" }]);
    assert.ok(!JSON.stringify(report).includes(JSON.stringify(value).slice(1, -1)));
  }
  for (const value of ["synthetic-event-key", "synthetic_key-123", "synthetic.key"]) assert.equal(workerConfiguration({ ...production, INNGEST_EVENT_KEY: value }).readiness.status, "ready");
});

test("database readiness rejects all encoded hosts and malformed hostname escapes", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  const { workerReadiness } = loadModule("worker/readiness.ts");
  for (const host of ["%70laceholder-url", "%GG", "host%20name", "host%2Fpath", "%6Cocalhost"]) {
    const value = `postgresql://worker:synthetic-password@${host}/jobs`;
    assert.throws(() => workerConfiguration({ ...production, DATABASE_URL: value }), /DATABASE_URL/);
    const report = workerReadiness({ ...production, DATABASE_URL: value });
    assert.equal(report.status, "not-ready");
    assert.deepEqual(JSON.parse(JSON.stringify(report.issues)), [{ code: "CONFIGURATION_INVALID", variable: "DATABASE_URL" }]);
    assert.ok(!JSON.stringify(report).includes(host));
    assert.ok(!JSON.stringify(report).includes("synthetic-password"));
  }
  for (const host of ["localhost", "[::1]"]) assert.equal(workerConfiguration({ ...production, DATABASE_URL: `postgresql://worker:synthetic-password@${host}/jobs` }).readiness.status, "ready");
});

test("readiness is a pure sanitized configuration report with optional provider advisories", () => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  const { readiness } = workerConfiguration(production);
  assert.equal(readiness?.status, "ready");
  assert.equal(readiness.scope, "configuration-only");
  assert.equal(readiness.connectivity, "not-checked");
  assert.equal(readiness.registration, "not-checked");
  assert.deepEqual(JSON.parse(JSON.stringify(readiness.issues)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(readiness.advisories)), [
    { code: "PROVIDER_NOT_CONFIGURED", variables: ["APIXU_API_KEY"] },
    { code: "PROVIDER_NOT_CONFIGURED", variables: ["STEEL_API_KEY"] },
    { code: "PROVIDER_NOT_CONFIGURED", variables: ["COMPOSIO_API_KEY"] },
    { code: "PROVIDER_NOT_CONFIGURED", variables: ["AI_SERVICE_URL"] },
    { code: "PROVIDER_NOT_CONFIGURED", variables: ["AEVLO_AI_TOKEN"] },
  ]);
  const configured = workerConfiguration({ ...production, APIXU_API_KEY: "agent-private-marker", STEEL_API_KEY: "steel-private-marker", COMPOSIO_API_KEY: "composio-private-marker",
    AI_SERVICE_URL: "https://ai.example.test", AEVLO_AI_TOKEN: "internal-private-marker".repeat(2) }).readiness;
  assert.deepEqual(JSON.parse(JSON.stringify(configured.advisories)), []);
  for (const value of [production.INNGEST_SIGNING_KEY, production.INNGEST_EVENT_KEY, production.DATABASE_URL]) assert.ok(!JSON.stringify(readiness).includes(value));
  for (const marker of ["agent-private-marker", "steel-private-marker", "composio-private-marker", "internal-private-marker", "ai.example.test"]) assert.ok(!JSON.stringify(configured).includes(marker));
});

test("model readiness checks the APIXU key and Responses mode without disclosing values", () => {
  const { workerReadiness } = loadModule("worker/readiness.ts");
  const required = { ...production, STEEL_API_KEY: "steel", COMPOSIO_API_KEY: "composio",
    AI_SERVICE_URL: "https://ai.example.test", AEVLO_AI_TOKEN: "x".repeat(32) };
  for (const [values, expected] of [
    [{ APIXU_API_KEY: " secret-model-key " }, []],
    [{ APIXU_API_KEY: " " }, ["APIXU_API_KEY"]],
    [{ AGENT_API_KEY: "secret-model-key", NEW_API_KEY: "secret-model-key" }, ["APIXU_API_KEY"]],
  ]) {
    const report = workerReadiness({ ...required, ...values });
    assert.equal(report.status, "ready");
    assert.deepEqual(JSON.parse(JSON.stringify(report.advisories)), expected.length ? [{ code: "PROVIDER_NOT_CONFIGURED", variables: expected }] : []);
    assert.doesNotMatch(JSON.stringify(report), /secret-model-key/);
  }
  const invalid = workerReadiness({ ...required, APIXU_API_KEY: "private-invalid", AGENT_MODEL_API: "chat_completions" });
  assert.deepEqual(JSON.parse(JSON.stringify(invalid.advisories)), [
    { code: "PROVIDER_CONFIGURATION_INVALID", variables: ["AGENT_MODEL_API"] },
  ]);
  assert.doesNotMatch(JSON.stringify(invalid), /private-invalid|chat_completions/);
});

async function fixture(t, options = {}) {
  const { createWorkerServer } = loadModule("worker/server.ts");
  const worker = createWorkerServer(options);
  worker.server.listen(0, "127.0.0.1");
  await once(worker.server, "listening");
  t.after(() => worker.shutdown());
  return { ...worker, url: `http://127.0.0.1:${worker.server.address().port}` };
}

test("disabled readiness returns 503 while retaining the exact liveness response", async (t) => {
  const worker = await fixture(t);
  const ready = await fetch(`${worker.url}/ready`);
  assert.equal(ready.status, 503);
  assert.equal(ready.headers.get("cache-control"), "no-store");
  const body = await ready.json();
  assert.equal(body.status, "not-ready");
  assert.deepEqual(body.issues, [{ code: "JOBS_DISABLED" }]);
  const health = await fetch(`${worker.url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "aevlo-worker", jobsEnabled: false });
  const head = await fetch(`${worker.url}/ready`, { method: "HEAD" });
  assert.equal(head.status, 503);
  assert.equal(await head.text(), "");
});

test("configured readiness permits GET and HEAD without registration, provider calls, or database connections", async (t) => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  const worker = await fixture(t, { ...workerConfiguration(production), inngestHandler: () => assert.fail("Readiness cannot invoke registration or execution") });
  const ready = await fetch(`${worker.url}/ready?probe=1`);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).status, "ready");
  const head = await fetch(`${worker.url}/ready`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    const response = await fetch(`${worker.url}/ready`, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, HEAD");
  }
  assert.equal((await fetch(`${worker.url}/ready/other`)).status, 404);
  assert.deepEqual(await (await fetch(`${worker.url}/health`)).json(), { status: "ok", service: "aevlo-worker", jobsEnabled: true });
});

test("an enabled HTTP worker without validated configuration cannot claim readiness", async (t) => {
  const worker = await fixture(t, { jobsEnabled: true, inngestHandler: () => assert.fail("Readiness cannot invoke Inngest") });
  const response = await fetch(`${worker.url}/ready`);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "not-ready");
});

test("a supplied ready report cannot override disabled job mode", async (t) => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  const worker = await fixture(t, { jobsEnabled: false, readiness: workerConfiguration(production).readiness });
  const response = await fetch(`${worker.url}/ready`);
  assert.equal(response.status, 503);
  const report = await response.json();
  assert.equal(report.status, "not-ready");
  assert.equal(report.jobsEnabled, false);
});

test("pure readiness enforces the same exact sole-owner value as startup", () => {
  const { workerReadiness } = loadModule("worker/readiness.ts");
  const report = workerReadiness({ ...production, AEVLO_INNGEST_OWNER: " worker " });
  assert.equal(report.status, "not-ready");
  assert.deepEqual(JSON.parse(JSON.stringify(report.issues)), [{ code: "CONFIGURATION_INVALID", variable: "AEVLO_INNGEST_OWNER" }]);
});

test("readiness switches to a sanitized 503 when shutdown starts with accepted work in flight", async (t) => {
  const { workerConfiguration } = loadModule("worker/config.ts");
  let entered; let release;
  const active = new Promise((done) => { entered = done; });
  const worker = await fixture(t, { ...workerConfiguration(production), shutdownTimeoutMs: 2_000, inngestHandler: async (_req, res) => {
    entered(); await new Promise((done) => { release = done; }); res.end("completed");
  } });
  const socket = connect(worker.server.address().port, "127.0.0.1");
  let output = "";
  socket.on("data", (chunk) => { output += chunk; });
  const ended = once(socket, "close");
  await once(socket, "connect");
  socket.write("POST /api/inngest HTTP/1.1\r\nHost: worker.invalid\r\nContent-Length: 2\r\n\r\n{}");
  await active;
  const closing = worker.shutdown();
  const parsed = once(worker.server, "request");
  socket.write("GET /ready HTTP/1.1\r\nHost: worker.invalid\r\nConnection: close\r\n\r\n");
  await parsed;
  release();
  await closing; await ended;
  assert.match(output, /HTTP\/1\.1 503/);
  assert.match(output, /"status":"not-ready"/);
  assert.match(output, /"code":"WORKER_SHUTTING_DOWN"/);
  assert.ok(!output.includes("synthetic-password"));
});

test("the real entrypoint validates core configuration before loading registration dependencies", { timeout: 30_000 }, async (t) => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const directory = resolve(root, "build", "worker-readiness-test");
  await mkdir(directory, { recursive: true });
  const outfile = resolve(directory, "index.mjs");
  // Replace only the service boundary. If it loads, this test fails immediately
  // instead of allowing registration to import a real database or provider.
  await build({ absWorkingDir: root, entryPoints: ["worker/index.ts"], outfile,
    bundle: true, format: "esm", platform: "node", packages: "external", logLevel: "silent",
    plugins: [{ name: "poison-registration-dependencies", setup(builder) {
      builder.onResolve({ filter: /^\.\/registration$/ }, () => ({ path: "fixture", namespace: "worker-fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "worker-fixture" }, () => ({ loader: "ts", contents: `
        throw new Error("REGISTRATION_DEPENDENCY_LOADED");
        export const options = {};
        export async function closeResources() {}
      ` }));
    } }],
  });
  const environment = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));

  for (const { variable, value, description } of [
    { variable: "DATABASE_URL", description: "absent DATABASE_URL" },
    { variable: "INNGEST_EVENT_KEY", description: "absent INNGEST_EVENT_KEY" },
    { variable: "INNGEST_SIGNING_KEY", value: "your_inngest_signing_key_here", description: "scaffold signing key" },
  ]) {
    await t.test(`production rejects ${description} before registration import`, async (t) => {
      const env = { ...environment, ...production };
      if (value === undefined) delete env[variable]; else env[variable] = value;
      const child = spawn(process.execPath, [outfile], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      t.after(() => child.kill("SIGTERM"));
      let output = ""; let errors = "";
      child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { errors += chunk; });
      const [code] = await once(child, "exit");
      assert.equal(code, 1);
      assert.equal(output, "");
      assert.ok(errors.includes(variable));
      assert.ok(!errors.includes("REGISTRATION_DEPENDENCY_LOADED"));
      assert.ok(!errors.includes("synthetic-password"));
    });
  }

  await t.test("disabled entrypoint starts with zero credentials and never loads registration dependencies", async (t) => {
    const portServer = createServer(); portServer.listen(0, "127.0.0.1");
    await once(portServer, "listening"); const port = portServer.address().port;
    await new Promise((done) => portServer.close(done));
    const child = spawn(process.execPath, [outfile], { cwd: root,
      env: { ...environment, HOST: "127.0.0.1", PORT: String(port), AEVLO_WORKER_JOBS_ENABLED: "0" },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    const exited = once(child, "exit");
    t.after(async () => { child.kill("SIGTERM"); await exited; });
    let output = ""; let errors = "";
    child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { errors += chunk; });
    await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`Worker startup timed out: ${errors}`)), 10_000);
      child.stdout.on("data", () => { if (output.includes('"jobsEnabled":false')) { clearTimeout(timer); done(); } });
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error(`Worker exited before startup: ${errors}`)); });
    });
    const url = `http://127.0.0.1:${port}`;
    assert.deepEqual(await (await fetch(`${url}/health`)).json(), { status: "ok", service: "aevlo-worker", jobsEnabled: false });
    const ready = await fetch(`${url}/ready`);
    assert.equal(ready.status, 503);
    assert.deepEqual((await ready.json()).issues, [{ code: "JOBS_DISABLED" }]);
    for (const method of ["GET", "POST", "PUT"]) assert.equal((await fetch(`${url}/api/inngest`, { method })).status, 503);
    assert.equal(errors, "");
  });
});
