import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const id = "ba6a173d-2b58-4487-ad21-4b9dcf5a8ea0";
const details = { name: "GLA Attendance", description: "Check attendance by subject." };
const starters = [
  { title: "Check attendance", prompt: "Check my GLA attendance by subject. Highlight missing classes." },
  { title: "Schedule a check", prompt: "Help me configure a scheduled attendance check." },
  { title: "Review my subjects", prompt: "Show which subjects need my attention by comparing attendance rates." },
];
function storage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key), values };
}
const forbiddenFetch = async () => { throw new Error("A matching cache must not call the model."); };

test("generated starters are cached by workspace and reused without another provider request", async () => {
  const { prepareAgentStarters, readCachedAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  let body;
  const generated = await prepareAgentStarters(id, details, { storage: cache, fetch: async (url, options) => {
    assert.equal(url, "/api/agent/starters");
    body = JSON.parse(options.body);
    return Response.json({ starters, source: "model" });
  } });
  assert.deepEqual(body, { agentId: id });
  assert.deepEqual(plain(generated), starters);
  assert.deepEqual(plain(readCachedAgentStarters(id, details, cache)), starters);
  assert.equal(readCachedAgentStarters("a0954015-65b8-46f3-a272-20f52c9e3298", details, cache), null);
  assert.deepEqual(plain(await prepareAgentStarters(id, details, { storage: cache, fetch: forbiddenFetch })), starters);
  assert.equal(readCachedAgentStarters(id, { ...details, description: "Check exam results." }, cache), null);
  assert.equal(cache.values.size, 0);
});

test("matching legacy cache entries are purged before requesting even a name-only agent", async () => {
  const { prepareAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  const key = `agent-starters:v1:${id}`;
  cache.setItem(key, JSON.stringify({ signature: JSON.stringify(["Agent", ""]), starters }));
  let requests = 0;
  const result = await prepareAgentStarters(id, { name: "Agent", description: "" }, { storage: cache, fetch: async () => { requests++; return Response.json({ starters, source: "model" }); } });
  assert.deepEqual(plain(result), starters);
  assert.equal(requests, 1);
  assert.equal(cache.getItem(key), null);
});

test("corrupt cache and failed or malformed model responses cannot break an already-created agent", async () => {
  const { prepareAgentStarters, readCachedAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  cache.setItem(`agent-starters:v2:${id}`, "{invalid JSON");
  assert.equal(readCachedAgentStarters(id, details, cache), null);
  for (const fetch of [async () => { throw new TypeError("Network unavailable"); },
    async () => Response.json({ error: "Unavailable" }, { status: 503 }),
    async () => Response.json({ starters: [starters[0]] }),
  ]) {
    await assert.rejects(prepareAgentStarters(id, details, { storage: cache, fetch }));
    assert.equal(cache.values.size, 0);
  }
});

test("blocked browser storage still returns generated suggestions", async () => {
  const { prepareAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const blocked = { getItem() { throw new Error("Blocked"); }, setItem() { throw new Error("Quota exceeded"); } };
  const result = await prepareAgentStarters(id, details, { storage: blocked, fetch: async () => Response.json({ starters, source: "model" }) });
  assert.deepEqual(plain(result), starters);
});

test("creation handoff caches only complete sets and starting a conversation deletes just that workspace", async () => {
  const { cacheAgentStarters, clearAgentStarters, readCachedAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  const other = "a0954015-65b8-46f3-a272-20f52c9e3298";
  assert.equal(cacheAgentStarters(id, details, starters.slice(0, 2), cache), null);
  assert.equal(cache.values.size, 0);
  cacheAgentStarters(id, details, starters, cache);
  cacheAgentStarters(other, details, starters, cache);
  clearAgentStarters(id, cache);
  assert.equal(readCachedAgentStarters(id, details, cache), null);
  assert.deepEqual(plain(readCachedAgentStarters(other, details, cache)), starters);
});

test("unmount cancellation prevents late cache writes and navigation-ready results", async () => {
  const { prepareAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  const controller = new AbortController();
  let finish;
  const pending = prepareAgentStarters(id, details, { storage: cache, signal: controller.signal, fetch: () => new Promise((resolve) => { finish = resolve; }) });
  controller.abort();
  finish(Response.json({ starters, source: "model" }));
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(cache.values.size, 0);
});
