import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const environment = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));

async function availablePort() {
  const server = createServer(); server.listen(0, "127.0.0.1");
  await once(server, "listening"); const port = server.address().port;
  await new Promise((done) => server.close(done)); return port;
}

test("enabled worker startup rejects unsigned execution when NODE_ENV is absent", { timeout: 30_000 }, async (t) => {
  const directory = resolve(root, "build", "worker-mode-test");
  await mkdir(directory, { recursive: true });
  const outfile = resolve(directory, "index.mjs");
  // Compile the actual entrypoint and shared client. Replace only registration
  // with a pure local fixture; never import real routines, DB, or credentials.
  await build({ absWorkingDir: root, entryPoints: ["worker/index.ts"], outfile,
    bundle: true, format: "esm", platform: "node", packages: "external", logLevel: "silent",
    plugins: [{ name: "local-worker-registration-fixture", setup(builder) {
      builder.onResolve({ filter: /^\.\/registration$/ }, () => ({ path: "fixture", namespace: "worker-fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "worker-fixture" }, () => ({ resolveDir: root, loader: "ts", contents: `
        import { inngest } from "./lib/inngest/client";
        const fn = inngest.createFunction({ id: "worker-mode-fixture" }, { event: "worker/fixture" }, async () => {
          console.log(JSON.stringify({ syntheticExecution: true })); return "local fixture executed";
        });
        export const options = { client: inngest, functions: [fn], signingKey: process.env.INNGEST_SIGNING_KEY, logLevel: "silent" };
        export async function closeResources() {}
      ` }));
    } }],
  });
  const port = await availablePort();
  const child = spawn(process.execPath, [outfile], { cwd: root, env: {
    ...environment, HOST: "127.0.0.1", PORT: String(port), AEVLO_INNGEST_OWNER: "worker", INNGEST_SIGNING_KEY: `signkey-test-${"0".repeat(64)}`,
    DATABASE_URL: "postgresql://worker:synthetic-password@127.0.0.1:5432/worker_fixture", INNGEST_EVENT_KEY: "synthetic-event-key",
  }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => { child.kill("SIGTERM"); await exited; });
  let output = ""; let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { errors += chunk; });
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`Worker startup timed out: ${errors}`)), 10_000);
    child.stdout.on("data", () => { if (output.includes('"jobsEnabled":true')) { clearTimeout(timer); done(); } });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", () => { clearTimeout(timer); reject(new Error(`Worker exited before startup: ${errors}`)); });
  });
  const event = { name: "worker/fixture", data: {} };
  const response = await fetch(`http://127.0.0.1:${port}/api/inngest?fnId=aevlo-worker-mode-fixture&stepId=step`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ event, events: [event], steps: {}, ctx: { run_id: "local-fixture", attempt: 0 } }),
  });
  assert.equal(response.status, 401);
  assert.ok(!output.includes('"syntheticExecution":true'));
  assert.equal(errors, "");
});
