import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentDeletion, AgentDeletionError } = loadModule("lib/agent-deletion.ts");
const { assertAgentDeletionIdle } = loadModule("lib/agent-deletion-state.ts");
const agentId = "12345678-1234-4234-8234-123456789abc", email = "owner@example.test";
const now = new Date("2026-12-09T10:00:00Z");
const empty = { browsers: [], desktops: [], runs: [], chats: [] };
function fixture(state = empty, overrides = {}) {
  const calls = [];
  const remove = createAgentDeletion({
    getAgent: async () => ({ agentId }),
    state: async () => state,
    closeBrowser: async (owner, id, provider) => { calls.push(["browser", owner, id, provider]); return { status: "stopped", sessionId: null }; },
    closeDesktop: async (owner, id) => { calls.push(["desktop", owner, id]); return { status: "stopped", sessionId: null }; },
    delete: async (owner, id) => { calls.push(["delete", owner, id]); return { agentId: id }; },
    now: () => now,
    ...overrides,
  });
  return { calls, remove };
}

test("deletion closes both idle supported browsers and an existing desktop before deleting", async () => {
  const f = fixture({ ...empty, browsers: [{ provider: "steel", sessionId: "cloud" }, { provider: "playwright", creationKey: "pending" }, { provider: "firecrawl", sessionId: "retired" }], desktops: [{ sessionId: "desktop" }] });
  assert.deepEqual(JSON.parse(JSON.stringify(await f.remove(email, agentId))), { agentId });
  assert.deepEqual(f.calls.map(call => call[0]), ["browser", "browser", "desktop", "delete"]);
  assert.deepEqual(f.calls[0], ["browser", email, agentId, "steel"]);
});

test("active task/operation leases, recent chat execution and running routines block cleanup and deletion", async () => {
  const future = new Date(now.getTime() + 60_000);
  for (const state of [
    { ...empty, browsers: [{ provider: "steel", taskLeaseExpiresAt: future }] },
    { ...empty, browsers: [{ provider: "playwright", leaseExpiresAt: future }] },
    { ...empty, desktops: [{ leaseExpiresAt: future }] },
    { ...empty, runs: [{ status: "running" }] },
    { ...empty, chats: [{ pendingRequestId: "request", pendingStartedAt: now }] },
  ]) {
    const f = fixture(state);
    await assert.rejects(f.remove(email, agentId), error => error instanceof AgentDeletionError && error.status === 409);
    assert.equal(f.calls.length, 0);
  }
});

test("stale execution claims and queued runs do not prevent definition removal", () => {
  assertAgentDeletionIdle({ ...empty, browsers: [{ leaseExpiresAt: now, taskLeaseExpiresAt: new Date(now.getTime() - 1) }], runs: [{ status: "queued" }], chats: [{ pendingRequestId: "stale", pendingStartedAt: new Date(now.getTime() - 24 * 60_000) }] }, now);
});

test("unconfirmed cleanup keeps the agent and returns actionable controlled errors", async () => {
  for (const closeBrowser of [async () => { throw new Error("secret provider response"); }, async () => ({ status: "running", sessionId: "cloud" })]) {
    const f = fixture({ ...empty, browsers: [{ provider: "steel", sessionId: "cloud" }] }, { closeBrowser });
    await assert.rejects(f.remove(email, agentId), error => error instanceof AgentDeletionError && error.status === 409 && !error.message.includes("secret"));
    assert.equal(f.calls.length, 0);
  }
});

test("missing ownership and aborted requests cannot close any session", async () => {
  const missing = fixture(empty, { getAgent: async () => null });
  await assert.rejects(missing.remove(email, agentId));
  assert.equal(missing.calls.length, 0);
  const controller = new AbortController(); controller.abort();
  const f = fixture(); await assert.rejects(f.remove(email, agentId, controller.signal));
  assert.equal(f.calls.length, 0);
});
