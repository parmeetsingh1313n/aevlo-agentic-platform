import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatToolsLoader } = loadModule("lib/agent-chat-tools.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const clone = (value) => JSON.parse(JSON.stringify(value));
const email = "owner@example.test";
const agentId = "fixture-owned-agent";
const catalog = [
  { slug: "gmail", name: "Gmail", description: "Email", category: "Communication", isActive: true },
  { slug: "slack", name: "Slack", description: "Channels", category: "Communication", isActive: true },
  { slug: "retired", name: "Retired", description: "Unavailable service", category: "Other", isActive: false },
];
const connected = (slug = "gmail", status = "ACTIVE") => ({ slug, connected: true, status });
const disconnected = (slug = "gmail", status = "NOT_CONNECTED") => ({ slug, connected: false, status });

function fixture(overrides = {}, initial = {}) {
  let saved = { agentId, tools: ["gmail"], composioSessionId: "session_fixture", ...initial };
  const calls = { get: [], list: [], session: [], status: [], adapt: [] };
  const session = { sessionId: "session_fixture" };
  const executable = [{ type: "function", name: "owned_provider_tool" }];
  const dependencies = {
    get: async (...args) => { calls.get.push(args); return saved && clone(saved); },
    list: async (...args) => { calls.list.push(args); return clone(catalog); },
    configured: () => true,
    session: async (...args) => { calls.session.push(args); return session; },
    status: async (...args) => { calls.status.push(args); return [connected()]; },
    adapt: async (...args) => { calls.adapt.push(args); return executable; },
    ...overrides,
  };
  return {
    calls, session, executable,
    saved: () => saved,
    replace: (value) => { saved = value; },
    load: createAgentChatToolsLoader(dependencies),
  };
}

function state(result, slug) {
  return clone(result.readiness).find((item) => item.slug === slug);
}

async function expectError(run, status) {
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof AgentChatError);
    assert.equal(error.status, status);
    return true;
  });
}

test("chat tool preparation refuses an unavailable owned agent before provider discovery", async () => {
  const f = fixture({ get: async () => null });
  await expectError(() => f.load(email, agentId, new AbortController().signal), 404);
  assert.equal(f.calls.session.length, 0);
  assert.equal(f.calls.status.length, 0);
  assert.equal(f.calls.adapt.length, 0);
});

test("no selected tools keeps the active catalog available for planning without contacting Composio", async () => {
  const f = fixture({}, { tools: [], composioSessionId: null });
  const result = await f.load(email, agentId, new AbortController().signal);
  assert.deepEqual(clone(result.tools), []);
  assert.deepEqual(clone(result.readiness), [
    { slug: "gmail", enabled: false, connection: "not_enabled" },
    { slug: "slack", enabled: false, connection: "not_enabled" },
  ]);
  assert.equal(f.calls.session.length, 0);
  assert.equal(f.calls.status.length, 0);
  assert.equal(f.calls.adapt.length, 0);
});

test("an unconfigured provider marks selected access unavailable rather than claiming disconnection", async () => {
  const f = fixture({ configured: () => false });
  const result = await f.load(email, agentId, new AbortController().signal);
  assert.deepEqual(clone(result.tools), []);
  assert.deepEqual(state(result, "gmail"), { slug: "gmail", enabled: true, connection: "unavailable" });
  assert.deepEqual(state(result, "slack"), { slug: "slack", enabled: false, connection: "not_enabled" });
  assert.equal(f.calls.session.length, 0);
  assert.equal(f.calls.status.length, 0);
});

test("saved selections and verified active accounts reach the executor without enabling unrelated user connections", async () => {
  const f = fixture({ status: async (session, slugs, signal) => {
    assert.equal(session, f.session);
    assert.deepEqual(clone(slugs), ["gmail"]);
    assert.ok(signal instanceof AbortSignal);
    return [connected(), connected("slack")];
  } });
  const signal = new AbortController().signal;
  const result = await f.load(email, agentId, signal);
  assert.equal(result.tools, f.executable);
  assert.deepEqual(state(result, "gmail"), { slug: "gmail", enabled: true, connection: "ready" });
  assert.deepEqual(state(result, "slack"), { slug: "slack", enabled: false, connection: "not_enabled" });
  assert.deepEqual(f.calls.session[0].slice(0, 2).map(clone), [f.saved(), email]);
  assert.equal(f.calls.session[0][2], signal);
  assert.equal(f.calls.adapt[0][0], f.session);
  assert.equal(f.calls.adapt[0][1], signal);
  assert.ok(f.calls.get.length >= 2, "Discovery must recheck persisted policy before execution.");
  assert.ok(f.calls.get.every(([owner, id]) => owner === email && id === agentId));
  assert.deepEqual(f.saved().tools, ["gmail"]);
  assert.ok(!JSON.stringify(result.readiness).includes("session_fixture"));
});

test("provider-verified tools needing no account authorization are ready", async () => {
  const f = fixture({ status: async () => [connected("gmail", "NO_AUTH")] });
  const result = await f.load(email, agentId, new AbortController().signal);
  assert.equal(state(result, "gmail").connection, "ready");
  assert.equal(result.tools, f.executable);
});

test("known disconnected states retain the selection and expose connection guidance without executable tools", async () => {
  for (const status of ["NOT_CONNECTED", "INITIATED", "INITIALIZING", "INACTIVE", "EXPIRED", "FAILED"]) {
    const f = fixture({ status: async () => [disconnected("gmail", status)] });
    const result = await f.load(email, agentId, new AbortController().signal);
    assert.deepEqual(clone(result.tools), [], status);
    assert.deepEqual(state(result, "gmail"), { slug: "gmail", enabled: true, connection: "not_connected" }, status);
    assert.equal(f.calls.adapt.length, 0, status);
    assert.deepEqual(f.saved().tools, ["gmail"], status);
  }
});

test("missing, duplicate, unknown and inconsistent provider states never imply a disconnected or authorized account", async () => {
  const cases = [
    [],
    [connected("slack")],
    [connected(), connected()],
    [connected(), disconnected()],
    [disconnected("gmail", "UNKNOWN")],
    [disconnected("gmail", "ACTIVE")],
    [connected("gmail", "EXPIRED")],
    [connected("gmail", "UNRECOGNIZED")],
  ];
  for (const states of cases) {
    const f = fixture({ status: async () => states });
    const result = await f.load(email, agentId, new AbortController().signal);
    assert.deepEqual(clone(result.tools), [], JSON.stringify(states));
    assert.equal(state(result, "gmail").connection, "unavailable", JSON.stringify(states));
    assert.equal(f.calls.adapt.length, 0);
  }
});

test("multiple selected integrations have independent readiness and discovery remains within the saved policy", async () => {
  const f = fixture({ status: async (_session, slugs) => {
    assert.deepEqual(clone(slugs), ["gmail", "slack"]);
    return [connected(), disconnected("slack")];
  } }, { tools: ["gmail", "slack"] });
  const result = await f.load(email, agentId, new AbortController().signal);
  assert.equal(state(result, "gmail").connection, "ready");
  assert.equal(state(result, "slack").connection, "not_connected");
  assert.equal(result.tools, f.executable);
  assert.deepEqual(f.saved().tools, ["gmail", "slack"]);
});

test("inactive or unknown persisted selections fail closed without exposing partial provider policy", async () => {
  for (const tools of [["gmail", "retired"], ["gmail", "unknown_service"]]) {
    const f = fixture({}, { tools });
    const result = await f.load(email, agentId, new AbortController().signal);
    assert.deepEqual(clone(result.tools), []);
    assert.equal(state(result, "gmail").connection, "unavailable");
    assert.equal(state(result, "slack").connection, "not_enabled");
    assert.equal(result.readiness.some((item) => item.slug === "retired" || item.slug === "unknown_service"), false);
    assert.equal(f.calls.session.length, 0);
    assert.equal(f.calls.adapt.length, 0);
    assert.deepEqual(f.saved().tools, tools);
  }
});

test("recoverable provider outages preserve planning but suppress stale account and execution claims", async () => {
  for (const dependency of ["session", "status", "adapt"]) {
    for (const status of [429, 502, 503, 504]) {
      const f = fixture({ [dependency]: async () => { throw new AgentChatError("fixture-private-provider-detail", status); } });
      const result = await f.load(email, agentId, new AbortController().signal);
      assert.deepEqual(clone(result.tools), [], `${dependency}:${status}`);
      assert.equal(state(result, "gmail").connection, "unavailable", `${dependency}:${status}`);
      assert.equal(state(result, "slack").connection, "not_enabled");
      assert.ok(!JSON.stringify(result).includes("fixture-private-provider-detail"));
    }
  }
});

test("owner and selection-policy errors are never swallowed as a temporary provider outage", async () => {
  for (const dependency of ["session", "status", "adapt"]) {
    for (const status of [403, 409, 499]) {
      const f = fixture({ [dependency]: async () => { throw new AgentChatError("A safe policy error.", status); } });
      await expectError(() => f.load(email, agentId, new AbortController().signal), status);
    }
  }
});

test("a concurrent tool selection change prevents stale discovered capabilities reaching the executor", async () => {
  for (const tools of [[], ["gmail", "slack"]]) {
    const f = fixture({ adapt: async () => {
      f.replace({ ...f.saved(), tools, composioSessionId: null });
      return f.executable;
    } });
    await expectError(() => f.load(email, agentId, new AbortController().signal), 409);
  }
});

test("a replaced persisted session prevents capabilities from an obsolete policy reaching the executor", async () => {
  const f = fixture({ adapt: async () => {
    f.replace({ ...f.saved(), composioSessionId: "newer_session" });
    return f.executable;
  } });
  await expectError(() => f.load(email, agentId, new AbortController().signal), 409);
});

test("deletion or loss of ownership during discovery returns the same unavailable-agent error", async () => {
  const f = fixture({ adapt: async () => {
    f.replace(null);
    return f.executable;
  } });
  await expectError(() => f.load(email, agentId, new AbortController().signal), 404);
});

test("a newly created session is usable only after its identity has been persisted with the selected policy", async () => {
  const f = fixture({ session: async () => {
    f.replace({ ...f.saved(), composioSessionId: f.session.sessionId });
    return f.session;
  } }, { composioSessionId: null });
  const result = await f.load(email, agentId, new AbortController().signal);
  assert.equal(result.tools, f.executable);
  assert.equal(state(result, "gmail").connection, "ready");
  assert.equal(f.saved().composioSessionId, f.session.sessionId);
});

test("a session that was not persisted cannot authorize chat execution", async () => {
  const f = fixture({}, { composioSessionId: null });
  await expectError(() => f.load(email, agentId, new AbortController().signal), 409);
});

test("a cancelled discovery cannot return executable access even if a provider ignores the signal", async () => {
  const controller = new AbortController();
  const f = fixture({ adapt: async () => {
    controller.abort();
    return f.executable;
  } });
  await expectError(() => f.load(email, agentId, controller.signal), 499);
});
