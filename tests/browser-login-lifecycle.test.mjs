import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const agentId = "12345678-1234-4234-8234-123456789abc";
const challenge = { id: "11111111-1111-4111-8111-111111111111", provider: "steel", sessionId: "owned-session", origin: "https://student.example.test", siteLabel: "student.example.test" };
const status = (extra = {}) => ({ provider: "steel", status: "expired", sessionId: null, closedSessionId: "owned-session", closeReason: "inactivity", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600,
  message: "The browser closed after 10 minutes without activity. Its saved login profile has been kept.", capabilities: [], ...extra });
const history = card => ({ revision: "22222222-2222-4222-8222-222222222222", messages: [
  { id: 1, role: "assistant", text: "Sign in to continue.", browserLogin: card, example: false, createdAt: "2026-12-08T14:30:00.000Z", source: { type: "routine", runId: "33333333-3333-4333-8333-333333333333", name: "Attendance" } },
], pending: false, error: "", retryable: true });
async function fixture(card = challenge) {
  const requests = [];
  const page = { url: "https://student.example.test/Home/Index", title: "Student Corner", text: "Current semester", observedAt: "2026-12-08T14:31:00.000Z" };
  const session = createAgentChatSession(agentId, async (url, options) => {
    requests.push({ url, method: options?.method });
    if (options?.method === "POST") return Response.json({ browser: status({ status: "running", sessionId: "owned-session", closedSessionId: undefined, closeReason: undefined, message: "Running" }), submitted: true, verificationRequired: false, page });
    return Response.json({ history: history(card) });
  }, true);
  await session.loadHistory();
  return { session, requests, page };
}

test("matching authoritative idle closure makes a pending routine card unavailable without dispatching work", async () => {
  const f = await fixture();
  assert.equal(typeof f.session.synchronizeBrowserStatus, "function", "The chat session must synchronize real browser closure.");
  const messages = JSON.stringify(f.session.getSnapshot().messages);
  assert.equal(f.session.synchronizeBrowserStatus(status()), true);
  const result = f.session.getBrowserLoginResult(challenge.id);
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);
  assert.match(result.error, /10 minutes without activity/);
  assert.equal(f.session.continueBrowserLogin(challenge.id), false);
  let cleared = 0;
  const rejected = await f.session.submitBrowserLogin(challenge, "fixture-user", "fixture-password", () => cleared++);
  assert.equal(rejected.ok, false);
  assert.equal(cleared, 1);
  assert.equal(f.requests.filter(request => request.method === "POST").length, 0);
  assert.equal(JSON.stringify(f.session.getSnapshot().messages), messages, "Closure is display state, not a synthetic model turn.");
});

test("an unrelated closed session and an old timestamp cannot retire a fresh card", async () => {
  const f = await fixture();
  assert.equal(f.session.synchronizeBrowserStatus(status({ closedSessionId: "other-session" })), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ provider: "playwright" })), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ status: "running", sessionId: "owned-session", lastActivityAt: "2000-01-01T00:00:00.000Z" })), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ status: "error" })), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ closedSessionId: undefined, closeReason: undefined })), false);
  assert.equal(f.session.getBrowserLoginResult(challenge.id), undefined);
});

test("repeated polls do not duplicate closure notices or revive a card when another browser starts", async () => {
  const f = await fixture();
  let publications = 0;
  f.session.subscribe(() => publications++);
  assert.equal(f.session.synchronizeBrowserStatus(status()), true);
  const first = f.session.getSnapshot();
  assert.equal(f.session.synchronizeBrowserStatus(status()), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ status: "running", sessionId: "new-session", closedSessionId: undefined, closeReason: undefined })), false);
  assert.equal(f.session.getSnapshot(), first);
  assert.equal(publications, 1);
  assert.equal(f.session.continueBrowserLogin(challenge.id), false);
});

test("closure after submitted routine sign-in keeps its observed evidence and prevents stale verification", async () => {
  const f = await fixture();
  const submitted = await f.session.submitBrowserLogin(challenge, "fixture-user", "fixture-password", () => {});
  assert.equal(submitted.ok, true);
  assert.equal(submitted.continued, false);
  assert.equal(f.requests.filter(request => request.method === "POST").length, 1);
  f.session.synchronizeBrowserStatus(status({ closeReason: "timeout", message: "The browser closed when its session time limit was reached." }));
  const result = f.session.getBrowserLoginResult(challenge.id);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.page)), f.page);
  assert.match(result.browserClosed, /time limit/);
  assert.equal(f.session.continueBrowserLogin(challenge.id), false);
  assert.equal(f.requests.filter(request => request.method === "POST").length, 1);
});

test("a legacy card needs a fresh exact-card provider check and never binds to a newly observed browser", async () => {
  const legacy = { ...challenge };
  delete legacy.sessionId;
  const f = await fixture(legacy);
  assert.equal(f.session.synchronizeBrowserStatus(status()), false);
  assert.equal(f.session.synchronizeBrowserStatus(status(), "replaced-card"), false);
  assert.equal(f.session.synchronizeBrowserStatus(status({ status: "running", sessionId: "new-session" }), legacy.id), false);
  assert.equal(f.session.getBrowserLoginResult(legacy.id), undefined);
  assert.equal(f.session.synchronizeBrowserStatus(status({ closedSessionId: undefined, closeReason: undefined }), legacy.id), true, "A fresh check of the exact legacy card can confirm that no browser remains.");
  assert.equal(f.session.continueBrowserLogin(legacy.id), false);
});

test("reloaded saved cards become unavailable from persisted closure identity", async () => {
  const first = await fixture();
  first.session.synchronizeBrowserStatus(status());
  const reloaded = await fixture();
  assert.equal(reloaded.session.synchronizeBrowserStatus(status()), true);
  assert.equal(reloaded.session.getBrowserLoginResult(challenge.id).unavailable, true);
  assert.equal(reloaded.session.continueBrowserLogin(challenge.id), false);
});

test("a reloaded card retires only after its fresh check confirms a replacement browser", async () => {
  const first = await fixture();
  first.session.synchronizeBrowserStatus(status());
  const reloaded = await fixture();
  const running = status({ status: "running", sessionId: "replacement-session", closedSessionId: undefined, closeReason: undefined, message: "The browser is running." });
  assert.equal(reloaded.session.synchronizeBrowserStatus(running), false, "A cached running status may predate the current card.");
  assert.equal(reloaded.session.synchronizeBrowserStatus(running, "different-card"), false);
  assert.equal(reloaded.session.getBrowserLoginResult(challenge.id), undefined);
  assert.equal(reloaded.session.synchronizeBrowserStatus(running, challenge.id), true);
  const result = reloaded.session.getBrowserLoginResult(challenge.id);
  assert.equal(result.ok, false); assert.equal(result.unavailable, true);
  assert.match(result.browserClosed, /replaced/); assert.doesNotMatch(result.browserClosed, /minutes|inactivity/);
  assert.equal(reloaded.session.continueBrowserLogin(challenge.id), false);
  assert.equal(reloaded.requests.some(request => request.method === "POST"), false);
  assert.equal(reloaded.session.synchronizeBrowserStatus(running, challenge.id), false, "The replacement notice is published once.");
  const legacy = { ...challenge }; delete legacy.sessionId;
  const unbound = await fixture(legacy);
  assert.equal(unbound.session.synchronizeBrowserStatus(running, legacy.id), false, "A running browser cannot establish the lifetime of an unbound legacy card.");
});

test("a freshly checked replacement preserves submitted sign-in evidence", async () => {
  const f = await fixture();
  const submitted = await f.session.submitBrowserLogin(challenge, "fixture-user", "fixture-password", () => {});
  const running = status({ status: "running", sessionId: "replacement-session", closedSessionId: undefined, closeReason: undefined, message: "The browser is running." });
  assert.equal(f.session.synchronizeBrowserStatus(running), false);
  assert.equal(f.session.getBrowserLoginResult(challenge.id), submitted);
  assert.equal(f.session.synchronizeBrowserStatus(running, challenge.id), true);
  const result = f.session.getBrowserLoginResult(challenge.id);
  assert.equal(result.ok, true); assert.deepEqual(JSON.parse(JSON.stringify(result.page)), f.page);
  assert.match(result.browserClosed, /replaced/);
  assert.equal(f.session.continueBrowserLogin(challenge.id), false);
  assert.equal(f.requests.filter(request => request.method === "POST").length, 1);
});

test("closure during a delayed credential response keeps the result closed and prevents automatic continuation", async () => {
  let finishLogin;
  const requests = [];
  const session = createAgentChatSession(agentId, (url) => {
    requests.push(url);
    if (url === "/api/agent/chat") return Promise.resolve(Response.json({ response: "Sign in to continue.", browserLogin: challenge }));
    return new Promise(resolve => { finishLogin = resolve; });
  });
  session.send("Read attendance.");
  await setImmediate(); await setImmediate();
  const submitting = session.submitBrowserLogin(challenge, "fixture-user", "fixture-password", () => {});
  assert.equal(session.getSnapshot().browserLoginPending, true);
  session.synchronizeBrowserStatus(status());
  finishLogin(Response.json({ browser: status({ status: "running", sessionId: "owned-session", closedSessionId: undefined, closeReason: undefined, message: "Running" }), submitted: true, verificationRequired: false }));
  const result = await submitting;
  assert.equal(result.ok, true, "A completed submission is not rewritten as a login failure.");
  assert.match(result.browserClosed, /10 minutes without activity/);
  assert.equal(result.continued, false);
  assert.equal(requests.filter(url => url === "/api/agent/chat").length, 1);
  assert.equal(session.continueBrowserLogin(challenge.id), false);
});
