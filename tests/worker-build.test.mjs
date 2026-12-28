import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test, { before } from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
// No app preloader, .env reader, credentials, or inherited service configuration.
const environment = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));

async function availablePort() {
  const server = createServer(); server.listen(0, "127.0.0.1");
  await once(server, "listening"); const port = server.address().port;
  await new Promise((resolve) => server.close(resolve)); return port;
}

before(async () => {
  if (process.env.AEVLO_TEST_CLOUD_IMAGE === "1") {
    // CI mounts just this test into the final image with networking disabled.
    // Exercise its packaged artifacts as shipped, with no developer dependencies.
    assert.ok(process.getuid() > 0);
    assert.equal(process.env.NODE_ENV, "production");
    assert.equal(process.env.BROWSER_LOCAL_ENABLED, "0");
    assert.equal(existsSync("/ms-playwright"), false);
    assert.equal(existsSync("/app/node_modules/esbuild"), false);
    return;
  }
  const built = await promisify(execFile)(process.execPath, ["scripts/build-worker.mjs"], { cwd: root, env: environment, timeout: 40_000 });
  assert.equal(built.stderr, "");
});

async function startWorker(t, settings) {
  const jobsEnabled = settings.AEVLO_WORKER_JOBS_ENABLED !== "0";
  const port = await availablePort();
  const child = spawn(process.execPath, ["build/worker/index.mjs"], { cwd: root, env: {
    ...environment, ...settings, BROWSER_LOCAL_ENABLED: "0", HOST: "127.0.0.1", PORT: String(port),
  }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => { child.kill("SIGTERM"); await exited; });
  let errors = ""; child.stderr.on("data", (chunk) => { errors += chunk; });
  await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`Worker startup timed out: ${errors}`)), 40_000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("\n")) {
        clearTimeout(timer);
        try { assert.equal(JSON.parse(output.split("\n", 1)[0]).jobsEnabled, jobsEnabled); resolve(); } catch (error) { reject(error); }
      }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", () => { clearTimeout(timer); reject(new Error(`Worker exited before startup: ${errors}`)); });
  });
  const url = `http://127.0.0.1:${port}`;
  const health = await fetch(`${url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "aevlo-worker", jobsEnabled });
  return { url, errors: () => errors };
}

test("the standalone bundle starts with jobs disabled and serves health in a clean environment", { timeout: 60_000 }, async (t) => {
  const { url, errors } = await startWorker(t, { NODE_ENV: "test", AEVLO_WORKER_JOBS_ENABLED: "0" });
  for (const method of ["GET", "POST", "PUT"]) assert.equal((await fetch(`${url}/api/inngest`, { method })).status, 503);
  assert.equal(errors(), "");
});

for (const [schedule, functions] of [["standard", 7], ["compact", 8]]) {
  test(`the enabled ${schedule} bundle exposes its cloud functions and rejects unsigned execution`, { timeout: 60_000 }, async (t) => {
    // Introspection is local. Never sync (PUT), send an event, or connect to a database.
    const signingKey = randomBytes(32).toString("hex");
    const { url } = await startWorker(t, {
      NODE_ENV: "production", AEVLO_WORKER_JOBS_ENABLED: "1", AEVLO_INNGEST_OWNER: "worker",
      ...(schedule === "compact" ? { AEVLO_WORKER_SCHEDULE: "compact" } : {}),
      DATABASE_URL: "postgresql://127.0.0.1:1/worker_test", INNGEST_BASE_URL: "http://127.0.0.1:1",
      INNGEST_SIGNING_KEY: `signkey-test-${signingKey}`, INNGEST_EVENT_KEY: "synthetic-worker-event-key",
    });
    const ready = await fetch(`${url}/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).status, "ready");
    const endpoint = `${url}/api/inngest`;
    // The installed SDK requires a signed GET in cloud mode. Its request body is empty.
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac("sha256", signingKey).update(timestamp).digest("hex");
    const response = await fetch(endpoint, { headers: { "x-inngest-signature": `t=${timestamp}&s=${signature}` } });
    assert.equal(response.status, 200);
    const info = await response.json();
    assert.equal(info.mode, "cloud");
    assert.equal(info.authentication_succeeded, true);
    assert.equal(info.has_event_key, true);
    assert.equal(info.has_signing_key, true);
    // Inngest registers an extra handler for each of the three onFailure callbacks.
    assert.equal(info.function_count, functions + 3);
    const unsigned = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(unsigned.status, 401);
  });
}
