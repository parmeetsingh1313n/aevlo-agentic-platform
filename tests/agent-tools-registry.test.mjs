import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentToolsRegistry } = loadModule("lib/agent-tools-registry.ts");

function fixture(options = {}) {
  const resources = [];
  const scheduled = new Map();
  let timerId = 0;
  const registry = createAgentToolsRegistry((agentId) => {
    const lifecycle = { agentId, starts: 0, stops: 0, disposed: 0 };
    const controller = { getSnapshot: () => ({ verified: agentId }), dispose: () => lifecycle.disposed++ };
    resources.push({ controller, lifecycle });
    return { controller, start: () => lifecycle.starts++, stop: () => lifecycle.stops++ };
  }, {
    retentionMs: 120_000,
    schedule: (callback, ms) => { const id = ++timerId; scheduled.set(id, { callback, ms }); return id; },
    cancel: (id) => { scheduled.delete(id); },
    ...options,
  });
  return { registry, resources, scheduled };
}

test("card and panel share a controller; returning before expiry reuses verified status", () => {
  const f = fixture();
  const card = f.registry.acquire("owner-a", "agent-a");
  const panel = f.registry.acquire("owner-a", "agent-a");
  assert.equal(card.controller, panel.controller);
  assert.equal(f.resources[0].lifecycle.starts, 1);
  card.release();
  card.release();
  assert.equal(f.resources[0].lifecycle.stops, 0);
  panel.release();
  assert.equal(f.resources[0].lifecycle.stops, 1);
  assert.equal(f.resources[0].lifecycle.disposed, 0);
  assert.equal(f.registry.peek("owner-a", "agent-a"), card.controller);
  assert.equal([...f.scheduled.values()][0].ms, 120_000);
  const returned = f.registry.acquire("owner-a", "agent-a");
  assert.equal(returned.controller, card.controller);
  assert.equal(f.resources.length, 1);
  assert.equal(f.scheduled.size, 0);
  assert.equal(f.resources[0].lifecycle.starts, 2);
});

test("idle expiry disposes status resources and a later visit loads a new controller", () => {
  const f = fixture();
  const first = f.registry.acquire("owner-a", "agent-a");
  first.release();
  [...f.scheduled.values()][0].callback();
  assert.equal(f.resources[0].lifecycle.disposed, 1);
  assert.equal(f.registry.peek("owner-a", "agent-a"), undefined);
  const later = f.registry.acquire("owner-a", "agent-a");
  assert.notEqual(later.controller, first.controller);
});

test("session retention stops idle polling without expiring verified status", () => {
  const f = fixture({ retentionMs: Infinity });
  const first = f.registry.acquire("owner-a", "agent-a");
  first.release();
  assert.equal(f.resources[0].lifecycle.stops, 1);
  assert.equal(f.scheduled.size, 0);
  assert.equal(f.resources[0].lifecycle.disposed, 0);
  assert.equal(f.registry.acquire("owner-a", "agent-a").controller, first.controller);
});

test("bounded session retention evicts the least recently used idle agent and preserves active observers", () => {
  const f = fixture({ retentionMs: Infinity, maxEntries: 2 });
  const active = f.registry.acquire("owner-a", "active");
  const idle = f.registry.acquire("owner-a", "idle"); idle.release();
  const replacement = f.registry.acquire("owner-a", "next");
  assert.equal(f.resources[0].lifecycle.disposed, 0);
  assert.equal(f.resources[1].lifecycle.disposed, 1);
  assert.equal(f.registry.peek("owner-a", "idle"), undefined);
  assert.equal(f.registry.peek("owner-a", "active"), active.controller);
  assert.equal(f.registry.peek("owner-a", "next"), replacement.controller);
});

test("owner changes purge cached accounts and stale releases cannot dispose the new owner's controller", () => {
  const f = fixture();
  const first = f.registry.acquire("owner-a", "same-agent-id");
  assert.equal(f.registry.peek("owner-b", "same-agent-id"), undefined);
  const second = f.registry.acquire("owner-b", "same-agent-id");
  assert.notEqual(first.controller, second.controller);
  assert.equal(f.resources[0].lifecycle.disposed, 1);
  assert.equal(f.registry.peek("owner-a", "same-agent-id"), undefined);
  first.release();
  assert.equal(f.resources[1].lifecycle.disposed, 0);
  assert.equal(f.registry.peek("owner-b", "same-agent-id"), second.controller);
  f.registry.clear();
  assert.equal(f.resources[1].lifecycle.disposed, 1);
  assert.equal(f.registry.peek("owner-b", "same-agent-id"), undefined);
  assert.throws(() => f.registry.acquire("", "agent-a"), /authenticated owner/);
});
