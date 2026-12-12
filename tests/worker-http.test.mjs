import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { Inngest } from "inngest";
import { serve } from "inngest/node";
import { loadModule } from "./helpers/load-ts-module.mjs";

async function fixture(t, options = {}) {
  const { createWorkerServer } = loadModule("worker/server.ts");
  const worker = createWorkerServer(options);
  worker.server.listen(0, "127.0.0.1");
  await once(worker.server, "listening");
  const address = worker.server.address();
  const url = `http://127.0.0.1:${address.port}`;
  t.after(() => worker.shutdown());
  return { ...worker, url };
}

test("a no-jobs worker exposes health without accepting Inngest registration or execution", async (t) => {
  const worker = await fixture(t, { jobsEnabled: false });
  const health = await fetch(`${worker.url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "aevlo-worker", jobsEnabled: false });
  for (const method of ["GET", "POST", "PUT"]) {
    assert.equal((await fetch(`${worker.url}/api/inngest`, { method })).status, 503);
  }
  assert.equal((await fetch(`${worker.url}/other`)).status, 404);
  assert.equal((await fetch(`${worker.url}/health`, { method: "POST" })).status, 405);
});

test("the worker delegates exact Inngest paths and preserves signed request bytes", async (t) => {
  const received = [];
  const worker = await fixture(t, { jobsEnabled: true, inngestHandler: async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ url: req.url, method: req.method, signature: req.headers["x-inngest-signature"], body: Buffer.concat(chunks).toString() });
    res.writeHead(202); res.end("accepted");
  } });
  const body = '{ "event": "fixture", "value": "é" }';
  assert.equal((await fetch(`${worker.url}/api/inngest?fnId=fixture`, { method: "POST", headers: { "x-inngest-signature": "fixture-signature" }, body })).status, 202);
  assert.deepEqual(received, [{ url: "/api/inngest?fnId=fixture", method: "POST", signature: "fixture-signature", body }]);
  assert.equal((await fetch(`${worker.url}/api/inngest/other`)).status, 404);
  assert.equal((await fetch(`${worker.url}/api/inngest`, { method: "DELETE" })).status, 405);
  assert.equal(received.length, 1);
});

test("oversized fixed and streamed bodies are rejected before the adapter runs", async (t) => {
  const worker = await fixture(t, { jobsEnabled: true, bodyLimitBytes: 8, inngestHandler: () => assert.fail("An oversized body cannot reach the adapter.") });
  assert.equal((await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "123456789" })).status, 413);
  const response = await new Promise((resolve, reject) => {
    const req = request(`${worker.url}/api/inngest`, { method: "POST" }, (res) => { res.resume(); resolve(res); });
    req.on("error", reject); req.write("12345"); req.end("6789");
  });
  assert.equal(response.statusCode, 413);
});

test("slow request bodies expire before the adapter runs", async (t) => {
  const worker = await fixture(t, { jobsEnabled: true, bodyTimeoutMs: 25, inngestHandler: () => assert.fail("An incomplete body cannot reach the adapter.") });
  const status = await new Promise((resolve, reject) => {
    const req = request(`${worker.url}/api/inngest`, { method: "POST", headers: { "content-length": "10" } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject); req.write("1");
  });
  assert.equal(status, 408);
});

test("adapter errors return a bounded sanitized response and leave health available", async (t) => {
  const errors = [];
  const worker = await fixture(t, { jobsEnabled: true, reportError: (error) => errors.push(error), inngestHandler: async () => { throw new Error("private credential detail"); } });
  const response = await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" });
  assert.equal(response.status, 500);
  assert.ok(!(await response.text()).includes("private credential"));
  assert.equal(errors.length, 1);
  assert.equal((await fetch(`${worker.url}/health`)).status, 200);
});

test("a hanging adapter receives a bounded request deadline", async (t) => {
  const worker = await fixture(t, { jobsEnabled: true, requestTimeoutMs: 30, shutdownTimeoutMs: 30, inngestHandler: () => new Promise(() => {}) });
  assert.equal((await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" })).status, 504);
});

test("the installed Node adapter rejects unsigned execution in cloud mode", async (t) => {
  const worker = await fixture(t, { jobsEnabled: true, inngestHandler: serve({
    client: new Inngest({ id: "worker-local-signature-fixture", isDev: false }),
    functions: [], signingKey: `signkey-test-${"0".repeat(64)}`, logLevel: "silent",
  }) });
  const response = await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" });
  assert.equal(response.status, 401);
});

test("shutdown drains accepted work then closes resources once", async (t) => {
  let release; let started; let closed = 0;
  const entered = new Promise((resolve) => { started = resolve; });
  const worker = await fixture(t, { jobsEnabled: true, shutdownTimeoutMs: 2_000, onShutdown: async () => { closed++; }, inngestHandler: async (_req, res) => {
    started(); await new Promise((resolve) => { release = resolve; }); res.end("completed");
  } });
  const response = fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" });
  await entered;
  const closing = worker.shutdown();
  release();
  assert.equal(await (await response).text(), "completed");
  await Promise.race([closing, new Promise((_, reject) => setTimeout(() => reject(new Error("Completed work must drain without waiting for the forced-shutdown deadline.")), 500))]);
  await worker.shutdown();
  assert.equal(closed, 1);
  assert.equal(worker.server.listening, false);
});

test("shutdown force closes hung requests within its deadline", async (t) => {
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const worker = await fixture(t, { jobsEnabled: true, shutdownTimeoutMs: 30, onShutdown: () => new Promise(() => {}), inngestHandler: () => { started(); return new Promise(() => {}); } });
  const response = fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" }).catch(() => null);
  await entered;
  const before = Date.now();
  await worker.shutdown();
  assert.ok(Date.now() - before < 500);
  await response;
  assert.equal(worker.server.listening, false);
});

test("shutdown bounds resource cleanup after execution drains", async (t) => {
  let started = false;
  const worker = await fixture(t, { shutdownTimeoutMs: 40, onShutdown: () => { started = true; return new Promise(() => {}); } });
  const before = Date.now(); await worker.shutdown();
  assert.equal(started, true);
  assert.ok(Date.now() - before >= 30);
  assert.ok(Date.now() - before < 500);
});

test("shutdown waits for active execution after an HTTP deadline before closing resources", async (t) => {
  let release; let closed = 0; let finished = false;
  const worker = await fixture(t, { jobsEnabled: true, requestTimeoutMs: 25, shutdownTimeoutMs: 2_000,
    onShutdown: async () => { assert.equal(finished, true); closed++; },
    inngestHandler: async () => { await new Promise((done) => { release = done; }); finished = true; },
  });
  assert.equal((await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" })).status, 504);
  const closing = worker.shutdown();
  const prematurelyDrained = await Promise.race([closing.then(() => true), new Promise((done) => setTimeout(() => done(false), 30))]);
  release(); await closing;
  assert.equal(prematurelyDrained, false);
  assert.equal(closed, 1);
});

test("shutdown waits for active execution after a client disconnect", async (t) => {
  let release; let entered; let closed = 0;
  const started = new Promise((done) => { entered = done; });
  const worker = await fixture(t, { jobsEnabled: true, shutdownTimeoutMs: 2_000, onShutdown: async () => { closed++; },
    inngestHandler: async () => { entered(); await new Promise((done) => { release = done; }); },
  });
  const req = request(`${worker.url}/api/inngest`, { method: "POST" });
  req.on("error", () => {}); req.end("{}"); await started;
  const disconnected = new Promise((done) => req.once("close", done)); req.destroy(); await disconnected;
  const closing = worker.shutdown();
  const prematurelyDrained = await Promise.race([closing.then(() => true), new Promise((done) => setTimeout(() => done(false), 30))]);
  release(); await closing;
  assert.equal(prematurelyDrained, false);
  assert.equal(closed, 1);
});

test("shutdown does not close resources for unresolved execution and still respects its deadline", async (t) => {
  let closed = 0;
  const worker = await fixture(t, { jobsEnabled: true, requestTimeoutMs: 20, shutdownTimeoutMs: 40,
    onShutdown: async () => { closed++; }, inngestHandler: () => new Promise(() => {}),
  });
  assert.equal((await fetch(`${worker.url}/api/inngest`, { method: "POST", body: "{}" })).status, 504);
  const before = Date.now(); await worker.shutdown();
  assert.ok(Date.now() - before >= 30);
  assert.ok(Date.now() - before < 500);
  assert.equal(closed, 0);
});
