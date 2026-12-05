import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentToolsController, parseAgentToolsState } = loadModule("lib/agent-tools-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const tool = (slug = "gmail", changes = {}) => ({
  name: slug === "gmail" ? "Gmail" : "Slack", slug, description: "Account fixture", category: "Communication",
  isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE", ...changes,
});
const state = (tools = [tool()], changes = {}) => ({ tools, configured: true, connectionError: "", ...changes });
const json = (body, status = 200) => Response.json(body, { status });

function fixture(options = {}) {
  const calls = [];
  const controller = createAgentToolsController(agentId, (url, options) => new Promise((resolve, reject) => {
    // Deliberately ignore AbortSignal in this transport so stale completions
    // exercise the controller's own guard rather than a cooperative fetch mock.
    calls.push({ url, options, resolve, reject });
  }), options);
  return {
    calls, controller,
    async seed(value = state()) {
      const pending = controller.refresh();
      calls.at(-1).resolve(json(value));
      await pending;
    },
    async nextCall(count) {
      for (let attempt = 0; calls.length < count && attempt < 10; attempt++) await setImmediate();
      assert.equal(calls.length, count, `expected ${count} requests`);
      return calls[count - 1];
    },
  };
}

test("readiness validation rejects malformed controls and does not infer connection readiness", () => {
  for (const value of [null, {}, { tools: [{}] }, state([tool("gmail", { enabled: "true" })])]) {
    assert.throws(() => parseAgentToolsState(value), /check your tools/);
  }
  const parsed = parseAgentToolsState(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  assert.equal(parsed.tools[0].connected, false);
  assert.equal(parsed.tools[0].enabled, true);
});

test("contradictory status reads cannot make connection controls or routine drafts appear ready", () => {
  for (const changes of [
    { connected: true, connectionStatus: "EXPIRED" },
    { connected: false, connectionStatus: "ACTIVE" },
    { connected: true, connectionStatus: "provider-new-status" },
  ]) {
    const parsed = parseAgentToolsState(state([tool("gmail", changes), tool("slack")]));
    assert.equal(parsed.tools[0].connected, false);
    assert.equal(parsed.tools[0].connectionStatus, "UNKNOWN");
    assert.equal(parsed.tools[0].enabled, true, "An unavailable connection does not change the saved selection.");
    assert.equal(parsed.tools[1].connected, true, "Verified access to another tool remains available.");
    assert.match(parsed.connectionError, /unavailable.*Refresh/);
  }
  const parsed = parseAgentToolsState(state([tool("gmail", { connected: true, connectionStatus: "EXPIRED" })], { connectionError: "Provider status is unavailable." }));
  assert.equal(parsed.connectionError, "Provider status is unavailable.");
});

test("duplicate catalog rows cannot resolve to the first reported connected state", () => {
  for (const duplicate of [tool(), tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]) {
    assert.throws(() => parseAgentToolsState(state([tool(), duplicate])), /check your tools.*Refresh/);
  }
});

test("simultaneous readiness refreshes make one uncached authenticated request", async () => {
  const { calls, controller } = fixture();
  const first = controller.refresh();
  const second = controller.refresh();
  const third = controller.refresh();
  assert.equal(first, second, "Subscribers share the same pending verification.");
  assert.equal(first, third);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `/api/agent/tools?agentId=${agentId}`);
  assert.equal(calls[0].options.cache, "no-store");
  calls[0].resolve(json(state()));
  await Promise.all([first, second, third]);
  assert.equal(controller.getSnapshot().loading, false);
  assert.equal(controller.getSnapshot().state.tools[0].connected, true);
});

test("background revalidation preserves the verified connection without restarting initial loading", async () => {
  const f = fixture();
  await f.seed(state([tool(), tool("slack")]));
  const verified = f.controller.getSnapshot().state;
  const pending = f.controller.refresh();
  const refreshing = f.controller.getSnapshot();
  assert.equal(refreshing.loading, false);
  assert.equal(refreshing.refreshing, true);
  assert.equal(refreshing.state, verified);
  assert.equal(refreshing.state.tools[0].connected, true);
  f.calls[1].resolve(json(state([tool("gmail", { connected: false, connectionStatus: "EXPIRED" }), tool("slack")])));
  await pending;
  assert.equal(f.controller.getSnapshot().refreshing, false);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false, "A verified provider expiry replaces the cached access.");
  assert.equal(f.controller.getSnapshot().state.tools[1].connected, true);
});

test("a lost background read retains last verified rows but blocks continuation with a recoverable error", async () => {
  const f = fixture();
  await f.seed();
  const verified = f.controller.getSnapshot().state;
  const pending = f.controller.refresh();
  f.calls[1].reject(new TypeError("Temporary transport failure."));
  await pending;
  const snapshot = f.controller.getSnapshot();
  assert.equal(snapshot.state, verified);
  assert.equal(snapshot.loading, false);
  assert.equal(snapshot.refreshing, false);
  assert.match(snapshot.error, /last verified status.*Refresh/);
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "UNKNOWN" })]));
  assert.equal(f.controller.getSnapshot().error, "");
  assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "UNKNOWN", "A completed unknown provider result is never replaced by old readiness.");
});

test("two surfaces receive the same snapshots and unsubscribe independently", async () => {
  const { controller, seed } = fixture();
  const card = [];
  const tab = [];
  const unsubscribeCard = controller.subscribe((snapshot) => card.push(snapshot));
  const unsubscribeTab = controller.subscribe((snapshot) => tab.push(snapshot));
  await seed();
  assert.equal(card.length, tab.length);
  card.forEach((snapshot, index) => assert.equal(snapshot, tab[index]));
  assert.equal(card.at(-1), controller.getSnapshot());
  unsubscribeCard();
  const cardCount = card.length;
  await seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  assert.equal(card.length, cardCount);
  assert.equal(tab.at(-1).state.tools[0].connected, false);
  unsubscribeTab();
});

test("disconnect aborts an older read and ignores its eventual stale connected result", async () => {
  const f = fixture();
  await f.seed();
  const staleRefresh = f.controller.refresh();
  const staleRead = f.calls[1];
  const mutation = f.controller.change("gmail", "disconnect");
  assert.equal(staleRead.options.signal.aborted, true);
  assert.equal(f.calls[2].options.method, "DELETE");
  assert.deepEqual(JSON.parse(f.calls[2].options.body), { agentId, slug: "gmail" });
  staleRead.resolve(json(state([tool("slack")])));
  await staleRefresh;
  assert.equal(f.controller.getSnapshot().busy.action, "disconnect");
  assert.equal(f.controller.getSnapshot().state.tools[0].slug, "gmail");
  f.calls[2].resolve(json({ connected: false }));
  const readAfterDelete = await f.nextCall(4);
  readAfterDelete.resolve(json(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })])));
  assert.equal(await mutation, true);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  assert.equal(f.controller.getSnapshot().state.tools[0].enabled, true);
  assert.equal(f.controller.getSnapshot().busy, null);
});

test("disconnect readiness comes from the following GET when another authorized account remains", async () => {
  const f = fixture();
  await f.seed();
  const mutation = f.controller.change("gmail", "disconnect");
  const duplicate = await f.controller.change("gmail", "disconnect");
  await f.controller.refresh();
  assert.equal(duplicate, false);
  assert.equal(f.calls.length, 2);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, true);
  f.calls[1].resolve(json({ connected: false }));
  const readAfterDelete = await f.nextCall(3);
  assert.equal(readAfterDelete.options.method, undefined);
  assert.equal(f.controller.getSnapshot().busy.action, "disconnect");
  readAfterDelete.resolve(json(state()));
  assert.equal(await mutation, true);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, true);
  assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "ACTIVE");
});

test("ambiguous disconnect marks every connection unknown and requires refresh before repeating", async () => {
  const f = fixture();
  await f.seed(state([tool(), tool("slack")]));
  const mutation = f.controller.change("gmail", "disconnect");
  f.calls[1].reject(new TypeError("The disconnect response was lost."));
  assert.equal(await mutation, false);
  const failed = f.controller.getSnapshot();
  assert.match(failed.error, /Refresh before trying again/);
  assert.equal(failed.busy, null);
  assert.equal(failed.authorization, null);
  failed.state.tools.forEach((entry) => {
    assert.equal(entry.connected, false);
    assert.equal(entry.connectionStatus, "UNKNOWN");
    assert.equal(entry.enabled, true);
  });
  assert.equal(await f.controller.change("gmail", "disconnect"), false);
  assert.equal(f.calls.length, 2);
  await f.seed();
  const deliberateRetry = f.controller.change("gmail", "disconnect");
  assert.equal(f.calls[3].options.method, "DELETE");
  f.calls[3].resolve(json({ disconnected: true }));
  const freshRead = await f.nextCall(5);
  freshRead.resolve(json(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })])));
  assert.equal(await deliberateRetry, true);
});

test("failed confirmation GET after deletion does not present a disconnected success", async () => {
  const f = fixture();
  await f.seed();
  const mutation = f.controller.change("gmail", "disconnect");
  f.calls[1].resolve(json({ disconnected: true }));
  const confirmation = await f.nextCall(3);
  confirmation.reject(new TypeError("Status unavailable after disconnect."));
  assert.equal(await mutation, false);
  const snapshot = f.controller.getSnapshot();
  assert.equal(snapshot.state.tools[0].connectionStatus, "UNKNOWN");
  assert.match(snapshot.error, /Refresh before trying again/);
  assert.equal(await f.controller.change("gmail", "disconnect"), false);
  assert.equal(f.calls.length, 3);
});

test("unsafe or missing authorization URLs never become clickable authorization state", async () => {
  for (const redirectUrl of [undefined, "javascript:alert(1)", "http://example.test/consent", "https://user:password@example.test/", "not a URL"]) {
    const f = fixture();
    await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
    const pending = f.controller.change("gmail", "connect");
    assert.equal(f.calls[1].options.method, "POST");
    f.calls[1].resolve(json({ redirectUrl }));
    assert.equal(await pending, false);
    assert.equal(f.controller.getSnapshot().authorization, null);
    assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "UNKNOWN");
    assert.ok(f.controller.getSnapshot().error);
  }
});

test("safe consent URL stays a pending authorization until an authoritative status read clears it", async () => {
  const f = fixture();
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  const pending = f.controller.change("gmail", "connect");
  f.calls[1].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/fixture" }));
  assert.equal(await pending, true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.controller.getSnapshot().authorization)), {
    slug: "gmail", name: "Gmail", url: "https://backend.composio.dev/connect/fixture",
  });
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  await f.seed();
  assert.equal(f.controller.getSnapshot().authorization, null);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, true);
});

test("a stale Connect control reuses verified access and refreshes both surfaces without consent", async () => {
  for (const connectionStatus of ["ACTIVE", "NO_AUTH"]) {
    const f = fixture();
    const card = [], tab = [];
    f.controller.subscribe((snapshot) => card.push(snapshot));
    f.controller.subscribe((snapshot) => tab.push(snapshot));
    await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
    const pending = f.controller.change("gmail", "connect");
    f.calls[1].resolve(json({ slug: "gmail", connected: true, connectionStatus }));
    const confirmation = await f.nextCall(3);
    assert.equal(confirmation.url, `/api/agent/tools?agentId=${agentId}`);
    assert.equal(confirmation.options.cache, "no-store");
    assert.equal(f.controller.getSnapshot().busy.action, "connect");
    assert.equal(f.controller.getSnapshot().state.tools[0].connected, false, "Wait for the status read before showing readiness.");
    assert.equal(f.controller.getSnapshot().authorization, null);
    confirmation.resolve(json(state([tool("gmail", { connectionStatus })])));
    assert.equal(await pending, true);
    assert.equal(card.at(-1), tab.at(-1));
    assert.equal(card.at(-1).state.tools[0].connected, true);
    assert.equal(card.at(-1).state.tools[0].enabled, true);
    assert.equal(card.at(-1).busy, null);
    assert.ok(card.every((snapshot) => snapshot.authorization === null));
    assert.deepEqual(f.calls.map((call) => call.options.method ?? "GET"), ["GET", "POST", "GET"]);
  }
});

test("malformed or contradictory already-connected responses cannot manufacture readiness or consent", async () => {
  for (const body of [
    null, [], "connected",
    { connected: true, connectionStatus: "ACTIVE" },
    { slug: "slack", connected: true, connectionStatus: "ACTIVE" },
    { slug: "gmail", connected: "true", connectionStatus: "ACTIVE" },
    { slug: "gmail", connected: false, connectionStatus: "ACTIVE" },
    { slug: "gmail", connected: true, connectionStatus: "UNKNOWN" },
    { slug: "gmail", connected: true, connectionStatus: "NOT_CONNECTED" },
    { slug: "gmail", connected: true, connectionStatus: "ACTIVE", redirectUrl: "https://backend.composio.dev/connect/contradiction" },
  ]) {
    const f = fixture();
    await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
    const pending = f.controller.change("gmail", "connect");
    f.calls[1].resolve(json(body));
    assert.equal(await pending, false);
    assert.equal(f.calls.length, 2, "Malformed readiness must not create a confirmation flow.");
    assert.equal(f.controller.getSnapshot().authorization, null);
    assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
    assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "UNKNOWN");
    assert.match(f.controller.getSnapshot().error, /Refresh before trying to connect again/);
  }
});

test("a failed confirmation read after account reuse leaves access unknown and consent absent", async () => {
  const f = fixture();
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  const pending = f.controller.change("gmail", "connect");
  f.calls[1].resolve(json({ slug: "gmail", connected: true, connectionStatus: "ACTIVE" }));
  const confirmation = await f.nextCall(3);
  confirmation.reject(new TypeError("The connection verification response was lost."));
  assert.equal(await pending, false);
  assert.equal(f.controller.getSnapshot().authorization, null);
  assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "UNKNOWN");
  assert.equal(await f.controller.change("gmail", "disconnect"), false);
  assert.equal(f.calls.length, 3);
});

test("an explicit pending-link renewal reaches both surfaces without changing any toolkit selection", async () => {
  const f = fixture();
  const card = [];
  const tab = [];
  f.controller.subscribe((snapshot) => card.push(snapshot));
  f.controller.subscribe((snapshot) => tab.push(snapshot));
  const knownDisconnected = state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" }), tool("slack")]);
  await f.seed(knownDisconnected);
  const firstConsent = f.controller.change("gmail", "connect");
  f.calls[1].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/old-fixture" }));
  assert.equal(await firstConsent, true);
  const oldAuthorization = f.controller.getSnapshot().authorization;
  assert.equal(oldAuthorization.url, "https://backend.composio.dev/connect/old-fixture");

  await f.seed(knownDisconnected);
  assert.equal(f.controller.getSnapshot().authorization, oldAuthorization);
  assert.equal(f.calls.length, 3);
  const selectionsBefore = JSON.stringify(f.controller.getSnapshot().state.tools);

  const manualRenewal = f.controller.change("gmail", "connect");
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls[3].options.method, "POST");
  assert.deepEqual(JSON.parse(f.calls[3].options.body), { agentId, slug: "gmail" });
  assert.equal(f.controller.getSnapshot().authorization, null);
  f.calls[3].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/new-fixture" }));
  assert.equal(await manualRenewal, true);
  assert.equal(card.at(-1), tab.at(-1));
  assert.equal(card.at(-1).authorization.url, "https://backend.composio.dev/connect/new-fixture");
  assert.equal(tab.at(-1).authorization.slug, "gmail");
  assert.equal(JSON.stringify(f.controller.getSnapshot().state.tools), selectionsBefore);
  assert.deepEqual(f.calls.map((call) => call.options.method ?? "GET"), ["GET", "POST", "GET", "POST"]);
});

test("unknown readiness permits deliberate consent without claiming verified access", async () => {
  const f = fixture();
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "UNKNOWN" })], { connectionError: "Status could not be verified." }));
  const deliberateConsent = f.controller.change("gmail", "connect");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].options.method, "POST");
  assert.equal(f.controller.getSnapshot().authorization, null);
  f.calls[1].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/verified-fixture" }));
  assert.equal(await deliberateConsent, true);
  assert.equal(f.controller.getSnapshot().authorization.url, "https://backend.composio.dev/connect/verified-fixture");
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "UNKNOWN");
});

test("Connect reserves one tab synchronously and navigates only after a validated authorization response", async () => {
  const browser = [];
  const f = fixture({ openAuthorizationWindow: () => {
    browser.push("open");
    return { navigate: (url) => browser.push(["navigate", url]), close: () => browser.push("close") };
  } });
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "UNKNOWN" })]));
  assert.deepEqual(browser, [], "Reading tool status never opens authorization.");
  const consent = f.controller.change("gmail", "connect");
  assert.deepEqual(browser, ["open"], "The tab must be created before yielding to the provider request.");
  assert.equal(await f.controller.change("gmail", "connect"), false);
  assert.deepEqual(browser, ["open"], "Repeated clicks cannot reserve more tabs.");
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  f.calls[1].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/tab-fixture" }));
  assert.equal(await consent, true);
  assert.deepEqual(browser, ["open", ["navigate", "https://backend.composio.dev/connect/tab-fixture"]]);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
});

test("a rejected authorization closes its reserved tab and never navigates it", async () => {
  for (const result of [json({ redirectUrl: "javascript:alert(1)" }), json({ error: "Authorization unavailable." }, 503)]) {
    const browser = [];
    const f = fixture({ openAuthorizationWindow: () => ({ navigate: (url) => browser.push(url), close: () => browser.push("close") }) });
    await f.seed(state([tool("gmail", { connected: false, connectionStatus: "UNKNOWN" })]));
    const consent = f.controller.change("gmail", "connect");
    f.calls[1].resolve(result);
    assert.equal(await consent, false);
    assert.deepEqual(browser, ["close"]);
    assert.equal(f.controller.getSnapshot().authorization, null);
  }
});

test("already-connected access closes the reserved tab and is verified before displaying Connected", async () => {
  const browser = [];
  const f = fixture({ openAuthorizationWindow: () => ({ navigate: (url) => browser.push(url), close: () => browser.push("close") }) });
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "UNKNOWN" })]));
  const consent = f.controller.change("gmail", "connect");
  f.calls[1].resolve(json({ slug: "gmail", connected: true, connectionStatus: "ACTIVE" }));
  const verification = await f.nextCall(3);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  verification.resolve(json(state()));
  assert.equal(await consent, true);
  assert.deepEqual(browser, ["close"]);
  assert.equal(f.controller.getSnapshot().authorization, null);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, true);
});

test("popup blocking retains a working authorization link and transient polling failures keep it available", async () => {
  const f = fixture({ openAuthorizationWindow: () => null });
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  const consent = f.controller.change("gmail", "connect");
  f.calls[1].resolve(json({ redirectUrl: "https://backend.composio.dev/connect/fallback-fixture" }));
  assert.equal(await consent, true);
  const authorization = f.controller.getSnapshot().authorization;
  const polling = f.controller.refresh();
  f.calls[2].reject(new TypeError("Temporary status failure."));
  await polling;
  assert.equal(f.controller.getSnapshot().authorization, authorization);
  assert.equal(f.controller.getSnapshot().state.tools[0].connectionStatus, "NOT_CONNECTED");
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, false);
  await f.seed();
  assert.equal(f.controller.getSnapshot().authorization, null);
  assert.equal(f.controller.getSnapshot().state.tools[0].connected, true);
});

test("an ambiguous enable save clears old editable selections until a fresh status load", async () => {
  const f = fixture();
  await f.seed(state([tool("gmail", { enabled: false, connected: false, connectionStatus: "NOT_CONNECTED" })]));
  const save = f.controller.change("gmail", "enable", true);
  assert.equal(f.calls[1].options.method, "PUT");
  assert.deepEqual(JSON.parse(f.calls[1].options.body), { agentId, slug: "gmail", enabled: true });
  f.calls[1].reject(new TypeError("Selection save response lost."));
  assert.equal(await save, false);
  assert.equal(f.controller.getSnapshot().state.tools.length, 0);
  assert.match(f.controller.getSnapshot().error, /Refresh before trying again/);
  assert.equal(await f.controller.change("gmail", "enable", true), false);
  assert.equal(f.calls.length, 2);
  await f.seed(state([tool("gmail", { connected: false, connectionStatus: "NOT_CONNECTED" })]));
  assert.equal(f.controller.getSnapshot().state.tools[0].enabled, true);
  assert.equal(f.controller.getSnapshot().error, "");
});

test("disposing during readiness loading ignores late completion and removes observers", async () => {
  const f = fixture();
  const updates = [];
  f.controller.subscribe((snapshot) => updates.push(snapshot));
  const pending = f.controller.refresh();
  const beforeDispose = f.controller.getSnapshot();
  const updateCount = updates.length;
  f.controller.dispose();
  assert.equal(f.calls[0].options.signal.aborted, true);
  f.calls[0].resolve(json(state()));
  await pending;
  assert.equal(f.controller.getSnapshot(), beforeDispose);
  assert.equal(updates.length, updateCount);
  await f.controller.refresh();
  assert.equal(f.calls.length, 1, "A disposed controller cannot issue another status request.");
});

test("disposing during a mutation ignores its response and never starts a confirmation read", async () => {
  const f = fixture();
  await f.seed();
  const updates = [];
  f.controller.subscribe((snapshot) => updates.push(snapshot));
  const pending = f.controller.change("gmail", "disconnect");
  const beforeDispose = f.controller.getSnapshot();
  const updateCount = updates.length;
  f.controller.dispose();
  assert.equal(f.calls[1].options.signal.aborted, true);
  f.calls[1].resolve(json({ disconnected: true }));
  assert.equal(await pending, false);
  assert.equal(f.calls.length, 2);
  assert.equal(f.controller.getSnapshot(), beforeDispose);
  assert.equal(updates.length, updateCount);
});
