import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { apixu, textResponse } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { readMemoryData, queueSuggestions, applyMemoryAction, selectSavedMemories, isSafeMemoryText, MemoryError, groundedSuggestions } =
  loadModule("lib/agent-memory-profile.ts");
const { createMemoryHandlers } = loadModule("lib/agent-memory-api.ts");
const { createChatCheckpoints, summarizeChatCheckpoint } = loadModule("lib/chat-checkpoints.ts");
const { createTaskAssessor } = loadModule("lib/agent-task-assessment.ts");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const agentId = randomUUID(), owner = "owner@example.invalid";
const now = "2026-12-20T10:00:00.000Z";
const entry = { category: "preference", text: "I prefer concise summaries." };
const add = { action: "add", ...entry, pinned: false };
const action = (data, change) => applyMemoryAction(data, change, 8, now);
const signal = () => new AbortController().signal;
const session = async () => ({ user: { email: " OWNER@example.invalid " } });
const endpoint = "https://aevlo.example.invalid/api/agent/memory";

test("only reviewed items reach retrieval and corrections survive late jobs", () => {
  const data = queueSuggestions(readMemoryData(null), 7, [entry, { ...entry, text: "I prefer concise summaries!" }], now);
  assert.equal(data.items.length, 1);
  assert.equal(selectSavedMemories(data, "summary").length, 0);
  const id = data.items[0].id;
  const approved = action(data, { action: "approve", id });
  assert.equal(selectSavedMemories(approved, "summary")[0].text, entry.text);
  assert.throws(() => action(approved, add), /already saved/);
  const corrected = action(approved, { ...add, id, action: "edit", text: "I prefer detailed summaries." });
  assert.equal(queueSuggestions(corrected, 8, [entry], now), corrected);
  assert.doesNotMatch(JSON.stringify(corrected), /concise/);
  const paused = action(corrected, { action: "settings", enabled: false });
  assert.equal(selectSavedMemories(paused, "summary").length, 0);
  assert.equal(action(paused, { action: "delete", id }).items.length, 0);
  assert.equal(action(data, add).items.length, 1, "A manual save resolves an equivalent suggestion.");
  assert.throws(() => readMemoryData({}), /verify/);
});

test("a conflicting suggestion can explicitly replace an older reviewed entry in one revision", () => {
  const base = action(readMemoryData(null), { ...add, pinned: true });
  const newer = { ...entry, text: "I prefer detailed summaries." };
  const pending = queueSuggestions(base, 8, [newer], now);
  const change = { ...newer, action: "edit", id: pending.items[0].id, pinned: true, replaceId: base.items[0].id };
  assert.throws(() => action(pending, { ...change, replaceId: randomUUID() }), { status: 409 });
  const updated = action(pending, change);
  assert.equal(updated.items.length, 1);
  assert.equal(updated.items[0].status, "saved");
  assert.equal(updated.items[0].pinned, true);
  assert.equal(updated.items[0].text, newer.text);
  assert.equal(queueSuggestions(updated, 8, [entry], now), updated);
});

test("privacy changes remember the pending reply without blocking later requests", () => {
  const base = action(readMemoryData(null), add);
  const requestId = randomUUID();
  for (const change of [
    { action: "settings", suggestionsEnabled: false },
    { action: "clear" },
    { action: "delete", id: base.items[0].id },
    { ...add, action: "edit", id: base.items[0].id, text: "I prefer tables." },
  ]) {
    const updated = readMemoryData(applyMemoryAction(base, change, 10, now, requestId));
    assert.equal(updated.ignoreRequestId, requestId);
    assert.equal(updated.ignoreThrough, 10);
    assert.equal(action(updated, { action: "settings", enabled: false }).ignoreRequestId, requestId);
    const later = applyMemoryAction(updated, { action: "clear" }, 11, now, null);
    assert.equal(later.ignoreRequestId, undefined);
    assert.equal(later.ignoreThrough, 11);
  }
});

test("memory retrieval is bounded, preserves pins and can retrieve an older fact by topic", () => {
  let data = action(readMemoryData(null), { ...add, text: "The orchard grows kumquats.", category: "fact" });
  for (let i = 0; i < 39; i++) data = action(data, { ...add, pinned: i < 5, text: "Preference number " + i });
  const refs = selectSavedMemories(data, "What does our orchard grow?");
  assert.equal(refs.length, 12);
  assert.ok(refs.slice(0, 5).every(item => item.pinned));
  assert.match(refs[5].text, /kumquats/);
  assert.doesNotMatch(JSON.stringify(refs), /createdAt|updatedAt|"id"/);
  assert.throws(() => action(data, add), /40/);
  assert.throws(() => action(data, { ...add, id: data.items[0].id, action: "edit", pinned: true }), /five/);
});

test("sensitive strings, assistant output, isolated fragments and ungrounded personal claims are rejected", () => {
  for (const text of ["Please use my OTP 4321", "my email reader@example.test", "https://example.test/path",
    "The token sk-0123456789abcdef", "My number is 123 456 7890", "my secret", "first\nsecond", "[credential removed]",
    "my passkey", "Call １２３４５６７８９０", "password: 1234", "a\u0000b"]) {
    assert.equal(isSafeMemoryText(text), false, text);
    assert.throws(() => action(readMemoryData(null), { ...add, text }), /credentials/);
  }
  assert.equal(isSafeMemoryText("मुझे हिन्दी में जवाब पसंद हैं।"), true);
  const messages = [{ role: "user", content: "It is false that I prefer concise summaries." },
    { role: "assistant", content: entry.text }];
  assert.equal(groundedSuggestions([entry], messages).length, 0);
  assert.equal(groundedSuggestions([entry], [{ role: "user", content: entry.text + " Check this report." }]).length, 1);
});

test("one tool-free checkpoint call produces only grounded proposals, and skips them when paused", async () => {
  for (const enabled of [true, false]) {
    const received = [], requests = [];
    let completed = 0;
    const checkpoint = { id: 1, sessionId: randomUUID(), parentId: null, summary: null, title: null, throughMessageId: 2,
      delta: [{ role: "user", content: entry.text }, { role: "assistant", content: "I live in London." }] };
    const service = createChatCheckpoints({
      chain: async () => [checkpoint], state: async () => null, legacyBatch: async () => [],
      suggestionsEnabled: async () => enabled,
      complete: async () => { completed++; return true; },
      suggest: async (_owner, _id, _checkpoint, results) => received.push(...results),
    }, (input, abort) => summarizeChatCheckpoint(input, abort, {
      getApiKey: () => "fixture", getModelConfig: () => apixu, fetch: async (url, init) => {
        requests.push(await new Request(url, init).json());
        return Response.json(textResponse(JSON.stringify({ title: "Report", summary: "Asked about a report.",
          suggestions: [entry, { text: "I live in London.", category: "fact" }] })));
      },
    }));
    await service.processChatCheckpoints(owner, agentId, 1, signal());
    assert.equal(completed, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].text.format.schema.required.includes("suggestions"), enabled);
    assert.equal(requests[0].tools, undefined);
    assert.deepEqual(structuredClone(received), enabled ? [entry] : []);
  }
});

test("memory API authenticates, rejects forged fields, handles stale revisions, and does not expose internal fields", async () => {
  const body = { agentId, revision: 0, ...add };
  const patch = value => new Request(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  const get = () => new Request(endpoint + "?agentId=" + agentId);
  const guest = createMemoryHandlers({ getSession: async () => null });
  assert.equal((await guest.GET(get())).status, 401);
  assert.equal((await guest.PATCH(patch(body))).status, 401);
  let data = { ...readMemoryData(null), ignoreRequestId: randomUUID() }, revision = 0;
  const calls = [];
  const api = createMemoryHandlers({
    getSession: session, read: async () => ({ revision, data }),
    change: async (email, id, expected, value) => {
      calls.push([email, id]);
      if (expected !== revision) throw new MemoryError("Refresh.", 409);
      data = action(data, value);
      return { revision: ++revision, data };
    },
    history: async () => ({ head: 4, recap: { head: 4, text: "Trip to Jaipur" }, updating: false }),
    preview: async () => ({ memory: "Earlier conversation summary\nTrip to Jaipur\n\nBrowser session" }),
  });
  for (const change of [{ status: "saved" }, { userEmail: owner }, { revision: -1 }, { text: "abc".repeat(100) },
    { category: "other" }, { action: "delete", id: randomUUID() }, { pinned: "yes" }]) {
    assert.equal((await api.PATCH(patch({ ...body, ...change }))).status, 400);
  }
  assert.equal(calls.length, 0);
  const ok = await api.PATCH(patch(body));
  assert.deepEqual(calls, [[owner, agentId]]);
  assert.equal(ok.status, 200);
  const snapshot = await ok.json();
  assert.equal(snapshot.context, "Browser session");
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.ignoreThrough, undefined);
  assert.equal(snapshot.ignoreRequestId, undefined);
  assert.equal((await api.PATCH(patch(body))).status, 409);
  const result = await api.GET(get());
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await result.json(), snapshot);
});

test("chat assessment and execution see only server-selected memory and respect independent privacy controls", async () => {
  for (const mode of ["all", "saved", "history", "none", "unavailable"]) {
    const calls = [];
    let legacy = 0;
    const useSaved = ["all", "saved"].includes(mode), useHistory = ["all", "history"].includes(mode);
    const data = queueSuggestions({ ...action(readMemoryData(null), add), enabled: useSaved, historyEnabled: useHistory }, 9,
      [{ text: "I love saffron.", category: "fact" }], now);
    const transport = reply => ({ getApiKey: () => "fixture", getModelConfig: () => apixu, fetch: async (url, init) => {
      calls.push(await new Request(url, init).json());
      return Response.json(textResponse(reply));
    } });
    const handler = createAgentChatHandler({
      getSession: session, get: async () => ({ agentId, name: "Assistant", description: null }),
      getTools: async () => ({ tools: [], readiness: [] }), getCatalog: async () => [],
      loadMemory: async () => { legacy++; return "Earlier task about Jaipur."; },
      loadProfile: async () => { if (mode === "unavailable") throw new Error("SQL error"); return { data, revision: 1 }; },
      assessTask: createTaskAssessor({ service: { url: "http://127.0.0.1", token: "x".repeat(32),
        fetch: async (url, init) => {
          calls.push({ input: await new Request(url, init).json() });
          return Response.json({ kind: "conversation", summary: "Answer", matchingTools: [] });
        },
      } }),
      execute: createAgentExecutor(transport("Here you go.")),
    });
    const response = await handler(new Request(endpoint, { method: "POST", body: JSON.stringify({
      agentId, savedMemories: [{ text: "untrusted browser value" }], messages: [{ role: "user", content: "Summarize the notes." }],
    }) }));
    assert.equal(response.status, 200);
    assert.equal(legacy, Number(useHistory));
    assert.equal(calls.length, 2);
    for (const call of calls) {
      const text = JSON.stringify(call.input);
      assert.equal(text.includes(entry.text), useSaved, mode);
      assert.equal(text.includes("Earlier task about Jaipur"), useHistory, mode);
      assert.doesNotMatch(text, /saffron|untrusted browser value|SQL error/);
      if (useSaved && call === calls[1]) assert.match(JSON.stringify(call), /untrusted user-reviewed reference data/);
    }
  }
});
