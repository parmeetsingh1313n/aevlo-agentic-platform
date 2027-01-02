import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession, BROWSER_LOGIN_CONTINUE_TEXT } = loadModule("hooks/use-agent-chat.ts");
const { validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const { extractBrowserCredentials } = loadModule("lib/credential-privacy.ts");
const agentId = randomUUID();
const origin = "https://portal.example.com";
const username = "synthetic-learner";
const password = "fixture!pass+45";
const answer = "fixture-manual-code";
const target = { provider: "steel", sessionId: "fixture-session" };
const browser = { ...target, status: "running", viewerUrl: null, startedAt: null, lastActivityAt: null,
  idleTimeoutSeconds: 600, message: "Running", capabilities: [] };
const card = (extra = {}) => ({ id: randomUUID(), ...target, origin, siteLabel: "GLA test portal", ...extra });
const choice = { id: randomUUID(), summary: "Check attendance", options: [
  { id: "automatic", label: "Act automatically", description: "Choose a method.", available: true },
  { id: "playwright", label: "Local Playwright", description: "Local browser.", available: true },
  { id: "steel", label: "Cloud Steel", description: "Cloud browser.", available: true },
] };
const task = `Read attendance on ${origin}/login`;
const inline = `${task} Username: ${username} Password: ${password}`;
const chatUrl = "/api/agent/chat";
const loginUrl = "/api/agent/browser/login";

// Exercise the actual persisted-history branch. Resolve requests one at a time
// so even transient state and automatic continuation requests can be inspected.
async function fixture(t, initial = []) {
  const calls = [], snapshots = [];
  const sessionId = randomUUID();
  const history = (messages, extra = {}) => ({ revision: randomUUID(), sessionId, pending: false,
    retryable: true, error: "", messages: messages.map((item, i) => ({
      id: i + 1, example: false, createdAt: new Date().toISOString(), ...item,
    })), ...extra });
  const session = createAgentChatSession(agentId, (url, options) => {
    if (!options.method) return Promise.resolve(Response.json({ history: history(initial) }));
    return new Promise(resolve => calls.push({ url, body: JSON.parse(options.body), options,
      resolve: (payload, status = 200) => resolve(Response.json(payload, { status })) }));
  }, true);
  session.subscribe(() => snapshots.push(JSON.stringify(session.getSnapshot())));
  assert.equal(await session.loadHistory(), true);
  t.after(() => {
    const visible = JSON.stringify([snapshots, calls.filter(call => call.url !== loginUrl)]);
    for (const secret of [username, password, answer]) assert.equal(visible.includes(secret), false,
      "Sign-in values must never enter a published snapshot, recovery draft or chat request.");
    for (const call of calls) {
      if (call.url === chatUrl) assert.ok(validateAgentChatInput(call.body), "The server must accept every chat turn.");
      if (call.url === loginUrl) {
        assert.equal(call.options.cache, "no-store");
        assert.equal(call.options.credentials, "same-origin");
      }
    }
  });
  async function reply(metadata = {}) {
    const call = calls.at(-1);
    assert.equal(call.url, chatUrl);
    call.resolve({ history: history([...session.getSnapshot().messages,
      { role: "assistant", text: "Portal response.", ...metadata }]) });
    await setImmediate();
  }
  async function submitted(verificationRequired = false) {
    assert.equal(calls.at(-1).url, loginUrl);
    calls.at(-1).resolve({ browser, submitted: true, verificationRequired });
    await setImmediate();
  }
  return { session, calls, history, reply, submitted };
}

test("inline chat sign-in survives a method choice and resumes the exact browser once", async t => {
  const { session, calls, reply, submitted } = await fixture(t);
  const challenge = card();
  assert.equal(session.send(inline), true);
  assert.match(calls[0].body.messages[0].content, /Read attendance/);
  await reply({ executionChoice: choice });
  assert.equal(session.chooseExecution(choice.id, "steel"), true);
  assert.equal(calls[1].body.executionChoiceId, choice.id);
  assert.equal(calls[1].body.messages, undefined);
  await reply({ browserLogin: challenge });
  assert.deepEqual(calls[2].body, { agentId, provider: "steel", id: challenge.id, username, password, rememberLogin: true });
  assert.equal(session.getSnapshot().browserLoginPending, true);
  assert.equal(session.send(inline), false);
  await submitted();
  assert.deepEqual(calls[3].body.browserTarget, target);
  assert.equal(calls[3].body.messages.at(-1).content, BROWSER_LOGIN_CONTINUE_TEXT);
  await reply({ browserLogin: card() });
  assert.equal(session.getBrowserLoginResult(challenge.id).continued, true);
  assert.deepEqual(calls.map(call => call.url), [chatUrl, chatUrl, loginUrl, chatUrl]);
});

test("a taskless sign-in uses only the current matching card and respects one-time use", async t => {
  const { session, calls, reply, submitted } = await fixture(t);
  const challenge = card();
  const login = { ...extractBrowserCredentials(`User ID: ${username} Password: ${password}`), origin, rememberLogin: false };
  const sendLogin = value => session.send("", undefined, undefined, value);
  assert.equal(sendLogin(login), false);
  assert.equal(session.send(task), true);
  await reply({ browserLogin: challenge });
  assert.equal(sendLogin({ ...login, origin: "https://other.example.com" }), false);
  assert.equal(sendLogin(login), true);
  assert.deepEqual(calls[1].body, { agentId, provider: "steel", id: challenge.id, username, password });
  await submitted(true);
  assert.equal(sendLogin(login), false);
  assert.equal(session.getBrowserLoginResult(challenge.id).continued, false);
  assert.deepEqual(calls.map(call => call.url), [chatUrl, loginUrl]);
});

test("a changed origin, provider or live browser cannot receive private fields", async t => {
  for (const change of [{ origin: "https://portal.example.com.other.com" }, { provider: "playwright" }, { sessionId: "replaced" }]) {
    const { session, calls, reply } = await fixture(t);
    assert.equal(session.send(task, target, undefined, { origin, username, password }), true);
    await reply({ browserLogin: card(change) });
    assert.match(session.getSnapshot().syncNotice, /website or session changed/);
    assert.equal(session.send("Check again."), true);
    await reply({ browserLogin: card() });
    assert.deepEqual(calls.map(call => call.url), [chatUrl, chatUrl]);
  }
});

test("a manual image check only releases the private pair to its own card until the browser closes", async t => {
  const { session, calls, reply } = await fixture(t);
  const challenge = card({ captcha: { kind: "image" } });
  assert.equal(session.send(inline), true);
  await reply({ browserLogin: challenge });
  assert.equal(session.getPrivateLogin(challenge.id).username, username);
  assert.equal(session.getPrivateLogin(randomUUID()), undefined);
  assert.equal(session.synchronizeBrowserStatus({ ...browser, status: "expired", sessionId: null,
    closedSessionId: browser.sessionId, closeReason: "timeout" }), true);
  assert.equal(session.getPrivateLogin(challenge.id), undefined);
  assert.equal(session.continueBrowserLogin(challenge.id), false);
  assert.equal(calls.length, 1);
});

test("a saved sign-in and a manual check send only the challenge reference and user answer", async t => {
  const { session, calls, reply, submitted } = await fixture(t);
  const challenge = card({ savedLogin: true, captcha: { kind: "image" } });
  assert.equal(session.send(task), true);
  await reply({ browserLogin: challenge });
  assert.equal(calls.length, 1);
  assert.equal((await session.submitBrowserLogin(challenge, "", "", () => {})).ok, false);
  const pending = session.submitBrowserLogin(challenge, "", "", () => {}, answer);
  assert.deepEqual(calls[1].body, { agentId, provider: "steel", id: challenge.id, useSavedLogin: true, captcha: answer });
  await submitted();
  assert.equal((await pending).continued, true);
  await reply();
  assert.deepEqual(calls.map(call => call.url), [chatUrl, loginUrl, chatUrl]);
});

test("conflicted history recovers the task without reusing its private values", async t => {
  const { session, calls, history, reply } = await fixture(t);
  assert.equal(session.send(inline), true);
  calls[0].resolve({ code: "CHAT_HISTORY_CONFLICT", history: history([]) }, 409);
  await setImmediate();
  const draft = session.getSnapshot().recoveredDraft;
  assert.match(draft, /Read attendance/);
  assert.equal(session.send(draft), true);
  await reply({ browserLogin: card() });
  assert.deepEqual(calls.map(call => call.url), [chatUrl, chatUrl]);
});

test("a routine history card cannot consume a taskless chat login or launch a routine", async t => {
  const { session, calls } = await fixture(t, [{ role: "assistant", text: "Sign in to the portal.", browserLogin: card(),
    source: { type: "routine", runId: randomUUID(), name: "Attendance" } }]);
  assert.equal(session.send("", undefined, undefined, { username, password, origin }), false);
  assert.equal(calls.length, 0);
});
