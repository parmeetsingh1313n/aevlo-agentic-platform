import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const types = loadModule("lib/browser-login-types.ts");
const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const plain = value => JSON.parse(JSON.stringify(value));
const page = { url: "https://student.glauniversity.in/Home/Index", title: "Student Corner", text: "Student Corner\nAttendance\nCurrent semester", observedAt: "2026-12-08T08:20:00.000Z" };
const browser = { provider: "steel", status: "running", sessionId: "fixture-owned", viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Running", capabilities: [] };

test("post-login observations accept bounded display data and reject unsafe or malformed fields", () => {
  assert.deepEqual(plain(types.parseBrowserLoginPage(page)), page);
  for (const invalid of [
    { ...page, url: "not a url" },
    { ...page, url: "javascript:alert(1)" }, { ...page, url: "https://user:password@portal.example.com" },
    { ...page, url: page.url + "?token=secret" }, { ...page, url: page.url + "#secret" },
    { ...page, title: "x".repeat(301) }, { ...page, text: "x".repeat(2001) }, { ...page, observedAt: "now" },
  ]) assert.equal(types.parseBrowserLoginPage(invalid), null);
});

async function submission(payload, routine = false) {
  const agentId = randomUUID();
  const challenge = { id: randomUUID(), provider: "steel", origin: "https://student.glauniversity.in", siteLabel: "GLA" };
  const calls = [];
  const session = createAgentChatSession(agentId, async (url, options) => {
    calls.push({ url, body: options?.body });
    if (!options?.method && routine) return Response.json({ history: { revision: randomUUID(), pending: false, error: "", retryable: true, messages: [{ id: 1, role: "assistant", text: "Sign in.", example: false, createdAt: new Date().toISOString(), browserLogin: challenge, source: { type: "routine", runId: randomUUID(), name: "Attendance" } }] } });
    if (url === "/api/agent/browser/login") return Response.json({ browser, submitted: true, verificationRequired: false, ...payload });
    return Response.json(calls.length === 1 ? { response: "Sign in.", browserLogin: challenge } : { response: "Portal checked." });
  }, routine);
  if (routine) await session.loadHistory();
  else { session.send("Check attendance."); await setImmediate(); await setImmediate(); }
  const outcome = await session.submitBrowserLogin(challenge, "fixture-user", "fixture-password", () => {});
  await setImmediate();
  return { session, challenge, calls, outcome };
}

test("interactive post-login observation survives automatic continuation outside history and prompts", async () => {
  const f = await submission({ page, message: "Sign-in submitted." });
  assert.deepEqual(plain(f.outcome), { ok: true, verificationRequired: false, continued: true, page, message: "Sign-in submitted." });
  assert.deepEqual(plain(f.session.getBrowserLoginResult(f.challenge.id)), plain(f.outcome));
  assert.equal(f.calls.filter(call => call.url === "/api/agent/browser/login").length, 1);
  assert.equal(f.calls.filter(call => call.url === "/api/agent/chat").length, 2);
  assert.equal(JSON.stringify(f.session.getSnapshot()).includes(page.text), false);
  const prompt = f.calls.at(-1).body;
  for (const value of ["fixture-user", "fixture-password", page.text]) assert.equal(prompt.includes(value), false);
  f.session.clear();
  assert.equal(f.session.getBrowserLoginResult(f.challenge.id), undefined);
});

test("routine post-login page reporting does not grant routine or automatic chat authority", async () => {
  const f = await submission({ page }, true);
  assert.deepEqual(plain(f.outcome), { ok: true, verificationRequired: false, continued: false, page });
  assert.equal(f.calls.filter(call => call.url === "/api/agent/chat").length, 0);
  assert.equal(JSON.stringify(f.session.getSnapshot()).includes(page.text), false);
});

test("unavailable or invalid observations preserve submission result without replaying credentials", async () => {
  const message = "The browser page could not be read after submission. Check the selected browser and continue without submitting again.";
  for (const supplied of [null, { ...page, url: "javascript:alert(1)" }]) {
    const f = await submission({ page: supplied, message }, true);
    assert.equal(f.outcome.ok, true);
    assert.equal(f.outcome.page, null);
    assert.equal(f.outcome.message, message);
    assert.equal(f.calls.filter(call => call.url === "/api/agent/browser/login").length, 1);
    assert.equal((await f.session.submitBrowserLogin(f.challenge, "fixture-user", "fixture-password", () => {})).ok, false);
  }
});
