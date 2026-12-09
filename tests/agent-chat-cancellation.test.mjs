import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const owner = "owner@example.test";
const agentId = randomUUID();
const savedAgent = { agentId, name: "Attendance", description: "Check verified attendance." };
const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = async () => { await setImmediate(); await setImmediate(); };
const message = (id, role, text, extra = {}) => ({ id, role, text, example: false, createdAt: new Date().toISOString(), ...extra });
const history = (messages = [], extra = {}) => ({ revision: randomUUID(), messages, pending: false, error: "", retryable: true, ...extra });

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const task = (requestId = randomUUID(), content = "Check my current semester attendance.") => ({
  agentId, requestId, messages: [{ role: "user", content }], timezone: "UTC",
});
const incoming = (body, signal) => new Request("http://localhost/api/agent/chat", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
});

function serverFixture(overrides = {}) {
  const calls = { execute: [], reserve: [], finish: [], fail: [], cancel: [] };
  const handler = createAgentChatHandler({
    getSession: async () => ({ user: { email: owner } }),
    get: async () => savedAgent,
    execute: async (...args) => { calls.execute.push(args); return "Verified attendance."; },
    reserveHistory: async (email, input) => {
      calls.reserve.push({ email, input: plain(input) });
      return { requestId: input.requestId, history: history() };
    },
    finishHistory: async (...args) => { calls.finish.push(args); return history(); },
    failHistory: async (...args) => { calls.fail.push(args); return history(); },
    cancelHistory: async (...args) => { calls.cancel.push(args); return history(); },
    ...overrides,
  });
  return { handler, calls };
}

function clientFixture(savedHistory) {
  const requests = [];
  const session = createAgentChatSession(agentId, (url, options) => {
    if (!options?.method && savedHistory) return Promise.resolve(Response.json({ history: savedHistory }));
    const gate = deferred();
    requests.push({ url, options, body: JSON.parse(options.body), gate });
    return gate.promise;
  }, Boolean(savedHistory));
  return { session, requests };
}

test("server Stop aborts an assessment before execution or successful history finalization", async () => {
  const entered = deferred(), assessment = deferred();
  let assessmentSignal;
  const { handler, calls } = serverFixture({
    assessTask: async (_messages, _context, signal) => { assessmentSignal = signal; entered.resolve(); return assessment.promise; },
  });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  const stopping = handler(incoming({ agentId, cancelRequestId: requestId }));
  await flush();
  assert.equal(assessmentSignal.aborted, true);
  assessment.resolve({ kind: "chat" });
  assert.equal((await original).status, 499);
  const stopped = await (await stopping).json();
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.stopped, true);
  assert.equal(calls.execute.length, 0);
  assert.equal(calls.finish.length, 0);
  assert.equal(calls.fail[0][2], requestId);
  assert.deepEqual(calls.cancel, [[owner, agentId, requestId]]);
});

test("server discards an executor's late successful result after Stop", async () => {
  const entered = deferred(), executor = deferred();
  let executionSignal;
  const { handler, calls } = serverFixture({
    execute: async (_agent, _messages, signal) => { executionSignal = signal; entered.resolve(); return executor.promise; },
  });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  const stopping = handler(incoming({ agentId, cancelRequestId: requestId }));
  await flush();
  assert.equal(executionSignal.aborted, true);
  executor.resolve("This late attendance result must not be saved.");
  const response = await original;
  assert.equal(response.status, 499);
  assert.equal((await response.json()).response, undefined);
  assert.equal((await (await stopping).json()).stopped, true);
  assert.equal(calls.finish.length, 0);
  assert.equal(calls.fail[0][2], requestId);
});

test("server Stop arriving before owner lookup fences the original request before reservation", async () => {
  const entered = deferred(), lookup = deferred();
  let lookups = 0;
  const { handler, calls } = serverFixture({ get: async () => {
    if (++lookups === 1) { entered.resolve(); return lookup.promise; }
    return savedAgent;
  } });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  const response = await handler(incoming({ agentId, cancelRequestId: requestId }));
  assert.equal((await response.json()).stopped, true);
  lookup.resolve(savedAgent);
  assert.equal((await original).status, 499);
  assert.equal(calls.reserve.length, 0);
  assert.equal(calls.execute.length, 0);
  assert.equal(calls.finish.length, 0);
  assert.deepEqual(calls.cancel, [[owner, agentId, requestId]]);
});

test("server Stop during history reservation waits for shutdown and finalizes only the reserved ID", async () => {
  const entered = deferred(), reservation = deferred();
  let assessmentCalls = 0, stopReturned = false;
  const { handler, calls } = serverFixture({
    reserveHistory: async () => { entered.resolve(); return reservation.promise; },
    assessTask: async () => { assessmentCalls++; return { kind: "chat" }; },
  });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  const stopping = handler(incoming({ agentId, cancelRequestId: requestId })).then(response => { stopReturned = true; return response; });
  await flush();
  assert.equal(stopReturned, false);
  assert.equal(calls.cancel.length, 0);
  reservation.resolve({ requestId, history: history() });
  assert.equal((await original).status, 499);
  assert.equal((await (await stopping).json()).stopped, true);
  assert.equal(assessmentCalls, 0);
  assert.equal(calls.execute.length, 0);
  assert.equal(calls.finish.length, 0);
  assert.equal(calls.fail[0][2], requestId);
  assert.deepEqual(calls.cancel, [[owner, agentId, requestId]]);
});

test("server Stop for an old ID cannot abort a newer run or unlock another task", async () => {
  const entered = deferred(), executor = deferred();
  const currentId = randomUUID(), oldId = randomUUID();
  let executionSignal;
  const pendingHistory = history([message(1, "user", "Current request")], { pending: true, pendingRequestId: currentId });
  const { handler, calls } = serverFixture({
    execute: async (_agent, _messages, signal) => { executionSignal = signal; entered.resolve(); return executor.promise; },
    cancelHistory: async (...args) => { calls.cancel.push(args); return pendingHistory; },
  });
  const original = handler(incoming(task(currentId)));
  await entered.promise;
  const stopped = await (await handler(incoming({ agentId, cancelRequestId: oldId }))).json();
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.stopped, false);
  assert.equal(stopped.history.pendingRequestId, currentId);
  assert.equal(executionSignal.aborted, false);
  assert.equal((await handler(incoming(task()))).status, 409);
  assert.equal(calls.reserve.length, 1);
  assert.deepEqual(calls.cancel, [[owner, agentId, oldId]]);
  executor.resolve("Current result.");
  assert.equal((await original).status, 200);
  assert.equal(calls.finish[0][2], currentId);
});

test("server keeps a stopping executor locked and allows correction only after it exits", async () => {
  const entered = deferred(), executor = deferred();
  let executions = 0, running = 0, maxRunning = 0;
  const { handler } = serverFixture({ execute: async () => {
    executions++; running++; maxRunning = Math.max(maxRunning, running);
    try { if (executions === 1) { entered.resolve(); return await executor.promise; } return "Corrected semester verified."; }
    finally { running--; }
  } });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  const stopping = handler(incoming({ agentId, cancelRequestId: requestId }));
  await flush();
  assert.equal((await handler(incoming(task()))).status, 409);
  assert.equal(executions, 1);
  executor.resolve("Late result.");
  assert.equal((await original).status, 499);
  assert.equal((await (await stopping).json()).stopped, true);
  assert.equal((await handler(incoming(task(randomUUID(), "Correction: use the current semester.")))).status, 200);
  assert.equal(executions, 2);
  assert.equal(maxRunning, 1);
});

test("server rejects an unowned Stop before touching an active executor", async () => {
  const entered = deferred(), executor = deferred();
  let lookups = 0, executionSignal;
  const { handler, calls } = serverFixture({
    get: async () => ++lookups === 1 ? savedAgent : null,
    execute: async (_agent, _messages, signal) => { executionSignal = signal; entered.resolve(); return executor.promise; },
  });
  const requestId = randomUUID();
  const original = handler(incoming(task(requestId)));
  await entered.promise;
  assert.equal((await handler(incoming({ agentId, cancelRequestId: requestId }))).status, 404);
  assert.equal(executionSignal.aborted, false);
  assert.equal(calls.cancel.length, 0);
  executor.resolve("Owner result.");
  assert.equal((await original).status, 200);
});

test("server forwards an incoming request abort and discards a late executor reply", async () => {
  const entered = deferred(), executor = deferred();
  let executionSignal;
  const { handler, calls } = serverFixture({ execute: async (_agent, _messages, signal) => {
    executionSignal = signal; entered.resolve(); return executor.promise;
  } });
  const controller = new AbortController();
  const original = handler(incoming(task(), controller.signal));
  await entered.promise;
  controller.abort();
  assert.equal(executionSignal.aborted, true);
  executor.resolve("Late result.");
  assert.equal((await original).status, 499);
  assert.equal(calls.finish.length, 0);
});

test("client waits for confirmed Stop before dispatching a correction and ignores the old reply", async () => {
  const { session, requests } = clientFixture();
  assert.equal(session.send("Check the previous semester."), true);
  assert.equal(session.send("Correction: use my current semester."), true);
  assert.equal(requests[0].options.signal.aborted, true);
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.cancelRequestId, requests[0].body.requestId);
  assert.equal(session.getSnapshot().stopping, true);
  assert.equal(session.send("An overlapping correction"), false);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true }));
  await flush();
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2].body.requestId, requests[0].body.requestId);
  assert.equal(requests[2].body.steeringRequestId, requests[0].body.requestId);
  assert.deepEqual(requests[2].body.messages.map(item => item.content), ["Check the previous semester.", "Correction: use my current semester."]);
  requests[0].gate.resolve(Response.json({ response: "Unwanted previous-semester result." }));
  await flush();
  assert.equal(session.getSnapshot().pending, true);
  assert.equal(session.getSnapshot().messages.some(item => item.text.includes("Unwanted")), false);
  requests[2].gate.resolve(Response.json({ response: "Verified current-semester result." }));
  await flush();
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(session.getSnapshot().messages.at(-1).text, "Verified current-semester result.");
});

test("browser-close text waits for executor shutdown before sending its separate lifecycle turn", async () => {
  const { session, requests } = clientFixture();
  session.send("Check my attendance with cloud Steel.");
  const originalId = requests[0].body.requestId;
  assert.equal(session.send("Stop the browser now"), true);
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.cancelRequestId, originalId);
  assert.equal(session.getSnapshot().stopping, true);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true }));
  await flush();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].body.steeringRequestId, originalId);
  assert.equal(requests[2].body.messages.at(-1).content, "Stop the browser now");
  requests[0].gate.resolve(Response.json({ response: "Stale website result" }));
  requests[2].gate.resolve(Response.json({ response: "Cloud Steel: The browser is closed." }));
  await flush();
  assert.equal(session.getSnapshot().messages.at(-1).text, "Cloud Steel: The browser is closed.");
  assert.equal(session.getSnapshot().messages.some(message => message.text === "Stale website result"), false);
});

test("client preserves a correction and active ID when Stop fails or shutdown is incomplete", async (t) => {
  for (const [label, response] of [
    ["failed", () => Response.json({ error: "Unavailable" }, { status: 503 })],
    ["incomplete", () => Response.json({ cancelled: true, stopped: false })],
  ]) await t.test(label, async () => {
    const { session, requests } = clientFixture();
    session.send("Original task.");
    const originalId = requests[0].body.requestId;
    assert.equal(session.send("Use the current semester instead."), true);
    await flush();
    requests[1].gate.resolve(response());
    await flush();
    assert.equal(requests.length, 2);
    assert.equal(session.getSnapshot().pending, true);
    assert.equal(session.getSnapshot().stopping, false);
    assert.equal(session.getSnapshot().recoveredDraft, "Use the current semester instead.");
    assert.match(session.getSnapshot().syncNotice, /not sent/);
    const retry = session.stop();
    await flush();
    assert.equal(requests[2].body.cancelRequestId, originalId);
    requests[2].gate.resolve(Response.json({ cancelled: true, stopped: true }));
    assert.equal(await retry, true);
    requests[0].gate.resolve(Response.json({ response: "Ignored late result." }));
    await flush();
    assert.equal(session.getSnapshot().messages.some(item => item.text.includes("Ignored")), false);
  });
});

test("client can stop a restored pending request and uses the new history revision for correction", async () => {
  const pendingId = randomUUID();
  const initial = history([message(1, "user", "Original task.")], { pending: true, pendingRequestId: pendingId });
  const stoppedHistory = history(initial.messages, { error: "Stopped", retryable: false });
  const { session, requests } = clientFixture(initial);
  assert.equal(await session.loadHistory(), true);
  assert.equal(session.send("Use the current semester."), true);
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.cancelRequestId, pendingId);
  assert.equal(requests[0].body.historyRevision, initial.revision);
  requests[0].gate.resolve(Response.json({ cancelled: true, stopped: true, history: stoppedHistory }));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.historyRevision, stoppedHistory.revision);
  assert.notEqual(requests[1].body.requestId, pendingId);
  assert.equal(requests[1].body.steeringRequestId, pendingId);
  requests[1].gate.resolve(Response.json({ response: "Current result.", history: history([
    ...initial.messages, message(2, "user", "Use the current semester."), message(3, "assistant", "Current result."),
  ]) }));
  await flush();
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(session.getSnapshot().messages.at(-1).text, "Current result.");
});

test("client refuses replacement when restored pending history has no cancellable request ID", async () => {
  const { session, requests } = clientFixture(history([message(1, "user", "Legacy pending task.")], { pending: true }));
  await session.loadHistory();
  assert.equal(session.send("New task."), false);
  assert.equal(await session.stop(), false);
  assert.equal(requests.length, 0);
  assert.equal(session.getSnapshot().pending, true);
});

test("client recovers from a synchronously throwing Stop fetch and retains the original ID", async () => {
  const original = deferred();
  const requests = [];
  let stops = 0;
  const session = createAgentChatSession(agentId, (_url, options) => {
    const body = JSON.parse(options.body); requests.push(body);
    if (!body.cancelRequestId) return original.promise;
    if (++stops === 1) throw new Error("Synchronous transport failure");
    return Promise.resolve(Response.json({ cancelled: true, stopped: true }));
  });
  session.send("Original task.");
  assert.equal(await session.stop(), false);
  assert.equal(session.getSnapshot().stopping, false);
  assert.equal(session.getSnapshot().pending, true);
  assert.equal(await session.stop(), true);
  assert.equal(requests[1].cancelRequestId, requests[0].requestId);
  assert.equal(requests[2].cancelRequestId, requests[0].requestId);
  original.resolve(Response.json({ response: "Late result." }));
  await flush();
});

test("client reentrant subscribers and duplicate Stop calls share one cancellation request", async () => {
  const { session, requests } = clientFixture();
  session.send("Original task.");
  let fromSubscriber;
  const unsubscribe = session.subscribe(() => {
    if (session.getSnapshot().stopping && !fromSubscriber) fromSubscriber = session.stop();
  });
  const first = session.stop();
  const second = session.stop();
  assert.equal(first, second);
  assert.equal(first, fromSubscriber);
  await flush();
  assert.equal(requests.length, 2);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true }));
  assert.equal(await first, true);
  assert.equal(await second, true);
  unsubscribe();
  requests[0].gate.resolve(Response.json({ response: "Late result." }));
  await flush();
});

test("client retains a 504 request ID and stops it before accepting another model request", async () => {
  const { session, requests } = clientFixture();
  session.send("Original attendance task.");
  const originalId = requests[0].body.requestId;
  requests[0].gate.resolve(Response.json({ error: "The model provider took too long." }, { status: 504 }));
  await flush();
  assert.equal(session.getSnapshot().pending, false);
  assert.match(session.getSnapshot().error, /too long/);
  assert.equal(session.send("Try my current semester instead."), true);
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.cancelRequestId, originalId);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true }));
  await flush();
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2].body.requestId, originalId);
  requests[2].gate.resolve(Response.json({ response: "Recovered result." }));
  await flush();
  assert.equal(session.getSnapshot().error, "");
  assert.equal(session.getSnapshot().messages.at(-1).text, "Recovered result.");
});

test("client rejects Stop success that contradicts authoritative pending history", async () => {
  const pendingId = randomUUID();
  const initial = history([message(1, "user", "Original task.")], { pending: true, pendingRequestId: pendingId });
  const { session, requests } = clientFixture(initial);
  await session.loadHistory();
  const stopping = session.stop();
  await flush();
  requests[0].gate.resolve(Response.json({ cancelled: true, stopped: true, history: initial }));
  assert.equal(await stopping, false);
  assert.equal(session.getSnapshot().pending, true);
  const retry = session.stop();
  await flush();
  assert.equal(requests[1].body.cancelRequestId, pendingId);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true, history: history(initial.messages) }));
  assert.equal(await retry, true);
});

test("client incomplete Stop adopts the authoritative newer pending ID for the next Stop", async () => {
  const oldId = randomUUID(), currentId = randomUUID();
  const initial = history([message(1, "user", "Original task.")], { pending: true, pendingRequestId: oldId });
  const newer = history([message(1, "user", "Newer task from another tab.")], { pending: true, pendingRequestId: currentId });
  const { session, requests } = clientFixture(initial);
  await session.loadHistory();
  const stopping = session.stop();
  await flush();
  requests[0].gate.resolve(Response.json({ cancelled: true, stopped: false, history: newer }));
  assert.equal(await stopping, false);
  assert.equal(session.getSnapshot().messages[0].text, "Newer task from another tab.");
  const retry = session.stop();
  await flush();
  assert.equal(requests[1].body.cancelRequestId, currentId);
  assert.equal(requests[1].body.historyRevision, newer.revision);
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true, history: history(newer.messages) }));
  assert.equal(await retry, true);
});

test("client locks generic Stop and send during credential submission and excludes secrets from chat state", async () => {
  const challenge = { id: randomUUID(), provider: "playwright", origin: "https://student.glauniversity.in", siteLabel: "GLA student portal", captcha: { kind: "image" } };
  const username = "fixture-student-identifier", password = "fixture-website-password";
  const captcha = "fixture-human-answer";
  const { session, requests } = clientFixture();
  session.send("Check attendance.");
  requests[0].gate.resolve(Response.json({ response: "Enter your website sign-in details.", browserLogin: challenge }));
  await flush();
  let cleared = 0;
  const submission = session.submitBrowserLogin(challenge, username, password, () => { cleared++; }, captcha);
  assert.equal(session.getSnapshot().browserLoginPending, true);
  assert.equal(requests[1].url, "/api/agent/browser/login");
  assert.deepEqual(requests[1].body, { agentId, provider: challenge.provider, id: challenge.id, username, password, captcha });
  assert.equal(await session.stop(), false);
  assert.equal(session.send("Another task while credentials are being entered."), false);
  assert.equal(requests.length, 2);
  for (const value of [JSON.stringify(session.getSnapshot()), requests[0].options.body]) {
    assert.equal(value.includes(username), false);
    assert.equal(value.includes(password), false);
    assert.equal(value.includes(captcha), false);
  }
  requests[1].gate.resolve(Response.json({ error: "Fixture sign-in unavailable" }, { status: 503 }));
  assert.equal((await submission).ok, false);
  assert.equal(cleared, 1);
  assert.equal(session.getSnapshot().browserLoginPending, false);
  assert.equal(await session.stop(), true);
});

test("client clear leaves a pending conversation intact until Stop has been confirmed", async () => {
  const { session, requests } = clientFixture();
  session.send("Original task.");
  session.clear();
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(session.getSnapshot().messages[0].text, "Original task.");
  requests[1].gate.resolve(Response.json({ cancelled: true, stopped: true }));
  await flush();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.getSnapshot().pending, false);
  requests[0].gate.resolve(Response.json({ response: "Ignored late result." }));
  await flush();
  assert.equal(session.getSnapshot().messages.length, 0);
});

test("CAPTCHA submission validates before claiming and automatically resumes without the answer in chat", async () => {
  const challenge = { id: randomUUID(), provider: "playwright", origin: "https://student.glauniversity.in", siteLabel: "GLA student portal", captcha: { kind: "image" } };
  const { session, requests } = clientFixture();
  session.send("Check attendance.");
  requests[0].gate.resolve(Response.json({ response: "Enter your website sign-in details.", browserLogin: challenge }));
  await flush();
  assert.equal((await session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {})).ok, false);
  assert.equal(requests.length, 1);
  let cleared = 0;
  const submission = session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => { cleared++; }, "human-captcha-answer");
  requests[1].gate.resolve(Response.json({ browser: { provider: "playwright", status: "running", sessionId: "owned-fixture", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] }, submitted: true, verificationRequired: false }));
  const outcome = await submission;
  assert.equal(outcome.ok, true); assert.equal(outcome.continued, true); assert.ok(cleared >= 1);
  assert.equal(requests.length, 3);
  for (const secret of ["fixture-user", "fixture-pass", "human-captcha-answer"]) {
    assert.equal(JSON.stringify(session.getSnapshot()).includes(secret), false);
    assert.equal(requests[2].options.body.includes(secret), false);
  }
  requests[2].gate.resolve(Response.json({ response: "Portal checked." }));
  await flush();
});

test("an unavailable CAPTCHA image can request a fresh card before any credentials are submitted", async () => {
  const challenge = { id: randomUUID(), provider: "playwright", origin: "https://student.glauniversity.in", siteLabel: "GLA student portal", captcha: { kind: "image" } };
  const { session, requests } = clientFixture();
  session.send("Check attendance.");
  requests[0].gate.resolve(Response.json({ response: "Enter sign-in details.", browserLogin: challenge }));
  await flush();
  assert.equal(session.continueBrowserLogin(challenge.id), true);
  assert.equal(requests.length, 2); assert.equal(requests[1].url, "/api/agent/chat");
  requests[1].gate.resolve(Response.json({ response: "Fresh sign-in card.", browserLogin: { ...challenge, id: randomUUID() } }));
  await flush();
});

test("scheduled CAPTCHA submission stays separate from chat and never resumes routine work", async () => {
  const challenge = { id: randomUUID(), provider: "steel", origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } };
  const source = { type: "routine", runId: randomUUID(), name: "Attendance routine" };
  const { session, requests } = clientFixture(history([message(1, "assistant", "Sign in before the next occurrence.", { source, browserLogin: challenge })]));
  assert.equal(await session.loadHistory(), true);
  assert.equal((await session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {})).ok, false);
  assert.equal(requests.length, 0, "Missing CAPTCHA must not claim the card.");
  let cleared = 0;
  const submission = session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => { cleared++; }, "fixture-captcha");
  assert.equal(requests[0]?.url, "/api/agent/browser/login");
  requests[0].gate.resolve(Response.json({ browser: { provider: "steel", status: "running", sessionId: "owned-fixture", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] }, submitted: true, verificationRequired: false }));
  assert.deepEqual(plain(await submission), { ok: true, verificationRequired: false, continued: false });
  assert.equal(requests.length, 1, "Submitting sign-in must not dispatch the routine or a chat task.");
  assert.ok(cleared >= 1);
  for (const secret of ["fixture-user", "fixture-pass", "fixture-captcha"]) assert.equal(JSON.stringify(session.getSnapshot()).includes(secret), false);
  assert.equal((await session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {}, "fixture-captcha")).ok, false);
  assert.equal(requests.length, 1, "A source sign-in card remains single use.");
});

test("a newer routine credential card can sign in after an unrelated stopped chat without repeating the stopped task", async () => {
  const challenge = { id: randomUUID(), provider: "steel", origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } };
  const stoppedError = "Stopped. Any action already submitted may have completed. Check its result before repeating it.";
  const messages = [message(1, "user", "Check my portal."), message(2, "assistant", "Sign in before the scheduled run.", {
    source: { type: "routine", runId: randomUUID(), name: "Attendance" }, browserLogin: challenge,
  })];
  const { session, requests } = clientFixture(history(messages, { error: stoppedError, retryable: false }));
  assert.equal(await session.loadHistory(), true);
  const submission = session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {}, "fixture-captcha");
  assert.equal(requests[0]?.url, "/api/agent/browser/login", "Current scheduled sign-in is independent of the stopped chat error.");
  requests[0].gate.resolve(Response.json({ browser: { provider: "steel", status: "running", sessionId: "owned-fixture", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] }, submitted: true, verificationRequired: false }));
  assert.equal((await submission).ok, true);
  assert.equal(requests.length, 1, "Secure sign-in must not retry the stopped chat or dispatch routine work.");
  assert.equal(session.getSnapshot().error, stoppedError);
  assert.equal(session.getSnapshot().retryable, false);
  for (const secret of ["fixture-user", "fixture-pass", "fixture-captcha"]) assert.equal(JSON.stringify(session.getSnapshot()).includes(secret), false);
  const interactive = clientFixture(history(messages.map(item => item.browserLogin ? { ...item, source: undefined } : item), { error: stoppedError, retryable: false }));
  await interactive.session.loadHistory();
  assert.equal((await interactive.session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {}, "fixture-captcha")).ok, false);
  assert.equal(interactive.requests.length, 0, "The old interactive task's card is not implicitly reauthorized.");
});

test("scheduled sign-in continuation checks login with the browser kept open and without routine authority", async () => {
  for (const provider of ["steel", "playwright"]) {
    const challenge = { id: randomUUID(), provider, origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } };
    const { session, requests } = clientFixture(history([message(1, "assistant", "Scheduled attendance and reporting are blocked.", {
      source: { type: "routine", runId: randomUUID(), name: "Attendance and reporting" }, browserLogin: challenge,
    })]));
    assert.equal(await session.loadHistory(), true);
    assert.equal(session.continueBrowserLogin(challenge.id), true);
    assert.equal(requests.length, 1); assert.equal(requests[0].url, "/api/agent/chat");
    const text = requests[0].body.messages.at(-1).content;
    assert.match(text, provider === "steel" ? /Cloud Steel/ : /Local Playwright/);
    assert.match(text, /verify sign-in at https:\/\/portal\.example\.test/);
    assert.match(text, /sign-in only/i);
    assert.match(text, /Do not resume.*routine/i);
    assert.match(text, /submissions.*report/i);
    assert.match(text, /keep.*browser.*open/i);
    assert.doesNotMatch(text, /(?:then|after|and) close|save.*profile/i);
    assert.equal(requests[0].body.messages.some(item => item.content.includes("Scheduled attendance and reporting are blocked.")), false);
    assert.equal(session.continueBrowserLogin(challenge.id), false, "The explicit continuation is not replayed.");
    requests[0].gate.resolve(Response.json({ history: history([message(2, "user", text), message(3, "assistant", "Sign-in verified. The browser is open.")]) }));
    await flush();
  }
});

test("scheduled credential cards reject replaced challenges, changed destinations and subsequent ordinary user turns", async () => {
  const challenge = { id: randomUUID(), provider: "steel", origin: "https://portal.example.test", siteLabel: "Student portal" };
  const original = message(1, "assistant", "Scheduled sign-in required.", { source: { type: "routine", runId: randomUUID(), name: "Attendance" }, browserLogin: challenge });
  for (const later of [
    message(2, "assistant", "A newer scheduled sign-in is needed.", { source: { type: "routine", runId: randomUUID(), name: "New occurrence" }, browserLogin: { ...challenge, id: randomUUID() } }),
    message(2, "user", "Use another portal."),
  ]) {
    const { session, requests } = clientFixture(history([original, later]));
    assert.equal(await session.loadHistory(), true);
    assert.equal((await session.submitBrowserLogin(challenge, "fixture-user", "fixture-pass", () => {})).ok, false);
    assert.equal(session.continueBrowserLogin(challenge.id), false);
    assert.equal(requests.length, 0);
  }
  const { session, requests } = clientFixture(history([original]));
  await session.loadHistory();
  assert.equal((await session.submitBrowserLogin({ ...challenge, origin: "https://another.example.test" }, "fixture-user", "fixture-pass", () => {})).ok, false);
  assert.equal(requests.length, 0);
});
