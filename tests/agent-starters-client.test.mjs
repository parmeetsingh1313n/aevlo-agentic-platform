import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const id = "ba6a173d-2b58-4487-ad21-4b9dcf5a8ea0";
const details = { name: "GLA Attendance", description: "Check attendance by subject." };
const starters = [
  { title: "Check attendance", prompt: "Check my GLA attendance by subject." },
  { title: "Schedule a check", prompt: "Help me configure a scheduled attendance check." },
  { title: "Review my subjects", prompt: "Show which subjects need my attention." },
];
function storage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values };
}
const forbiddenFetch = async () => { throw new Error("A matching cache or generic agent must not call the model."); };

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
  assert.equal(readCachedAgentStarters(id, { ...details, description: "Check exam results." }, cache), null);
  assert.deepEqual(plain(await prepareAgentStarters(id, details, { storage: cache, fetch: forbiddenFetch })), starters);
});

test("generic agents keep the defaults without a model request", async () => {
  const { prepareAgentStarters, readCachedAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  let requests = 0;
  const result = await prepareAgentStarters(id, { name: "Agent", description: "" }, { storage: cache, fetch: async () => { requests++; return Response.json({ starters }); } });
  assert.deepEqual(plain(result).map((item) => item.title), ["Plan my day", "Make a clear brief", "Explore an idea"]);
  assert.equal(requests, 0);
  assert.equal(readCachedAgentStarters(id, { name: "Agent", description: "" }, cache)[1].prompt, "Help me turn these notes into a concise brief:\n\n");
});

test("corrupt cache and failed or malformed model responses cannot break an already-created agent", async () => {
  const { prepareAgentStarters, readCachedAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  cache.setItem(`agent-starters:v1:${id}`, "{invalid JSON");
  assert.equal(readCachedAgentStarters(id, details, cache), null);
  for (const fetch of [async () => { throw new TypeError("Network unavailable"); },
    async () => Response.json({ error: "Unavailable" }, { status: 503 }),
    async () => Response.json({ starters: [starters[0]] }),
  ]) {
    const result = await prepareAgentStarters(id, details, { storage: storage(), fetch });
    assert.deepEqual(plain(result).map((item) => item.title), ["Plan my day", "Make a clear brief", "Explore an idea"]);
  }
});

test("blocked browser storage still returns generated suggestions", async () => {
  const { prepareAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const blocked = { getItem() { throw new Error("Blocked"); }, setItem() { throw new Error("Quota exceeded"); } };
  const result = await prepareAgentStarters(id, details, { storage: blocked, fetch: async () => Response.json({ starters, source: "model" }) });
  assert.deepEqual(plain(result), starters);
});

test("temporary fallback avoids immediate duplicate requests but permits regeneration after recovery", async () => {
  const { prepareAgentStarters } = loadModule("lib/agent-starters-client.ts");
  const cache = storage();
  let requests = 0;
  const failed = async () => { requests++; return Response.json({ error: "Unavailable" }, { status: 503 }); };
  await prepareAgentStarters(id, details, { storage: cache, fetch: failed });
  await prepareAgentStarters(id, details, { storage: cache, fetch: failed });
  assert.equal(requests, 1, "Showing the new workspace must not immediately repeat failed generation.");
  const key = `agent-starters:v1:${id}`;
  const entry = JSON.parse(cache.getItem(key));
  assert.ok(entry.expiresAt > Date.now(), "Transient fallback must have a finite cooldown.");
  entry.expiresAt = Date.now() - 1;
  cache.setItem(key, JSON.stringify(entry));
  const result = await prepareAgentStarters(id, details, { storage: cache, fetch: async () => { requests++; return Response.json({ starters, source: "model" }); } });
  assert.deepEqual(plain(result), starters);
  assert.equal(requests, 2);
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
