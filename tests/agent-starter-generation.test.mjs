import assert from "node:assert/strict";
import test from "node:test";
import { apixu } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const starters = [
  { title: "Check my attendance", prompt: "Open my university portal and summarize my attendance by course." },
  { title: "Schedule an attendance check", prompt: "Help me create a routine to check my attendance. Ask me for the schedule." },
  { title: "Review attendance changes", prompt: "Compare my latest attendance with a previous report and explain changes." },
];
const response = (content = JSON.stringify(starters[0])) => ({
  id: "resp-starters-fixture", object: "response", status: "completed", error: null, incomplete_details: null,
  output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "private-reasoning" }] },
    { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content }] }],
});
const details = { name: "GLA Attendance", description: "Read course attendance from my university portal." };
function fixture(transport = async (_input, _init, index) => Response.json(response(JSON.stringify(starters[index]))), options = {}) {
  const { createAgentStarterGenerator } = loadModule("lib/agent-starter-generation.ts");
  const requests = [];
  const generate = createAgentStarterGenerator({
    getApiKey: () => "private-fixture-key", getModelConfig: () => apixu, ...options,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, body: JSON.parse(await request.text()), signal: init.signal });
      return transport(input, init, requests.length - 1);
    },
  });
  return { generate, requests };
}

test("three simultaneous APIXU calls each receive only the agent details and a distinct assignment", { timeout: 5_000 }, async () => {
  const pending = starters.map(() => Promise.withResolvers());
  const started = Promise.withResolvers();
  const f = fixture(async (_input, _init, index) => {
    if (index === 2) started.resolve();
    return pending[index].promise;
  });
  const result = f.generate(details, new AbortController().signal);
  await started.promise;
  assert.equal(f.requests.length, 3);
  assert.equal(new Set(f.requests.map(({ body }) => body.input[0].content[0].text)).size, 3);
  for (const { body, url } of f.requests) {
    assert.equal(url, apixu.baseURL + "/responses");
    assert.equal(body.model, "gpt-6.2-sol");
    assert.equal(body.tools, undefined);
    assert.deepEqual(JSON.parse(body.input[1].content[0].text), details);
    assert.equal(body.store, false);
    assert.deepEqual(body.text, { format: { type: "json_object" } });
    assert.doesNotMatch(JSON.stringify(body), /private-reasoning|private-fixture-key/);
  }
  // Network completion order must not shuffle the three distinct assignments.
  for (const index of [2, 0, 1]) pending[index].resolve(Response.json(response(JSON.stringify(starters[index]))));
  assert.deepEqual(plain(await result), { starters, source: "model" });
});

test("even a name-only agent gets three model calls, missing configuration fails without a request", async () => {
  const f = fixture();
  assert.deepEqual(plain(await f.generate({ name: "Agent", description: "" }, new AbortController().signal)), { starters, source: "model" });
  assert.equal(f.requests.length, 3);
  for (const options of [{ getApiKey: () => "" }, { getModelConfig: () => { throw new Error("private-config"); } }]) {
    const unavailable = fixture(undefined, options);
    await assert.rejects(unavailable.generate(details, new AbortController().signal), /Aevlo AI/);
    assert.equal(unavailable.requests.length, 0);
  }
});

test("a malformed, incomplete, refused or duplicate result discards the entire set", async () => {
  const unfinished = { ...response(), status: "incomplete" };
  const refused = { ...response(), output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "private-refusal" }] }] };
  for (const output of [response("private-invalid-json"), response(JSON.stringify({ starters })), response(), unfinished, refused]) {
    const f = fixture(async (_input, _init, index) => Response.json(index === 1 ? output : response(JSON.stringify(starters[index]))));
    await assert.rejects(f.generate(details, new AbortController().signal), error => /Aevlo AI/.test(error.message) && !/private-/.test(error.message));
    assert.equal(f.requests.length, 3);
  }
});

test("a provider error aborts the remaining calls without retries or provider leakage", async () => {
  for (const status of [401, 429, 524]) {
    const f = fixture(async (_input, init, index) => {
      if (index === 2) return Response.json({ error: { message: "private-provider-error" } }, { status });
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    });
    await assert.rejects(f.generate(details, new AbortController().signal), error => /Aevlo AI/.test(error.message) && !/private-/.test(error.message));
    assert.equal(f.requests.length, 3);
    assert.ok(f.requests.slice(0, 2).every(request => request.signal.aborted));
  }
});

test("caller cancellation rejects the batch and aborts all three requests", async () => {
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const f = fixture(async (_input, init, index) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("private-abort")), { once: true });
    if (index === 2) started.resolve();
  }));
  const pending = f.generate(details, controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(pending, error => error.name === "AbortError" && !error.message.includes("private-abort"));
  assert.ok(f.requests.every(request => request.signal.aborted));
});
