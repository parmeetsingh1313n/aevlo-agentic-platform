import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
// No app preloader, .env reader, credentials, or inherited service configuration.
const environment = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));

async function availablePort() {
  const server = createServer(); server.listen(0, "127.0.0.1");
  await once(server, "listening"); const port = server.address().port;
  await new Promise((resolve) => server.close(resolve)); return port;
}

test("the standalone bundle starts with jobs disabled and serves health in a clean environment", { timeout: 60_000 }, async (t) => {
  const built = await promisify(execFile)(process.execPath, ["scripts/build-worker.mjs"], { cwd: root, env: environment, timeout: 40_000 });
  assert.equal(built.stderr, "");
  const port = await availablePort();
  const child = spawn(process.execPath, ["build/worker/index.mjs"], { cwd: root, env: {
    ...environment, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port), AEVLO_WORKER_JOBS_ENABLED: "0",
  }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => { child.kill("SIGTERM"); await exited; });
  let errors = ""; child.stderr.on("data", (chunk) => { errors += chunk; });
  await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`Worker startup timed out: ${errors}`)), 10_000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("\n")) {
        clearTimeout(timer);
        try { assert.equal(JSON.parse(output.trim()).jobsEnabled, false); resolve(); } catch (error) { reject(error); }
      }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", () => { clearTimeout(timer); reject(new Error(`Worker exited before startup: ${errors}`)); });
  });
  const url = `http://127.0.0.1:${port}`;
  const health = await fetch(`${url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "aevlo-worker", jobsEnabled: false });
  for (const method of ["GET", "POST", "PUT"]) assert.equal((await fetch(`${url}/api/inngest`, { method })).status, 503);
  assert.equal(errors, "");
});
