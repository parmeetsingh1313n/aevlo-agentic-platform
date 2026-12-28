import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createBrowserHandlers } = loadModule("lib/browser-api.ts");
const { BROWSER_IDLE_SECONDS, BrowserRuntimeError } = loadModule("lib/browser-types.ts");
const { parseBrowserSession } = loadModule("lib/browser-client.ts");
const agentId = "ab111111-1111-4111-8111-111111111111";
const ownerEmail = "owner@example.test";
const browser = { provider: "playwright", status: "running", sessionId: "owned-browser", viewerUrl: null,
  startedAt: "2026-12-02T06:00:00Z", lastActivityAt: "2026-12-02T06:01:00Z", idleTimeoutSeconds: BROWSER_IDLE_SECONDS,
  message: "Ready", capabilities: ["browser"] };
const bodies = { POST: { agentId, provider: "playwright" }, PATCH: { agentId, provider: "playwright", action: "close" },
  ACTION: { agentId, provider: "playwright", action: { type: "open_url", url: "https://example.com/" } } };
function request(method = "GET", body = bodies[method], options = {}) {
  const { url = `https://workspace.test/api/agent/browser?agentId=${agentId}&provider=playwright`, headers = {}, rawBody, ...init } = options;
  return new Request(url, { method: method === "ACTION" ? "POST" : method, ...(method === "GET" ? {} : {
    headers: { "content-type": "application/json", origin: "https://workspace.test", ...headers }, body: rawBody ?? JSON.stringify(body),
  }), ...init });
}
function fixture(overrides = {}) {
  const calls = [];
  const operation = name => async (...args) => { calls.push([name, ...args]); return { ...browser, provider: args[2] }; };
  const handlers = createBrowserHandlers({ getSession: async () => ({ user: { email: " OWNER@EXAMPLE.TEST " } }),
    getAgent: async (...args) => { calls.push(["agent", ...args]); return { agentId }; },
    inspect: operation("inspect"), start: operation("start"), reconnect: operation("reconnect"), close: operation("close"), reset: operation("reset"), heartbeat: operation("heartbeat"),
    preview: async (...args) => { calls.push(["preview", ...args]); return new Uint8Array([255, 216, 255, 217]); },
    navigate: async (...args) => { calls.push(["navigate", ...args]); return { type: "open_url", message: "Opened", session: browser, url: args[3] }; }, ...overrides });
  return { handlers, calls };
}
const operations = calls => calls.filter(([name]) => name !== "agent");

test("the browser address bar forwards the displayed session as a navigation precondition", async () => {
  const f = fixture();
  const navigate = expectedSessionId => f.handlers.ACTION(request("ACTION", { ...bodies.ACTION, expectedSessionId }));
  for (const id of [null, "", {}, "a".repeat(129)]) assert.equal((await navigate(id)).status, 400);
  assert.equal((await navigate(browser.sessionId)).status, 200);
  assert.equal(operations(f.calls).length, 1);
  assert.equal(operations(f.calls)[0].at(-1), browser.sessionId);
});

for (const provider of ["playwright", "steel"]) {
  test(`${provider} close and reset validate the displayed session and only reset accepts explicit absence`, async () => {
    const f = fixture();
    const patch = (action, expectedSessionId) => f.handlers.PATCH(request("PATCH", {
      agentId, provider, action, expectedSessionId, ...(action === "reset" ? { confirmReset: true } : {}),
    }));
    for (const action of ["close", "reset"]) {
      for (const id of ["", "wrong session", {}, 1, "a".repeat(129)]) assert.equal((await patch(action, id)).status, 400);
    }
    assert.equal((await patch("close", null)).status, 400);
    for (const action of ["reconnect", "heartbeat"]) {
      for (const id of [null, browser.sessionId]) assert.equal((await patch(action, id)).status, 400);
    }
    assert.deepEqual(f.calls, []);
    for (const [action, id] of [["close", browser.sessionId], ["reset", browser.sessionId], ["reset", null], ["reset", undefined]]) {
      assert.equal((await patch(action, id)).status, 200);
      const call = f.calls.at(-1);
      assert.deepEqual(call.slice(0, 4), [action, ownerEmail, agentId, provider]);
      assert.equal(call[5], id);
    }
  });
}

test("browser summaries require one owned agent and never accept caller-supplied summary data", async () => {
  const get = (query = `agentId=${agentId}`) => request("GET", undefined, { url: `https://workspace.test/api/agent/browser/summaries?${query}` });
  const example = { id: "summary", sessionId: "owned-browser", provider: "playwright", summary: "Result" };
  const f = fixture({ summaries: async (...args) => { f.calls.push(["summaries", ...args]); return [example]; } });
  const response = await f.handlers.SUMMARIES(get());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { summaries: [example] });
  assert.deepEqual(f.calls, [["agent", ownerEmail, agentId], ["summaries", ownerEmail, agentId]]);
  for (const query of ["", "agentId=bad", `agentId=${agentId}&summary=forged`, `agentId=${agentId}&agentId=${agentId}`]) {
    assert.equal((await f.handlers.SUMMARIES(get(query))).status, 400);
  }
  assert.equal((await fixture({ getSession: async () => null }).handlers.SUMMARIES(get())).status, 401);
  assert.equal((await fixture({ getAgent: async () => null }).handlers.SUMMARIES(get())).status, 404);
  assert.equal(f.calls.length, 2);
});

test("browser client accepts the shared ten-minute idle limit and rejects invalid limits", () => {
  assert.equal(BROWSER_IDLE_SECONDS, 600);
  for (const provider of ["playwright", "steel"]) {
    assert.equal(parseBrowserSession({ ...browser, provider })?.idleTimeoutSeconds, 600);
    for (const idleTimeoutSeconds of [120, 0, -1, "600", undefined]) assert.equal(parseBrowserSession({ ...browser, provider, idleTimeoutSeconds }), null);
  }
});

test("browser client validates paired terminal closure metadata and preserves legacy sessions", () => {
  const closed = { ...browser, status: "stopped", sessionId: null, closedSessionId: "owned-browser", closeReason: "inactivity" };
  assert.equal(parseBrowserSession(browser)?.status, "running");
  for (const closeReason of ["inactivity", "timeout", "closed", "unknown"]) assert.equal(parseBrowserSession({ ...closed, closeReason })?.closeReason, closeReason);
  assert.equal(parseBrowserSession({ ...closed, status: "expired" })?.closedSessionId, "owned-browser");
  for (const extra of [{ closedSessionId: undefined }, { closeReason: undefined }, { closedSessionId: "" }, { closedSessionId: "x".repeat(129) },
    { closedSessionId: 10 }, { closeReason: "guessed-idle" }, { status: "running" }, { status: "error" }, { sessionId: "new-session" }]) {
    assert.equal(parseBrowserSession({ ...closed, ...extra }), null);
  }
});

test("browser API authenticates before input, origin, agent lookup and provider access", async () => {
  for (const getSession of [async () => null, async () => ({ user: { email: " " } })]) {
    const f = fixture({ getSession });
    for (const method of ["GET", "POST", "PATCH", "ACTION"]) assert.equal((await f.handlers[method](request(method, undefined, { rawBody: "bad", headers: { origin: "https://foreign.test" } }))).status, 401);
    assert.equal((await f.handlers.PREVIEW(request())).status, 401);
    assert.deepEqual(f.calls, []);
  }
});

test("all browser methods use the normalized authenticated owner and selected owned agent/provider", async () => {
  for (const provider of ["playwright", "steel"]) for (const method of ["GET", "POST", "PATCH", "ACTION"]) {
    const f = fixture();
    const response = await f.handlers[method](request(method, { ...bodies[method], provider }, {
      url: `https://workspace.test/api/agent/browser?agentId=${agentId}&provider=${provider}` }));
    assert.equal(response.status, 200);
    assert.deepEqual(f.calls[0], ["agent", ownerEmail, agentId]);
    assert.deepEqual(operations(f.calls)[0].slice(1, 4), [ownerEmail, agentId, provider]);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  }
});

test("unowned agents deny every browser operation including previews and navigation", async () => {
  for (const getAgent of [async () => null, async () => ({ agentId: "22222222-2222-4222-8222-222222222222" })]) {
    const f = fixture({ getAgent });
    for (const method of ["GET", "POST", "PATCH", "ACTION"]) assert.equal((await f.handlers[method](request(method))).status, 404);
    assert.equal((await f.handlers.PREVIEW(request())).status, 404);
    assert.deepEqual(operations(f.calls), []);
  }
});

test("status and previews never start or renew browser sessions", async () => {
  const f = fixture(); await f.handlers.GET(request()); await f.handlers.PREVIEW(request("GET", undefined, {
    url: `https://workspace.test/api/agent/browser/preview?agentId=${agentId}&provider=playwright&frame=123` }));
  assert.deepEqual(operations(f.calls).map(([name]) => name), ["inspect", "preview"]);
  const empty = fixture({ preview: async () => null });
  assert.equal((await empty.handlers.PREVIEW(request())).status, 204);
  const large = fixture({ preview: async () => new Uint8Array(128 * 1024 + 1) });
  assert.equal((await large.handlers.PREVIEW(request())).status, 502);
});

test("browser mutations reject cross-origin, absent Origin and forwarded host forgery", async () => {
  for (const method of ["POST", "PATCH", "ACTION"]) for (const origin of ["https://foreign.test", "", "null", "https://workspace.test/path", "http://workspace.test", "https://workspace.test:444"]) {
    const f = fixture(); assert.equal((await f.handlers[method](request(method, bodies[method], { headers: { origin, "x-forwarded-host": "foreign.test" } }))).status, 403); assert.deepEqual(f.calls, []);
  }
});

test("PATCH accepts only exact string actions and reset needs explicit confirmation", async () => {
  for (const action of [undefined, "open_url", "pause", ["close"], ["reset"], { toString: "close" }, true, 123]) {
    const f = fixture(); assert.equal((await f.handlers.PATCH(request("PATCH", { agentId, provider: "playwright", action }))).status, 400); assert.deepEqual(f.calls, []);
  }
  for (const confirmReset of [undefined, false, "true", 1, {}]) {
    const f = fixture(); assert.equal((await f.handlers.PATCH(request("PATCH", { agentId, provider: "playwright", action: "reset", confirmReset }))).status, 400); assert.deepEqual(f.calls, []);
  }
  for (const action of ["reconnect", "close", "heartbeat", "reset"]) {
    const f = fixture(); assert.equal((await f.handlers.PATCH(request("PATCH", { agentId, provider: "playwright", action, ...(action === "reset" ? { confirmReset: true } : {}) }))).status, 200);
    assert.deepEqual(operations(f.calls).map(([name]) => name), [action]);
  }
});

test("request fields and query parameters cannot forge owner, session or provider identity", async () => {
  for (const method of ["POST", "PATCH", "ACTION"]) for (const extra of [{ userEmail: "foreign" }, { sessionId: "foreign" }, { viewerUrl: "https://foreign.test" }]) {
    const f = fixture(); assert.equal((await f.handlers[method](request(method, { ...bodies[method], ...extra }))).status, 400); assert.deepEqual(f.calls, []);
  }
  for (const query of [`agentId=${agentId}`, `agentId=${agentId}&provider=automatic`, `agentId=${agentId}&provider=playwright&provider=steel`,
    `agentId=${agentId}&provider=playwright&userEmail=foreign`, `agentId=${agentId}&provider=playwright&agentId=${agentId}`, "agentId=bad&provider=playwright"]) {
    const f = fixture(); assert.equal((await f.handlers.GET(request("GET", undefined, { url: `https://workspace.test/api/agent/browser?${query}` }))).status, 400); assert.deepEqual(f.calls, []);
  }
});

test("manual navigation exposes only open_url; arbitrary mouse, text, credentials and fields are rejected", async () => {
  for (const action of [{ type: "click", x: 10, y: 10 }, { type: "type_text", text: "secret" }, { type: "open_url", url: "https://example.com", owner: "foreign" },
    { type: "open_url", url: 123 }, null, [], "open_url"]) {
    const f = fixture(); assert.equal((await f.handlers.ACTION(request("ACTION", { agentId, provider: "playwright", action }))).status, 400); assert.deepEqual(f.calls, []);
  }
});

test("browser JSON body validates shape, content type and bounded actual bytes", async () => {
  for (const rawBody of ["", "{", "null", "[]", "true", '"agent"', "1"]) {
    const f = fixture(); assert.equal((await f.handlers.POST(request("POST", undefined, { rawBody }))).status, 400); assert.deepEqual(f.calls, []);
  }
  for (const contentType of ["text/plain", "application/jsonp", ""]) {
    const f = fixture(); assert.equal((await f.handlers.POST(request("POST", undefined, { headers: { "content-type": contentType } }))).status, 415); assert.deepEqual(f.calls, []);
  }
  for (const extraHeaders of [{}, { "content-length": "1" }, { "content-length": "5000" }]) {
    const f = fixture(); assert.equal((await f.handlers.POST(request("POST", undefined, { rawBody: JSON.stringify({ ...bodies.POST, padding: "ðŸ˜€".repeat(1100) }), headers: extraHeaders }))).status, 413); assert.deepEqual(f.calls, []);
  }
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(3000)); controller.enqueue(new Uint8Array(1500)); }, cancel() { cancelled = true; } });
  const f = fixture(); assert.equal((await f.handlers.POST(new Request("https://workspace.test/api/agent/browser", { method: "POST", headers: { origin: "https://workspace.test", "content-type": "application/json" }, body: stream, duplex: "half" }))).status, 413);
  assert.equal(cancelled, true); assert.deepEqual(f.calls, []);
});

test("cancelled browser requests dispatch no provider work and private dependency errors stay private", async () => {
  const controller = new AbortController(); controller.abort(); const f = fixture();
  assert.equal((await f.handlers.POST(request("POST", bodies.POST, { signal: controller.signal }))).status, 499); assert.deepEqual(operations(f.calls), []);
  const known = fixture({ start: async () => { throw new BrowserRuntimeError("Configure the browser first.", 503, "BROWSER_NOT_CONFIGURED"); } });
  assert.equal((await known.handlers.POST(request("POST"))).status, 503);
  for (const dependency of ["getSession", "getAgent", "start", "preview", "navigate"]) {
    const f = fixture({ [dependency]: async () => { throw new Error("private-key signed-url database-password"); } });
    const response = dependency === "preview" ? await f.handlers.PREVIEW(request()) : dependency === "navigate" ? await f.handlers.ACTION(request("ACTION")) : await f.handlers.POST(request("POST"));
    assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("private-key"));
  }
});

test("Next browser routes share authenticated owned-agent handlers and explicit runtime limits", () => {
  const source = readFileSync("app/api/agent/browser/handlers.ts", "utf8");
  assert.match(source, /getServerSession\(authOptions\)/); assert.match(source, /getAgent:\s*getAgentForUser/);
  for (const path of ["app/api/agent/browser/route.ts", "app/api/agent/browser/preview/route.ts", "app/api/agent/browser/action/route.ts"]) assert.match(readFileSync(path, "utf8"), /runtime\s*=\s*"nodejs"/);
});
