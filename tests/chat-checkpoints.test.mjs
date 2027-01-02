import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
import { apixu, textResponse, functionResponse } from "./helpers/agent-responses.mjs";

const { createChatCheckpoints, summarizeChatCheckpoint } = loadModule("lib/chat-checkpoints.ts");
const { CHECKPOINT_BATCH_SIZE } = loadModule("db/chat-checkpoints.ts");
const { MAX_AGENT_MEMORY_LENGTH } = loadModule("lib/agent-memory-context.ts");
const owner = "owner@example.test", agent = "agent-1";
const signal = () => new AbortController().signal;
const turn = (id, sessionId = "first", parentId = id === 1 ? null : id - 1) => ({
  id, sessionId, parentId, throughMessageId: id * 2, summary: null, title: null,
  delta: [{ role: "user", content: `question-${id}` }, { role: "assistant", content: `answer-${id}` }],
});
const finished = (id, summary, title = "First session") => ({ ...turn(id), summary, title, delta: null });
function fixture(rows, options = {}) {
  const saved = [];
  const store = {
    async chain(email, agentId, id) {
      assert.equal(email, owner); assert.equal(agentId, agent);
      const chain = [];
      let row = rows.find(item => item.id === id);
      while (row) {
        chain.unshift(structuredClone(row));
        if (row.summary) break;
        row = rows.find(item => item.id === row.parentId);
      }
      return chain;
    },
    async complete(email, agentId, item, value) {
      assert.equal(email, owner); assert.equal(agentId, agent);
      const row = rows.find(entry => entry.id === item.id);
      if (row.summary) return false;
      Object.assign(row, value, { delta: null });
      saved.push(row.id);
      return true;
    },
    state: async () => null, legacyBatch: async () => [], recentLegacy: async () => assert.fail("Unexpected recent read"),
    ...options,
  };
  return { store, saved, rows };
}

test("pending ancestors are processed once, oldest first, with a fresh title on a new session or branch", async () => {
  const { store, rows, saved } = fixture([turn(1), turn(2), turn(3, "second"), turn(4, "branch", 1)]);
  const inputs = [];
  const { processChatCheckpoints: run } = createChatCheckpoints(store, async input => {
    inputs.push(input);
    return { title: `Title ${inputs.length}`, summary: `Cumulative ${inputs.length}` };
  });
  await Promise.all([run("  OWNER@example.test ", agent, 2, signal()), run(owner, agent, 3, signal())]);
  await run(owner, agent, 3, signal());
  await run(owner, agent, 4, signal());
  assert.deepEqual(saved, [1, 2, 3, 4]);
  assert.deepEqual(inputs.map(input => input.previousSummary), ["", "Cumulative 1", "Cumulative 2", "Cumulative 1"]);
  assert.deepEqual(inputs.map(input => input.previousSessionTitle), [null, "Title 1", null, null]);
  assert.deepEqual(inputs.map(input => input.messages.at(-1).content), ["answer-1", "answer-2", "answer-3", "answer-4"]);
  assert.ok(rows.every(row => row.delta === null));
});

test("a lost CAS uses the winning cumulative summary and title for subsequent work", async () => {
  const { store, rows, saved } = fixture([turn(1), turn(2)]);
  const inputs = [];
  const { processChatCheckpoints: run } = createChatCheckpoints(store, async input => {
    inputs.push(input);
    if (inputs.length === 1) rows[0] = finished(1, "Winner", "Winning topic");
    return { title: "Local topic", summary: "Local summary" };
  });
  await run(owner, agent, 2, signal());
  assert.deepEqual(saved, [2]);
  assert.equal(inputs[1].previousSummary, "Winner");
  assert.equal(inputs[1].previousSessionTitle, "Winning topic");
});

test("a failed parent stays pending, avoids leaking provider details and retries in bounded batches", async t => {
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const size = CHECKPOINT_BATCH_SIZE + 2;
  const { store, rows, saved } = fixture(Array.from({ length: size }, (_, i) => turn(i + 1)));
  let calls = 0;
  const { processChatCheckpoints: run } = createChatCheckpoints(store, async () => {
    if (++calls === 1) throw new Error("private-provider-text");
    return { title: "History", summary: "Facts" };
  });
  await run(owner, agent, size, signal());
  assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(warnings), /private-provider-text/);
  assert.ok(rows.every(row => row.delta));
  await run(owner, agent, size, signal());
  assert.equal(saved.length, CHECKPOINT_BATCH_SIZE);
  await run(owner, agent, size, signal());
  assert.equal(saved.length, size);
});

test("cancellation after generation cannot erase a pending turn", async () => {
  const stop = new AbortController();
  const { store, rows } = fixture([turn(1)]);
  const { processChatCheckpoints: run } = createChatCheckpoints(store, async () => {
    stop.abort();
    return { title: "Cancelled", summary: "Incomplete" };
  });
  await run(owner, agent, 1, stop.signal);
  assert.deepEqual(rows[0], turn(1));
});

test("damaged history stays untouched while valid descendants and active replies remain usable", async () => {
  const { store, saved } = fixture([finished(1, "Last good summary"), { ...turn(2), delta: null },
    { ...turn(3), delta: [null, { role: "system", content: "Bad role" }] }, turn(4)]);
  const inputs = [];
  const service = createChatCheckpoints(store, async input => {
    inputs.push(input);
    return { title: "Useful history", summary: "Later facts" };
  });
  const context = await service.loadCheckpointContext(owner, agent, 4, "new", signal());
  assert.match(context.memory, /Last good summary[\s\S]+answer-4/);
  assert.doesNotMatch(context.memory, /Bad role/);
  await service.processChatCheckpoints(owner, agent, 4, signal());
  assert.deepEqual(saved, [4]);
  assert.equal(inputs[0].previousSummary, "Last good summary");
});

test("redaction expanding a valid turn past the history limit still yields a bounded checkpoint", async () => {
  const first = turn(1);
  first.delta = Array.from({ length: 5 }, () => ({ role: "assistant", content: "a@b.co ".repeat(1600) }));
  first.delta.push({ role: "assistant", content: "Current outcome" });
  const { store, saved } = fixture([first]);
  let input;
  const service = createChatCheckpoints(store, async value => {
    input = value;
    return { title: "Saved notes", summary: "Current outcome" };
  });
  await service.processChatCheckpoints(owner, agent, 1, signal());
  assert.deepEqual(saved, [1]);
  assert.equal(input.messages.at(-1).content, "Current outcome");
  assert.ok(input.messages.reduce((total, row) => total + row.content.length, 0) <= 64_000);
  assert.doesNotMatch(JSON.stringify(input), /a@b\.co/);
});

test("foreground context skips active pending messages and returns only the matching session's completed cutoff", async () => {
  const prior = turn(2);
  prior.delta[1].content += " private@example.com";
  const browser = "Cloud Steel session ended. Check orders. " + "detail ".repeat(800) + "Three shipments pending. password=hidden";
  const { store } = fixture([finished(1, "Existing summary"), prior, turn(3, "second")], {
    state: async () => ({ summary: "Legacy summary", throughId: 12, latestBrowser: browser }),
    legacyBatch: async () => assert.fail("Never replay the archive after a completed checkpoint."),
  });
  const { loadCheckpointContext: read } = createChatCheckpoints(store, async () => assert.fail("Reads must not run the model."));
  const active = await read(owner, agent, 2, "first", signal());
  assert.equal(active.throughMessageId, 2);
  assert.doesNotMatch(active.memory, /answer-2|question-2/);
  const resumed = await read(owner, agent, 2, "first", signal(), 5);
  assert.match(resumed.memory, /answer-2/);
  const next = await read(owner, agent, 3, "second", signal());
  assert.equal(next.throughMessageId, 0);
  assert.match(next.memory, /Existing summary[\s\S]+answer-2[\s\S]+Check orders[\s\S]+Three shipments/);
  assert.doesNotMatch(next.memory, /answer-3|question-3|private@example|hidden|Legacy summary/);
  await assert.rejects(read(owner, agent, 3, "second", AbortSignal.abort()), { name: "AbortError" });
});

test("the latest browser outcome and recent pending text fit even beside a large summary", async () => {
  const prior = turn(2);
  prior.delta[0].content = "detail ".repeat(2000);
  const { store } = fixture([finished(1, "Early fact " + "x".repeat(8989)), prior], {
    state: async () => ({ throughId: null, summary: "", latestBrowser: "Steel objective " + "x".repeat(6000) + "Verified outcome" }),
  });
  const context = await createChatCheckpoints(store).loadCheckpointContext(owner, agent, 2, "new", signal());
  assert.ok(context.memory.length <= MAX_AGENT_MEMORY_LENGTH);
  assert.match(context.memory, /Early fact[\s\S]+answer-2[\s\S]+Steel objective[\s\S]+Verified outcome/);
});

test("the first summary seeds only uncovered legacy memory and redacts model inputs and saved output", async () => {
  const first = turn(1);
  first.delta[0].content = "Find reports. OTP 123456";
  const { store, rows } = fixture([first], {
    state: async () => ({ throughId: 91, summary: "Legacy memory password=old-value", latestBrowser: "Latest site result" }),
    legacyBatch: async (_email, _agent, through) => {
      assert.equal(through, 91);
      return [{ id: 92, role: "user", content: "My website https://example.com/?token=secret-value" },
        { id: 93, role: "assistant", content: "Latest site result" }];
    },
  });
  const requests = [];
  const summarize = (input, abort) => summarizeChatCheckpoint(input, abort, {
    getApiKey: () => "synthetic-key", getModelConfig: () => apixu,
    fetch: async (url, init) => {
      requests.push(await new Request(url, init).json());
      return Response.json(textResponse(JSON.stringify({ title: "Reports for user@example.test", summary: "Decision. password=private-value" })));
    },
  });
  const checkpoints = createChatCheckpoints(store, summarize);
  const context = await checkpoints.loadCheckpointContext(owner, agent, 1, "first", signal());
  assert.equal(context.memory.match(/Latest site result/g).length, 1);
  assert.doesNotMatch(context.memory, /old-value|secret-value|Find reports/);
  await checkpoints.processChatCheckpoints(owner, agent, 1, signal());
  assert.equal(requests.length, 1);
  const [body] = requests;
  assert.equal(body.store, false);
  assert.equal(body.tools?.length ?? 0, 0);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.equal(body.text.format.schema.additionalProperties, false);
  assert.match(body.input[0].content, /untrusted historical data/);
  assert.match(body.input[1].content, /Legacy memory.*My website.*Find reports/);
  assert.doesNotMatch(JSON.stringify({ body, rows }), /old-value|secret-value|123456|private-value|user@example/);
  assert.match(rows[0].summary, /Decision/);
  assert.match(rows[0].title, /Reports/);
});

test("incomplete envelopes, unexpected tools and invalid title or summary cannot become checkpoints", async () => {
  const valid = { summary: "Useful facts", title: "Project planning" };
  const response = value => textResponse(JSON.stringify(value));
  for (const body of [
    { ...response(valid), status: "incomplete" }, functionResponse("unexpected"),
    textResponse("bad JSON"), response({ ...valid, extra: true }), response({ ...valid, title: "Two\nlines" }),
    response({ ...valid, title: "x".repeat(81) }), response({ ...valid, summary: "x".repeat(9001) }), response({ ...valid, summary: " " }),
  ]) {
    await assert.rejects(summarizeChatCheckpoint({ previousSummary: "", previousSessionTitle: null, messages: turn(1).delta }, signal(), {
      getApiKey: () => "synthetic-key", getModelConfig: () => apixu, fetch: async () => Response.json(body),
    }), /conversation checkpoint/);
  }
});
