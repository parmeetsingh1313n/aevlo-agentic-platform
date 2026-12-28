import assert from "node:assert/strict";
import test from "node:test";
import { omni } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const starters = [
  { title: "Check my attendance", prompt: "Open my university portal and summarize my attendance by course." },
  { title: "Schedule an attendance check", prompt: "Help me create a routine to check my attendance. Ask me for the schedule." },
  { title: "Review attendance changes", prompt: "Compare my latest attendance with a previous report and explain changes." },
];
const response = (content = JSON.stringify({ starters })) => ({
  id: "resp-starters-fixture", object: "response", status: "completed", error: null, incomplete_details: null,
  output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "private-reasoning" }] },
    { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content }] }],
});
const details = { name: "GLA Attendance", description: "Read course attendance from my university portal." };
function fixture(transport = async () => Response.json(response()), options = {}) {
  const { createAgentStarterGenerator } = loadModule("lib/agent-starter-generation.ts");
  const requests = [];
  const generate = createAgentStarterGenerator({
    getApiKey: () => "private-fixture-key", getModelConfig: () => omni, ...options,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, body: JSON.parse(await request.text()), signal: init.signal });
      return transport(input, init);
    },
  });
  return { generate, requests };
}

test("starter generation sends context only to Omni Responses and never supplies executable tools", async () => {
  const f = fixture();
  assert.deepEqual(plain(await f.generate(details, new AbortController().signal)), { starters, source: "model" });
  assert.equal(f.requests.length, 1);
  const { body, url } = f.requests[0];
  assert.equal(url, omni.baseURL + "/responses");
  assert.equal(body.model, "gpt-6.3-astra");
  assert.equal(body.tools, undefined);
  assert.deepEqual(JSON.parse(body.input[1].content[0].text), details);
  assert.equal(body.store, false);
  assert.deepEqual(body.text, { format: { type: "json_object" } });
  assert.doesNotMatch(JSON.stringify(body), /private-reasoning|private-fixture-key/);
});

test("generic empty agents and missing model configuration return the established defaults", async () => {
  const { DEFAULT_AGENT_STARTERS } = loadModule("lib/agent-starters.ts");
  const f = fixture(async () => { throw new Error("Must not request a model."); });
  assert.deepEqual(plain(await f.generate({ name: "Agent", description: "" }, new AbortController().signal)),
    { starters: plain(DEFAULT_AGENT_STARTERS), source: "fallback" });
  assert.equal(f.requests.length, 0);
  for (const options of [
    { getApiKey: () => "" },
    { getModelConfig: () => { throw new Error("private-config"); } },
  ]) {
    const unavailable = fixture(undefined, options);
    assert.deepEqual(plain(await unavailable.generate(details, new AbortController().signal)),
      { starters: plain(DEFAULT_AGENT_STARTERS), source: "fallback" });
    assert.equal(unavailable.requests.length, 0);
  }
});

test("malformed, incomplete, refused and duplicate model output falls back without exposing provider content", async () => {
  const { DEFAULT_AGENT_STARTERS } = loadModule("lib/agent-starters.ts");
  const expected = { starters: plain(DEFAULT_AGENT_STARTERS), source: "fallback" };
  const unfinished = { ...response(), status: "incomplete" };
  const refused = { ...response(), output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "private-refusal" }] }] };
  for (const output of [response("private-invalid-json"), response(JSON.stringify({ starters: starters.slice(0, 2) })),
    response(JSON.stringify({ starters: [starters[0], starters[0], starters[2]] })), unfinished, refused]) {
    const f = fixture(async () => Response.json(output));
    assert.deepEqual(plain(await f.generate(details, new AbortController().signal)), expected);
    assert.equal(f.requests.length, 1);
  }
  const denied = fixture(async () => Response.json({ error: { message: "private-provider-error" } }, { status: 403 }));
  assert.deepEqual(plain(await denied.generate(details, new AbortController().signal)), expected);
  assert.equal(denied.requests.length, 1);
});

test("caller cancellation prevents starter completion and cancels the pending HTTP request", async () => {
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  const controller = new AbortController();
  const f = fixture(async (_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("private-abort")), { once: true });
    ready();
  }));
  const pending = f.generate(details, controller.signal);
  const outcome = pending.then(value => ({ value }), error => ({ error }));
  await started;
  controller.abort();
  const result = await outcome;
  assert.ok(result.error, "Cancellation must not produce a successful or cached fallback result.");
  assert.equal(result.error.name, "AbortError");
  assert.doesNotMatch(result.error.message, /private-abort/);
  assert.equal(f.requests[0].signal.aborted, true);
});

test("temporary provider rejections retry the same starter request before returning a result", async t => {
  t.mock.method(console, "warn", () => {});
  for (const status of [401, 429, 524]) {
    let attempts = 0;
    const f = fixture(async () => ++attempts === 1
      ? Response.json({ error: { message: "temporary rejection" } }, { status })
      : Response.json(response()));
    assert.deepEqual(plain(await f.generate(details, new AbortController().signal)), { starters, source: "model" });
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[0].url, f.requests[1].url);
    assert.deepEqual(f.requests[0].body, f.requests[1].body);
  }
});
