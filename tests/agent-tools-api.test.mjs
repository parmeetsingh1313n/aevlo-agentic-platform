import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createAgentToolsHandlers, agentConnectionCallbackUrl } = loadModule("lib/agent-tools-api.ts");
const id = "11111111-1111-4111-8111-111111111111";
const agent = { agentId: id, tools: ["github"], composioSessionId: "private-session" };
const catalog = [{ name: "GitHub", slug: "github", description: "Work with code", category: "Development", isActive: true }];
const disconnected = async () => [{ slug: "github", connected: false, status: "NOT_CONNECTED" }];
const req = (method = "GET", body = {}) => new Request("http://localhost/api/agent/tools?agentId=" + id, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId: id, slug: "github", ...body }) }) });
function fixture(overrides = {}) {
  const calls = [];
  const handlers = createAgentToolsHandlers({
    getSession: async () => ({ user: { email: " Owner@Example.test " } }),
    get: async (...args) => { calls.push(["get", ...args]); return agent; }, list: async () => catalog,
    update: async (...args) => { calls.push(["update", ...args]); return { ...agent, tools: [] }; }, configured: () => true,
    status: async (...args) => { calls.push(["status", ...args]); return [{ slug: "github", connected: true, status: "ACTIVE" }]; },
    connect: async (...args) => { calls.push(["connect", ...args]); return "https://backend.composio.dev/connect/fixture"; },
    disconnect: async (...args) => { calls.push(["disconnect", ...args]); return { connected: false, status: "NOT_CONNECTED" }; },
    callbackOrigin: () => undefined,
    allowLocalCallback: true,
    ...overrides,
  });
  return { handlers, calls };
}
test("tool routes authorize before reading bodies or accessing database/provider", async () => {
  const { handlers, calls } = fixture({ getSession: async () => null });
  for (const method of ["GET", "PUT", "POST", "DELETE"]) assert.equal((await handlers[method](req(method))).status, 401);
  assert.deepEqual(calls, []);
});
test("tool status projects catalog and verified state without private session/config fields", async () => {
  const { handlers, calls } = fixture();
  const response = await handlers.GET(req());
  const body = await response.json();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.tools[0].enabled, true); assert.equal(body.tools[0].connected, true);
  assert.deepEqual(calls[0], ["get", "owner@example.test", id]);
  assert.ok(!JSON.stringify(body).includes("private-session"));
});

test("contradictory or new provider states cannot show Connected while chat requires verification", async () => {
  for (const state of [
    { slug: "github", connected: true, status: "EXPIRED" },
    { slug: "github", connected: false, status: "ACTIVE" },
    { slug: "github", connected: true, status: "provider-new-status" },
  ]) {
    const { handlers } = fixture({ status: async () => [state] });
    const body = await (await handlers.GET(req())).json();
    assert.equal(body.tools[0].connected, false);
    assert.equal(body.tools[0].connectionStatus, "UNKNOWN");
    assert.equal(body.tools[0].enabled, true);
    assert.match(body.connectionError, /unavailable.*Refresh/);
  }
});
test("unknown owners never reach any provider or mutation", async () => {
  const { handlers, calls } = fixture({ get: async () => null });
  for (const method of ["GET", "PUT", "POST", "DELETE"]) assert.equal((await handlers[method](req(method, { enabled: true }))).status, 404);
  assert.deepEqual(calls, []);
});
test("tool updates require a catalog slug and boolean, ignoring forged session/owner", async () => {
  const { handlers, calls } = fixture();
  for (const body of [{ slug: "invented", enabled: true }, { enabled: "true" }]) assert.equal((await handlers.PUT(req("PUT", body))).status, 400);
  const response = await handlers.PUT(req("PUT", { enabled: false, userEmail: "attacker", composioSessionId: "forged" }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls.find((call) => call[0] === "update"), ["update", "owner@example.test", id, "github", false]);
});
test("connections require enabled toolkit and configured key; unsafe links never reach UI", async () => {
  for (const overrides of [{ get: async () => ({ ...agent, tools: [] }) }, { configured: () => false }]) {
    const { handlers, calls } = fixture(overrides);
    assert.ok((await handlers.POST(req("POST"))).status >= 400);
    assert.ok(!calls.some((call) => call[0] === "connect"));
  }
  for (const url of ["javascript:alert(1)", "http://example.test", "https://user:secret@example.test/"]) {
    const { handlers } = fixture({ status: disconnected, connect: async () => url });
    const response = await handlers.POST(req("POST"));
    assert.equal(response.status, 502);
    assert.ok(!(await response.text()).includes(url));
  }
});
test("provider status failures are honest and preserve editable tool catalog", async () => {
  const { handlers } = fixture({ status: async () => { throw new Error("private provider credential"); } });
  const body = await (await handlers.GET(req())).json();
  assert.equal(body.tools[0].connectionStatus, "UNKNOWN"); assert.equal(body.tools[0].connected, false);
  assert.match(body.connectionError, /unavailable/); assert.ok(!JSON.stringify(body).includes("credential"));
});

test("empty successful status responses leave enabled tools unknown and provide recovery", async () => {
  const { handlers } = fixture({ status: async () => [] });
  const response = await handlers.GET(req());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.configured, true);
  assert.equal(body.tools[0].enabled, true);
  assert.equal(body.tools[0].connected, false);
  assert.equal(body.tools[0].connectionStatus, "UNKNOWN");
  assert.match(body.connectionError, /unavailable.*Refresh/);
});

test("partial status responses preserve confirmed states while marking only missing enabled toolkits unknown", async () => {
  const extendedCatalog = [catalog[0], { ...catalog[0], name: "Slack", slug: "slack" }, { ...catalog[0], name: "Gmail", slug: "gmail" }, { ...catalog[0], name: "Notion", slug: "notion" }];
  const { handlers } = fixture({
    get: async () => ({ ...agent, tools: ["github", "slack", "gmail"] }),
    list: async () => extendedCatalog,
    status: async () => [{ slug: "github", connected: true, status: "ACTIVE" }, { slug: "gmail", connected: false, status: "NOT_CONNECTED" }],
  });
  const body = await (await handlers.GET(req())).json();
  assert.deepEqual(body.tools.map((tool) => [tool.slug, tool.enabled, tool.connected, tool.connectionStatus]), [
    ["github", true, true, "ACTIVE"],
    ["slack", true, false, "UNKNOWN"],
    ["gmail", true, false, "NOT_CONNECTED"],
    ["notion", false, false, "NOT_CONNECTED"],
  ]);
  assert.match(body.connectionError, /unavailable.*Refresh/);
});

test("duplicate status rows cannot resolve an enabled toolkit to the first reported connection state", async () => {
  for (const duplicate of [{ slug: "github", connected: false, status: "NOT_CONNECTED" }, { slug: "github", connected: true, status: "ACTIVE" }]) {
    const { handlers } = fixture({ status: async () => [{ slug: "github", connected: true, status: "ACTIVE" }, duplicate] });
    const body = await (await handlers.GET(req())).json();
    assert.equal(body.tools[0].connected, false);
    assert.equal(body.tools[0].connectionStatus, "UNKNOWN");
    assert.match(body.connectionError, /unavailable.*Refresh/);
  }
});

test("explicit confirmed disconnection stays confirmed and does not produce an unavailable-status warning", async () => {
  const { handlers } = fixture({ status: async () => [{ slug: "github", connected: false, status: "NOT_CONNECTED" }] });
  const body = await (await handlers.GET(req())).json();
  assert.equal(body.tools[0].connected, false);
  assert.equal(body.tools[0].connectionStatus, "NOT_CONNECTED");
  assert.equal(body.connectionError, "");
});

test("authorization returns to the owned agent using the server origin and ignores forged callback destinations", async () => {
  const { handlers, calls } = fixture({ status: disconnected, callbackOrigin: () => "https://workspace.example.test/auth/path" });
  const response = await handlers.POST(req("POST", { callbackUrl: "https://attacker.example.test/steal", accountId: "foreign-account" }));
  assert.equal(response.status, 200);
  const call = calls.find((entry) => entry[0] === "connect");
  assert.equal(call[2], "owner@example.test");
  assert.equal(call[3], "github");
  assert.ok(call[4] instanceof AbortSignal);
  assert.equal(call[5], `https://workspace.example.test/workspace/${id}?toolConnection=github`);
  assert.ok(!JSON.stringify(call).includes("attacker"));
  const body = await response.json();
  assert.deepEqual(body, { redirectUrl: "https://backend.composio.dev/connect/fixture" });
});

test("authorization callback origins reject request-host injection and unsafe configured URLs", () => {
  for (const [request, origin, allowLocal] of [
    ["https://attacker.example.test/request", undefined, true],
    ["https://workspace.example.test/request", undefined, false],
    ["http://localhost/request", "javascript:alert(1)", true],
    ["http://localhost/request", "https://user:secret@example.test", true],
    ["http://localhost/request", "http://workspace.example.test", true],
    ["http://localhost/request", "not-a-valid-url", true],
  ]) assert.throws(() => agentConnectionCallbackUrl(request, id, "github", origin, allowLocal));
  assert.equal(agentConnectionCallbackUrl("http://127.0.0.1:3000/request?evil=1", id, "github", undefined, true),
    `http://127.0.0.1:3000/workspace/${id}?toolConnection=github`);
});

test("invalid server callback configuration stops authorization before the provider is called", async () => {
  const { handlers, calls } = fixture({ status: disconnected, callbackOrigin: () => "not-a-valid-url" });
  const response = await handlers.POST(req("POST"));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /NEXTAUTH_URL/);
  assert.ok(!calls.some((call) => call[0] === "connect"));
});

test("Connect reuses provider-verified active accounts before requiring a consent callback", async () => {
  for (const status of ["ACTIVE", "NO_AUTH"]) {
    const { handlers, calls } = fixture({
      status: async (owned, email, signal) => {
        calls.push(["status", owned, email]);
        assert.equal(owned, agent);
        assert.equal(email, "owner@example.test");
        assert.ok(signal instanceof AbortSignal);
        return [{ slug: "github", connected: true, status }];
      },
      callbackOrigin: () => assert.fail("An existing connection needs no consent callback."),
      allowLocalCallback: false,
      connect: async () => assert.fail("An existing connection must not authorize again."),
    });
    const response = await handlers.POST(req("POST", { connected: true, connectionStatus: "forged", callbackUrl: "https://attacker.example.test" }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { slug: "github", connected: true, connectionStatus: status });
    assert.deepEqual(calls.map(([name]) => name), ["get", "status"]);
    assert.ok(!calls.some(([name]) => name === "update"), "Reusing access preserves saved toolkit selection.");
  }
});

test("known disconnected accounts authorize only after their owner-scoped status check", async () => {
  const order = [];
  const { handlers } = fixture({
    status: async () => { order.push("status"); return [{ slug: "github", connected: false, status: "EXPIRED" }]; },
    connect: async () => { order.push("authorize"); return "https://backend.composio.dev/connect/fixture"; },
  });
  const response = await handlers.POST(req("POST", { connected: true, connectionStatus: "ACTIVE" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { redirectUrl: "https://backend.composio.dev/connect/fixture" });
  assert.deepEqual(order, ["status", "authorize"]);
});

test("explicit Connect can request authorization when connection status cannot be verified", async () => {
  const active = { slug: "github", connected: true, status: "ACTIVE" };
  for (const states of [
    [], [{ ...active, slug: "slack" }], [active, active],
    [active, { ...active, connected: false, status: "NOT_CONNECTED" }],
    [{ ...active, status: "UNKNOWN" }], [{ ...active, status: "NOT_CONNECTED" }],
    [{ ...active, connected: false }], [{ ...active, connected: false, status: "NO_AUTH" }],
    [{ ...active, connected: false, status: "unrecognized-provider-state" }],
  ]) {
    const { handlers, calls } = fixture({ status: async () => states });
    const response = await handlers.POST(req("POST"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { redirectUrl: "https://backend.composio.dev/connect/fixture" });
    assert.ok(calls.some(([name]) => name === "connect"));
  }
});

test("a failed status lookup permits explicit authorization recovery without claiming access or leaking credentials", async () => {
  const { handlers, calls } = fixture({ status: async () => { throw new Error("private-provider-token"); } });
  const response = await handlers.POST(req("POST"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { redirectUrl: "https://backend.composio.dev/connect/fixture" });
  assert.ok(!JSON.stringify(body).includes("private-provider-token"));
  assert.ok(calls.some(([name]) => name === "connect"));
});

test("a canceled status lookup does not start authorization", async () => {
  const { handlers, calls } = fixture({ status: async (_agent, _email, signal) => {
    assert.equal(signal.aborted, true);
    throw new Error("aborted-private-detail");
  } });
  const controller = new AbortController(); controller.abort();
  const request = new Request(req("POST"), { signal: controller.signal });
  const response = await handlers.POST(request);
  assert.equal(response.status, 504);
  assert.ok(!calls.some(([name]) => name === "connect"));
});

test("disconnect requires an owned enabled catalog tool and configured provider, allowing revocation of inactive tools", async () => {
  for (const [overrides, body, expected] of [
    [{ get: async () => ({ ...agent, tools: [] }) }, {}, 400],
    [{ configured: () => false }, {}, 503],
    [{}, { slug: "invented" }, 400],
  ]) {
    const { handlers, calls } = fixture(overrides);
    assert.equal((await handlers.DELETE(req("DELETE", body))).status, expected);
    assert.ok(!calls.some((call) => call[0] === "disconnect"));
  }
  const { handlers, calls } = fixture({ list: async () => [{ ...catalog[0], isActive: false }] });
  const response = await handlers.DELETE(req("DELETE", { connectedAccountId: "foreign-account", userEmail: "attacker@example.test", composioSessionId: "forged" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { slug: "github", connected: false, connectionStatus: "NOT_CONNECTED" });
  const deletion = calls.find((call) => call[0] === "disconnect");
  assert.equal(deletion[1], agent);
  assert.equal(deletion[2], "owner@example.test");
  assert.equal(deletion[3], "github");
  assert.ok(deletion[4] instanceof AbortSignal);
  assert.ok(!calls.some((call) => call[0] === "update"), "Disconnect keeps the enabled-tool selection and saved policy.");
});

test("disconnect projects a still-connected replacement and unknown failures never claim success", async () => {
  const connected = fixture({ disconnect: async () => ({ connected: true, status: "ACTIVE" }) });
  const body = await (await connected.handlers.DELETE(req("DELETE"))).json();
  assert.equal(body.connected, true);
  assert.equal(body.connectionStatus, "ACTIVE");
  const failed = fixture({ disconnect: async () => { throw new Error("private-provider-token"); } });
  const response = await failed.handlers.DELETE(req("DELETE"));
  assert.equal(response.status, 502);
  const failure = await response.json();
  assert.match(failure.error, /Refresh.*before trying again/);
  assert.ok(!JSON.stringify(failure).includes("private-provider-token"));
});
