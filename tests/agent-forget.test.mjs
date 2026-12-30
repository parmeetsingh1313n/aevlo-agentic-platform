import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { applyMemoryAction, readMemoryData, queueSuggestions, selectSavedMemories, memoryRequest } =
  loadModule("lib/agent-memory-profile.ts");
const { createMemoryHandlers } = loadModule("lib/agent-memory-api.ts");
const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { createChatCheckpoints } = loadModule("lib/chat-checkpoints.ts");
const { createAgentChatMemoryLoader } = loadModule("lib/agent-chat-memory.ts");
const { methodPicker } = loadModule("lib/agent-method-picker.ts");
const { memoryFilter } = loadModule("lib/memory-exclusions.ts");
const owner = "qa@example.invalid", agentId = randomUUID(), sessionId = randomUUID();
const now = "2026-01-01T00:00:00.000Z";
const change = (data, action) => applyMemoryAction(data, action, 12, now);
const preference = { text: "I prefer replies in Hindi.", category: "preference" };
const keep = "Use tables for reports.";
const old = "The user wants responses in HINDI! Keep the budget under $70.";
const context = "The project is called Sundial.";
const getSession = async () => ({ user: { email: owner } });
const signal = () => new AbortController().signal;
const get = async () => ({ agentId, name: "Assistant", description: null });
const endpoint = "https://example.invalid/api/agent/memory";
const create = (text, data = readMemoryData(null)) => change(data, { action: "add", text, category: "preference", pinned: true });
const saved = create(preference.text, create(keep));
const id = saved.items[0].id;
const forget = { action: "forget", id, aliases: ["Hindustani"] };
const forgotten = () => readMemoryData(change(saved, forget));
const check = value => assert.doesNotMatch(JSON.stringify(value), /hindi|hindustani|हिंदी|हिन्दी|exclusions|ignoreThrough/i);

test("forget is a separate, owner-selected operation and leaves no plain text copy in the profile", () => {
  assert.ok(memoryRequest.safeParse({ ...forget, agentId, revision: 7 }).success);
  for (const extra of [{ text: "forged" }, { aliases: [""] }, { aliases: ["test@example.com"] }, { aliases: Array(6).fill("words") }])
    assert.equal(memoryRequest.safeParse({ ...forget, ...extra, agentId, revision: 7 }).success, false);
  const data = forgotten();
  assert.doesNotMatch(JSON.stringify(data), /Hindi|Hindustani/i);
  assert.equal(data.items.length, 1);
  assert.equal(selectSavedMemories(data, "Report")[0].text, keep);
  assert.throws(() => change(data, forget), { status: 409 });
  const repeated = ["I prefer replies in Hindi!", "मुझे हिन्दी में जवाब पसंद हैं।", "Hindustani please."];
  for (const text of repeated) {
    const proposal = [{ ...preference, text }];
    assert.equal(queueSuggestions(data, 99, proposal, now).items.length, 1);
    assert.equal(queueSuggestions(change(data, { action: "clear" }), 99, proposal, now).items.length, 0);
    const onlyDeleted = change(saved, { action: "delete", id });
    assert.equal(queueSuggestions(onlyDeleted, 99, proposal, now).items.length, 2);
  }
  assert.equal(queueSuggestions(data, 13, [{ ...preference, text: "I like English." }], now).items.length, 2);
  assert.throws(() => change(saved, { ...forget, id: randomUUID() }), { status: 409 });
  const pending = queueSuggestions(saved, 13, [{ ...preference, text: "I like English." }], now);
  assert.throws(() => change(pending, { ...forget, id: pending.items[0].id }), { status: 409 });
});

test("the memory endpoint filters the recap and archive without returning private matching data", async () => {
  const data = forgotten();
  const api = createMemoryHandlers({ getSession, read: async () => ({ data, revision: 4 }),
    history: async () => ({ head: 1, sessionId, firstActive: 1, updating: false, recap: { head: 1, text: old } }),
    preview: async () => ({ memory: "Earlier conversation summary\n" + old + "\n\nHindustani preferred. " + context }) });
  const result = await api.GET(new Request(endpoint + "?agentId=" + agentId));
  assert.equal(result.status, 200);
  const snapshot = await result.json();
  check(snapshot);
  assert.match(snapshot.recap.text, /budget/);
  assert.equal(snapshot.context, context);
});

test("active history, historical context and browser inputs are filtered even with chat context disabled", async () => {
  for (const mode of ["legacy", "checkpoint", "off", "unavailable"]) {
    const calls = [];
    const data = { ...forgotten(), historyEnabled: mode !== "off" };
    const latest = "Please research this report.";
    const messages = [{ role: "user", content: preference.text }, { role: "assistant", content: "हिंदी में लिखूँगा।" },
      { role: "user", content: context }, { role: "assistant", content: "Got it." }, { role: "user", content: latest }];
    const original = structuredClone(messages);
    const handler = createAgentChatHandler({
      getSession, get,
      loadProfile: async () => { if (mode === "unavailable") throw new Error("Unavailable"); return { data }; },
      reserveHistory: async () => ({ requestId: randomUUID(), memoryHead: mode === "checkpoint" ? 10 : undefined,
        history: { sessionId, messages: messages.map((m,i) => ({ id: i+1, text: m.content, role: m.role })) } }),
      loadMemory: async () => old,
      loadCheckpoint: async () => ({ memory: old, throughMessageId: 0 }),
      assessTask: async (turns, info) => { calls.push({ turns, info }); return { kind: "task", summary: "Research", matchingTools: [], requestedMode: "playwright" }; },
      getBrowserTools: async (email, id, mode, abort, memory) => { calls.push({ memory }); return [{}]; },
      execute: async (agent, turns, abort, tools, info) => { calls.push({ turns, info }); return "Done."; },
    });
    const result = await handler(new Request(endpoint, { method: "POST", body: JSON.stringify({ agentId, messages }) }));
    assert.equal(result.status, 200);
    assert.equal(calls.length, 3);
    check(calls);
    assert.deepEqual(messages, original);
    assert.equal(calls[2].turns.at(-1).content, latest);
    assert.equal(JSON.stringify(calls).includes("Sundial"), mode !== "unavailable");
    assert.equal(JSON.stringify(calls).includes("budget"), mode === "legacy" || mode === "checkpoint");
  }
});

test("queued and future summaries filter parent, title and delta and keep unrelated content", async () => {
  const data = forgotten();
  const rows = [
    { id: 13, sessionId, summary: old, title: "Hindi replies", throughMessageId: 2, delta: null },
    { id: 14, parentId: 13, sessionId, summary: null, title: null, throughMessageId: 4,
      delta: [{ role: "user", content: preference.text }, { role: "assistant", content: "Hindustani. " + context }] },
  ];
  const inputs = [], outputs = [];
  const service = createChatCheckpoints({
    chain: async () => structuredClone(rows), state: async () => ({ latestBrowser: "Hindi. Keep this browser note." }),
    profile: async () => data, complete: async (email, id, row, output) => { outputs.push(output); return true; },
  }, async input => { inputs.push(input); return { summary: old, title: "Hindi replies", suggestions: [preference] }; });
  await service.processChatCheckpoints(owner, agentId, 14, signal());
  assert.equal(inputs.length, 1);
  assert.equal(outputs.length, 1);
  check([inputs, outputs]);
  assert.match(JSON.stringify(inputs), /Sundial/);
  const view = await service.loadCheckpointContext(owner, agentId, 14, randomUUID(), signal(), 1, data);
  check(view);
  assert.match(view.memory, /budget[\s\S]*Sundial[\s\S]*browser note/);
  assert.equal(rows[1].delta[0].content, preference.text);
});

test("legacy compaction never receives the ignored detail or saves it again", async () => {
  let sent, written;
  const load = createAgentChatMemoryLoader({
    repository: {
      readState: async () => ({ throughId: 4, summary: old, latestBrowser: "Report in Hindi." }),
      readBatch: async () => [{ id: 5, role: "user", content: preference.text + " " + context.repeat(600) }],
      readRecent: async () => [{ role: "user", content: old }],
      save: async (email, id, through, next) => { written = next; return true; },
    },
    summarize: async (previous, messages) => { sent = { previous, messages }; return old; },
  });
  const result = await load(owner, agentId, signal(), forgotten());
  assert.ok(sent && written);
  check([sent, written, result]);
  assert.match(result, /budget/);
});

test("matching saved entries stay inspectable, while pending suggestions and even pinned duplicates are excluded", async () => {
  const duplicate = "Hindi for travel reports.";
  const pending = queueSuggestions(create(duplicate, saved), 19, [{ ...preference, text: "Use Hindustani." }], now);
  const data = change(pending, forget);
  assert.deepEqual(Array.from(data.items, item => item.text), [duplicate, keep]);
  assert.deepEqual(Array.from(selectSavedMemories(data, duplicate), item => item.text), [keep]);
  assert.throws(() => create("Answer in Hindi.", data), { status: 400 });
  const api = createMemoryHandlers({ getSession, read: async () => ({ data, revision: 3 }),
    history: async () => ({ head: 0, sessionId, updating: false, recap: null }), preview: async () => ({ memory: "" }) });
  const snapshot = await (await api.GET(new Request(endpoint + "?agentId=" + agentId))).json();
  assert.deepEqual(snapshot.excludedIds, [data.items[0].id]);
  assert.equal(snapshot.exclusions, undefined);
});

test("a forgotten multi-word detail is removed before clipping, preserving unrelated sentences", async () => {
  const profile = create("I live in Lake City.");
  const data = change(profile, { action: "forget", id: profile.items[0].id });
  const filter = memoryFilter(data);
  assert.equal(filter.clean("Visit the lake. Pack a tent."), "Visit the lake. Pack a tent.");
  assert.equal(filter.clean("I live in LAKE-City! Pack a tent."), "Pack a tent.");
  assert.equal(filter.clean("City near the lake. Pack a tent."), "Pack a tent.");
  const outputs = [];
  const service = createChatCheckpoints({
    profile: async () => data, state: async () => ({ summary: "Lake " + "x ".repeat(4800) + " City." }),
    legacyBatch: async () => [{ role: "user", content: "Lake " + "y ".repeat(6500) + " City. Pack a tent." }],
    chain: async () => [{ id: 1, parentId: null, sessionId, summary: null, delta: [{ role: "user", content: "Any news?" }] }],
    complete: async () => true,
  }, async input => { outputs.push(input.previousSummary); return { summary: "Packed.", title: "Packing" }; });
  await service.processChatCheckpoints(owner, agentId, 1, signal());
  assert.equal(outputs.length, 1);
  assert.doesNotMatch(outputs[0], /Lake|City/i);
  assert.match(outputs[0], /Pack a tent/);
});

test("an in-flight checkpoint rechecks the profile and an entirely excluded follow-up needs no model call", async () => {
  let current = saved;
  const outputs = [];
  let calls = 0;
  const service = createChatCheckpoints({
    profile: async () => current,
    chain: async () => [
      { id: 1, sessionId, summary: context, title: "Project" },
      ...[2, 3].map(id => ({ id, parentId: id - 1, sessionId, summary: null, delta: [{ role: "user", content: preference.text }] })),
    ],
    complete: async (email, id, row, result) => { outputs.push(result); return true; },
  }, async () => {
    calls++;
    current = forgotten();
    return { title: "Hindi", summary: old, suggestions: [preference] };
  });
  await service.processChatCheckpoints(owner, agentId, 3, signal());
  assert.equal(calls, 1);
  assert.equal(outputs.length, 2);
  check(outputs);
  assert.match(outputs[1].summary, /budget/);
});

const send = (handler, payload) => handler(new Request(endpoint, { method: "POST", body: JSON.stringify({ agentId, ...payload }) }));
test("unfinished tasks, previous method choices and pending tool continuations cannot resume with excluded instructions", async () => {
  const choice = methodPicker({ summary: "Report" }).executionChoice;
  const messages = [{ role: "user", content: preference.text }];
  let dispatched = 0;
  for (const [deps, payload] of [
    [{ getActiveExecution: async () => ({ mode: "automatic", summary: "Report", scope: preference.text }) },
      { messages: [{ role: "user", content: "Finish and send it." }] }],
    [{ getExecutionChoice: async () => ({ choice, userInstructions: [preference.text], messages: [] }) },
      { executionChoiceId: choice.id, executionMode: "automatic" }],
    [{ getContinuation: async () => ({ messages, requiredTools: ["calendar"] }),
      getCatalog: async () => [{ slug: "calendar", isActive: true }],
      getTools: async () => ({ tools: [], readiness: [{ slug: "calendar", enabled: true, connection: "ready" }] }),
      takeContinuation: async () => { dispatched++; } }, { continuationId: randomUUID() }],
  ]) {
    const handler = createAgentChatHandler({ getSession, get, ...deps, loadProfile: async () => ({ data: forgotten() }),
      execute: async () => { dispatched++; return "Unexpected."; } });
    const response = await send(handler, payload);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /excluded information/);
  }
  assert.equal(dispatched, 0);
});

test("new method choices keep unrelated historical context, and a fresh explicit mention applies to its own turn", async () => {
  const calls = [];
  const choice = methodPicker({ summary: "Report" }).executionChoice;
  const messages = [{ role: "user", content: old }, { role: "assistant", content: "Okay." }, { role: "user", content: "Get the report." }];
  const handler = createAgentChatHandler({ getSession, get, loadProfile: async () => ({ data: forgotten() }),
    getExecutionChoice: async () => ({ choice, messages, userInstructions: [old, "Get the report."] }),
    execute: async (agent, turns, abort, tools, info) => { calls.push({ turns, info }); return "Done."; } });
  assert.equal((await send(handler, { executionChoiceId: choice.id, executionMode: "automatic" })).status, 200);
  check(calls);
  assert.match(calls[0].info.executionTask.scope, /budget/);
  assert.equal((await send(handler, { messages: [{ role: "user", content: preference.text }] })).status, 200);
  assert.equal(calls[1].turns[0].content, preference.text);
});
