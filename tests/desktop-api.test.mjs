import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createDesktopHandlers } = loadModule("lib/desktop-api.ts");
const { DesktopRuntimeError } = loadModule("lib/desktop-types.ts");
const agentId = "ab111111-1111-4111-8111-111111111111";
const ownerEmail = "owner@example.test";
const desktop = { provider: "e2b", status: "running", sessionId: "owned-sandbox", viewerUrl: "https://viewer.example.test/owned-stream",
  startedAt: "2026-12-01T06:00:00.000Z", lastActivityAt: "2026-12-01T06:01:00.000Z", idleTimeoutSeconds: 120,
  message: "Your desktop is ready.", capabilities: ["browser", "terminal", "files"] };
const mutationBodies = { POST: { agentId }, PATCH: { agentId, action: "pause" }, DELETE: { agentId, confirmReset: true } };
const methods = ["GET", "POST", "PATCH", "DELETE"];
function request(method = "GET", body = mutationBodies[method], options = {}) {
  const { url = `https://workspace.test/api/agent/desktop?agentId=${agentId}`, headers: extraHeaders = {}, rawBody, ...init } = options;
  return new Request(url, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json", origin: "https://workspace.test", ...extraHeaders },
    body: rawBody ?? JSON.stringify(body) }), ...init });
}
function fixture(overrides = {}) {
  const calls = [];
  const operation = (name) => async (...args) => { calls.push([name, ...args]); return { ...desktop, status: name === "pause" ? "paused" : name === "reset" ? "stopped" : desktop.status }; };
  const handlers = createDesktopHandlers({
    getSession: async () => ({ user: { email: " OWNER@EXAMPLE.TEST " } }),
    getAgent: async (...args) => { calls.push(["agent", ...args]); return { agentId }; },
    inspect: operation("inspect"), start: operation("start"), reconnect: operation("reconnect"), pause: operation("pause"), reset: operation("reset"), heartbeat: operation("heartbeat"),
    capturePreview: async (...args) => { calls.push(["preview", ...args]); return new Uint8Array([255, 216, 255, 217]); },
    ...overrides,
  });
  return { handlers, calls };
}
function operations(calls) { return calls.filter(([name]) => name !== "agent"); }

test("desktop requests authenticate before parsing input, checking origin or contacting storage", async () => {
  for (const getSession of [async () => null, async () => ({ user: { email: "  " } })]) {
    const { handlers, calls } = fixture({ getSession });
    for (const method of methods) assert.equal((await handlers[method](request(method, undefined, { rawBody: "not-json", headers: { origin: "https://foreign.test" } }))).status, 401);
    assert.equal((await handlers.PREVIEW(request("GET"))).status, 401);
    assert.deepEqual(calls, []);
  }
});

test("all desktop operations validate the normalized owner and owned agent before contacting the provider", async () => {
  for (const method of methods) {
    const { handlers, calls } = fixture();
    const response = await handlers[method](request(method));
    assert.equal(response.status, 200);
    assert.deepEqual(calls[0], ["agent", ownerEmail, agentId]);
    assert.deepEqual(operations(calls)[0].slice(1, 3), [ownerEmail, agentId]);
    assert.equal(operations(calls)[0][3].aborted, false);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.ok((await response.json()).desktop);
  }
});

test("an unavailable or mismatched owned-agent lookup denies every method and the image preview", async () => {
  for (const getAgent of [async () => null, async () => ({ agentId: "22222222-2222-4222-8222-222222222222" })]) {
    const { handlers, calls } = fixture({ getAgent });
    for (const method of methods) assert.equal((await handlers[method](request(method))).status, 404);
    assert.equal((await handlers.PREVIEW(request("GET"))).status, 404);
    assert.deepEqual(operations(calls), []);
  }
});

test("GET only inspects existing state and never starts or renews the desktop", async () => {
  const { handlers, calls } = fixture({ inspect: async (...args) => { calls.push(["inspect", ...args]); return { ...desktop, status: "paused", viewerUrl: null }; } });
  const response = await handlers.GET(request());
  assert.equal((await response.json()).desktop.status, "paused");
  assert.deepEqual(operations(calls).map(([name]) => name), ["inspect"]);
});

test("POST and reconnect deliberately resume the saved desktop; pause and heartbeat select their own operations", async () => {
  for (const [method, body, operation] of [["POST", { agentId }, "start"], ["PATCH", { agentId, action: "reconnect" }, "reconnect"],
    ["PATCH", { agentId, action: "pause" }, "pause"], ["PATCH", { agentId, action: "heartbeat" }, "heartbeat"]]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers[method](request(method, body))).status, 200);
    assert.deepEqual(operations(calls).map(([name]) => name), [operation]);
  }
});

test("mutations require an exact same-origin Origin header and reject forwarded host overrides", async () => {
  for (const method of ["POST", "PATCH", "DELETE"]) {
    for (const origin of ["https://foreign.test", "null", "", "https://workspace.test/path", "http://workspace.test", "https://workspace.test:444"]) {
      const { handlers, calls } = fixture();
      const response = await handlers[method](request(method, mutationBodies[method], { headers: { origin, "x-forwarded-host": "foreign.test" } }));
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, "DESKTOP_ORIGIN_REJECTED");
      assert.deepEqual(calls, []);
    }
    const missing = fixture();
    const noOrigin = new Request("https://workspace.test/api/agent/desktop", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(mutationBodies[method]) });
    assert.equal((await missing.handlers[method](noOrigin)).status, 403);
    assert.deepEqual(missing.calls, []);
  }
});

test("reset needs explicit true confirmation and returns the runtime's resulting state", async () => {
  for (const confirmReset of [undefined, false, "true", 1, {}, []]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.DELETE(request("DELETE", { agentId, confirmReset }))).status, 400);
    assert.deepEqual(calls, []);
  }
  const { handlers, calls } = fixture();
  const response = await handlers.DELETE(request("DELETE"));
  assert.equal((await response.json()).desktop.status, "stopped");
  assert.deepEqual(operations(calls).map(([name]) => name), ["reset"]);
});

test("request fields cannot forge the owner, sandbox, stream URL or arbitrary computer action", async () => {
  for (const method of ["POST", "PATCH", "DELETE"]) {
    for (const extra of [{ userEmail: "other@example.test" }, { sandboxId: "foreign-sandbox" }, { viewerUrl: "https://foreign.test" }, { type: "open_url" }, { signal: {} }]) {
      const { handlers, calls } = fixture();
      assert.equal((await handlers[method](request(method, { ...mutationBodies[method], ...extra }))).status, 400);
      assert.deepEqual(calls, []);
    }
  }
  for (const action of [undefined, "open_url", "reset", ["pause"], { toString: "pause" }, true, 123]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.PATCH(request("PATCH", { agentId, action }))).status, 400);
    assert.deepEqual(calls, []);
  }
});

test("agent UUIDs are required and normalized consistently across requests", async () => {
  for (const id of [undefined, null, "", "not-a-uuid", "11111111-1111-0111-8111-111111111111", "../other", 12]) {
    const { handlers, calls } = fixture();
    for (const method of methods) {
      const req = method === "GET" ? request("GET", undefined, { url: `https://workspace.test/api/agent/desktop?agentId=${encodeURIComponent(id ?? "")}` }) : request(method, { ...mutationBodies[method], agentId: id });
      assert.equal((await handlers[method](req)).status, 400);
    }
    assert.deepEqual(calls, []);
  }
  const { handlers, calls } = fixture();
  const response = await handlers.POST(request("POST", { agentId: ` ${agentId.toUpperCase()} ` }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], ["agent", ownerEmail, agentId]);
});

test("inspect rejects missing, duplicate and foreign query fields", async () => {
  for (const query of ["", `agentId=${agentId}&agentId=${agentId}`, `agentId=${agentId}&userEmail=other`, `agentId=${agentId}&frame=1`, `agentId=${agentId}&action=resume`]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.GET(request("GET", undefined, { url: `https://workspace.test/api/agent/desktop?${query}` }))).status, 400);
    assert.deepEqual(calls, []);
  }
});

test("malformed JSON, primitive bodies, arrays and incompatible content types fail before ownership lookup", async () => {
  for (const rawBody of ["", "{", "null", "[]", "true", '"agent"', "1"]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.POST(request("POST", undefined, { rawBody }))).status, 400);
    assert.deepEqual(calls, []);
  }
  for (const contentType of ["text/plain", "application/x-www-form-urlencoded", "application/jsonp", ""]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.POST(request("POST", undefined, { headers: { "content-type": contentType } }))).status, 415);
    assert.deepEqual(calls, []);
  }
  const valid = fixture();
  assert.equal((await valid.handlers.POST(request("POST", undefined, { headers: { "content-type": "application/json; charset=utf-8" } }))).status, 200);
});

test("the 4 KiB body limit is enforced on actual bytes even when Content-Length is absent or forged", async () => {
  const rawBody = JSON.stringify({ agentId, padding: "😀".repeat(1100) });
  for (const extraHeaders of [{}, { "content-length": "1" }, { "content-length": "5000" }]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.POST(request("POST", undefined, { rawBody, headers: extraHeaders }))).status, 413);
    assert.deepEqual(calls, []);
  }
  for (const declared of ["invalid", "-1", "Infinity", "999999999999999999999999999999"]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.POST(request("POST", undefined, { headers: { "content-length": declared } }))).status, 400);
    assert.deepEqual(calls, []);
  }
});

test("streaming requests are bounded across multiple chunks and cancelled as soon as they exceed the limit", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(3000)); controller.enqueue(new Uint8Array(1500)); }, cancel() { cancelled = true; } });
  const req = new Request("https://workspace.test/api/agent/desktop", { method: "POST", headers: { origin: "https://workspace.test", "content-type": "application/json" }, body: stream, duplex: "half" });
  const { handlers, calls } = fixture();
  assert.equal((await handlers.POST(req)).status, 413);
  assert.equal(cancelled, true);
  assert.deepEqual(calls, []);
});

test("aborted requests do not invoke desktop mutations", async () => {
  const controller = new AbortController(); controller.abort();
  const { handlers, calls } = fixture();
  const response = await handlers.POST(request("POST", { agentId }, { signal: controller.signal }));
  assert.equal(response.status, 499);
  assert.deepEqual(operations(calls), []);
});

test("known runtime failures retain meaningful safe status; unknown provider and database errors remain private", async () => {
  const known = fixture({ start: async () => { throw new DesktopRuntimeError("Add your E2B key to enable desktops.", 503, "DESKTOP_NOT_CONFIGURED"); } });
  const response = await known.handlers.POST(request("POST"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "Add your E2B key to enable desktops.", code: "DESKTOP_NOT_CONFIGURED" });
  for (const dependency of ["getSession", "getAgent", "start", "inspect", "capturePreview"]) {
    const { handlers } = fixture({ [dependency]: async () => { throw new Error("private-api-key signed-viewer-url database-password"); } });
    const response = await (dependency === "capturePreview" ? handlers.PREVIEW(request()) : dependency === "inspect" ? handlers.GET(request()) : handlers.POST(request("POST")));
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes("private-api-key"));
  }
});

test("preview is an authenticated owned image read and does not resume, renew or otherwise mutate the desktop", async () => {
  const { handlers, calls } = fixture();
  const response = await handlers.PREVIEW(request("GET", undefined, { url: `https://workspace.test/api/agent/desktop/preview?agentId=${agentId}&frame=1796100000000` }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())), [255, 216, 255, 217]);
  assert.deepEqual(calls[0], ["agent", ownerEmail, agentId]);
  assert.deepEqual(operations(calls).map(([name]) => name), ["preview"]);
});

test("unavailable preview returns 204 without inventing a screenshot or starting a desktop", async () => {
  const { handlers, calls } = fixture({ capturePreview: async (...args) => { calls.push(["preview", ...args]); return null; } });
  const response = await handlers.PREVIEW(request());
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(operations(calls).map(([name]) => name), ["preview"]);
});

test("preview allows only one valid agent and an optional numeric frame cachebuster", async () => {
  for (const query of [`agentId=${agentId}&frame=a`, `agentId=${agentId}&frame=1&frame=2`, `agentId=${agentId}&userEmail=foreign`,
    `agentId=${agentId}&agentId=${agentId}`, `agentId=${agentId}&frame=123456789012345678901`]) {
    const { handlers, calls } = fixture();
    assert.equal((await handlers.PREVIEW(request("GET", undefined, { url: `https://workspace.test/api/agent/desktop/preview?${query}` }))).status, 400);
    assert.deepEqual(calls, []);
  }
});

test("Next routes use owned session and database checks rather than exposing arbitrary desktop action endpoints", () => {
  for (const path of ["app/api/agent/desktop/route.ts", "app/api/agent/desktop/preview/route.ts"]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /getServerSession\(authOptions\)/);
    assert.match(source, /getAgent:\s*getAgentForUser/);
    assert.match(source, /runtime\s*=\s*"nodejs"/);
    assert.doesNotMatch(source, /export const POST.*performDesktopAction/);
  }
});
