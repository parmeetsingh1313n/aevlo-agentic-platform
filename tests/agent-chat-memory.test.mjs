import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatMemoryLoader } = loadModule("lib/agent-chat-memory.ts");
const { MAX_AGENT_MEMORY_LENGTH } = loadModule("lib/agent-memory-context.ts");
const { MAX_PREVIEW_MESSAGES } = loadModule("lib/agent-preview.ts");

function makeArchive(count, content = index => `turn-${index}`) {
  return Array.from({ length: count }, (_, index) => ({ id: index + 1, role: index % 2 ? "assistant" : "user", content: content(index + 1) }));
}

function memoryRepository(archive, initialState = null) {
  let state = initialState ? structuredClone(initialState) : null;
  const saves = [];
  const repository = {
    readState: async () => state ? structuredClone(state) : null,
    readBatch: async (_email, _agentId, afterId) => archive.filter(message => message.id > afterId).slice(0, MAX_PREVIEW_MESSAGES + 1),
    readRecent: async () => archive.slice(-24).map(({ role, content }) => ({ role, content })),
    save: async (_email, _agentId, expectedThroughId, next) => {
      saves.push({ expectedThroughId, next: structuredClone(next) });
      if ((state?.throughId ?? null) !== expectedThroughId) return false;
      state = structuredClone(next);
      return true;
    },
  };
  return { repository, saves, getState: () => state && structuredClone(state), setState: value => { state = structuredClone(value); } };
}

const signal = () => new AbortController().signal;

test("the latest browser objective and outcome survive a lossy compactor within the shared context limit", async () => {
  const latestBrowser = "Local Playwright session ended. Check shipping. " + "detail ".repeat(840)
    + "18 deliveries. password=private-value";
  const archive = makeArchive(2, index => index === 1 ? latestBrowser : "discussion ".repeat(1300));
  archive[0].role = "assistant";
  const fixture = memoryRepository(archive);
  const load = createAgentChatMemoryLoader({
    repository: { ...fixture.repository, readState: async () => ({ throughId: null, summary: "", ...fixture.getState(), latestBrowser }) },
    summarize: async () => "Other facts. " + "x".repeat(8980),
  });
  for (let i = 0; i < 2; i++) {
    const context = await load("owner@example.test", "agent-1", signal());
    assert.match(context, /Other facts[\s\S]+Local Playwright[\s\S]+Check shipping[\s\S]+18 deliveries/);
    assert.doesNotMatch(context, /private-value/);
    assert.ok(context.length <= MAX_AGENT_MEMORY_LENGTH);
  }
  assert.equal(fixture.saves.length, 1);
  const saved = fixture.getState();
  assert.match(saved.summary, /Other facts[\s\S]+Local Playwright[\s\S]+Check shipping[\s\S]+18 deliveries/);
  assert.doesNotMatch(saved.summary, /private-value/);
  assert.ok(saved.summary.length <= 9000);
});

test("a future session stays out of a checkpoint until its own batch is compacted", async () => {
  const latestBrowser = "Cloud Steel session ended. The booking was unconfirmed.";
  const archive = [...makeArchive(MAX_PREVIEW_MESSAGES), { id: MAX_PREVIEW_MESSAGES + 1, role: "assistant", content: latestBrowser }];
  const fixture = memoryRepository(archive, { throughId: null, summary: "", latestBrowser });
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async () => "Summary of older messages" });
  assert.match(await load("owner@example.test", "agent-1", signal()), /booking was unconfirmed/);
  assert.doesNotMatch(fixture.getState().summary, /Cloud Steel/);
});

test("archived browser commands redact secrets before a compaction request and after its response", async () => {
  const details = 'Password is "red;green blue".\nOTP 245319\ncard 4111 1111 1111 1111\nsk-abcdefghijklm\n{"refresh_token":"never-log"}';
  const secrets = /green blue|245319|4111|abcdefghijklm|never-log/;
  const archive = makeArchive(2, index => index === 1 ? details : "discussion ".repeat(1300));
  const fixture = memoryRepository(archive);
  let received;
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async (_previous, messages) => {
    received = messages[0].content;
    return "The user signed in.\n" + details;
  } });
  const context = await load("owner@example.test", "agent-1", signal());
  assert.doesNotMatch(received, secrets);
  assert.doesNotMatch(fixture.getState().summary, secrets);
  assert.doesNotMatch(context, secrets);
});

test("short archived history is supplied verbatim after sensitive details are redacted", async () => {
  const archive = [
    { id: 1, role: "user", content: "Please remember user@example.test and password=private-value." },
    { id: 2, role: "assistant", content: "The report is available at https://reports.example.test/?token=hidden-value." },
  ];
  let summaries = 0;
  const { repository } = memoryRepository(archive);
  const load = createAgentChatMemoryLoader({ repository, summarize: async () => { summaries++; return "unexpected"; } });
  const result = await load("owner@example.test", "agent-1", signal());
  assert.match(result, /Please remember/);
  assert.match(result, /The report is available/);
  assert.doesNotMatch(result, /user@example\.test|private-value|hidden-value/);
  assert.equal(summaries, 0);
});

test("large archives compact in bounded batches and retain a recent verbatim excerpt", async () => {
  const archive = makeArchive(MAX_PREVIEW_MESSAGES * 2 + 5);
  const fixture = memoryRepository(archive);
  const summarizedThrough = [];
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async (previous, messages) => {
    summarizedThrough.push(messages.at(-1).id);
    return `${previous}${previous ? "\n" : ""}Summary through ${messages.at(-1).id}`;
  } });

  for (let call = 0; call < 20 && (fixture.getState()?.throughId ?? 0) < archive.length - MAX_PREVIEW_MESSAGES; call++) {
    const context = await load("owner@example.test", "agent-1", signal());
    assert.ok(context.length <= MAX_AGENT_MEMORY_LENGTH);
  }

  assert.ok(summarizedThrough.length > 1);
  assert.ok(summarizedThrough.every((id, index) => index === 0 || id > summarizedThrough[index - 1]));
  assert.ok((fixture.getState()?.throughId ?? 0) >= archive.length - MAX_PREVIEW_MESSAGES);
  assert.match(await load("owner@example.test", "agent-1", signal()), new RegExp(`turn-${archive.length}`));
});

test("a failed summary leaves its checkpoint untouched and the same batch is retried later", async () => {
  const archive = makeArchive(MAX_PREVIEW_MESSAGES + 8);
  const fixture = memoryRepository(archive);
  let attempts = 0;
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async (_previous, messages) => {
    attempts++;
    if (attempts === 1) throw new Error("provider unavailable");
    return `Saved through ${messages.at(-1).id}`;
  } });

  const first = await load("owner@example.test", "agent-1", signal());
  assert.equal(fixture.getState(), null);
  assert.match(first, /turn-/);
  const second = await load("owner@example.test", "agent-1", signal());
  assert.equal(fixture.getState().throughId, MAX_PREVIEW_MESSAGES);
  assert.match(second, new RegExp(`Saved through ${MAX_PREVIEW_MESSAGES}`));
  assert.equal(attempts, 2);
});

test("a stale compare-and-swap checkpoint refreshes to the winner instead of returning a losing summary", async () => {
  const archive = makeArchive(MAX_PREVIEW_MESSAGES + 5);
  const fixture = memoryRepository(archive, { throughId: 0, summary: "previous checkpoint" });
  const save = fixture.repository.save;
  fixture.repository.save = async (...args) => {
    fixture.setState({ throughId: MAX_PREVIEW_MESSAGES + 1, summary: "concurrent winning checkpoint" });
    return save(...args);
  };
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async () => "losing checkpoint" });

  const result = await load("owner@example.test", "agent-1", signal());
  assert.match(result, /concurrent winning checkpoint/);
  assert.doesNotMatch(result, /losing checkpoint/);
});

test("recent archived excerpts stay within the model memory budget", async () => {
  const archive = makeArchive(MAX_PREVIEW_MESSAGES + 1, index => `turn-${index} ${"detail ".repeat(1_000)}`);
  const fixture = memoryRepository(archive, { throughId: 0, summary: "older facts" });
  const load = createAgentChatMemoryLoader({ repository: fixture.repository, summarize: async () => "updated older facts" });
  const result = await load("owner@example.test", "agent-1", signal());
  assert.ok(result.length <= MAX_AGENT_MEMORY_LENGTH);
  assert.match(result, /updated older facts/);
});
