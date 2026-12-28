import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createMonitorAI } = loadModule("lib/website-monitor-model.ts");
const watch = { watch: { type: "threshold" }, evaluation: { instructions: "Read the price" } };
function fixture(status = "completed", messageStatus = "completed") {
  const requests = [];
  const evaluate = createMonitorAI({
    getApiKey: () => "synthetic-model-key",
    getModelConfig: () => ({ model: "gpt-6.3-astra", api: "responses", baseURL: "https://model.example.com/v1" }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, body: await request.json() });
      return Response.json({
        id: "resp_fixture", object: "response", created_at: 0, status, model: "gpt-6.3-astra",
        output: [{ type: "message", id: "msg_fixture", role: "assistant", status: messageStatus,
          content: [{ type: "output_text", text: JSON.stringify({ matched: true, message: "Price fell" }), annotations: [] }] }],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    },
  });
  return { requests, run: () => evaluate(watch, null, { records: [] }, new AbortController().signal) };
}

test("monitor AI uses Responses with structured output, storage disabled and zero action tools", async () => {
  const { requests, run } = fixture();
  assert.equal((await run()).matched, true);
  assert.equal(requests.length, 1);
  const { url, body } = requests[0];
  assert.equal(url, "https://model.example.com/v1/responses");
  assert.equal(body.model, "gpt-6.3-astra");
  assert.equal(body.tools?.length ?? 0, 0);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.store, false);
});

test("incomplete monitor output cannot trigger notifications, even with valid JSON", async () => {
  const { requests, run } = fixture("incomplete");
  await assert.rejects(run, /response\.incomplete/);
  assert.equal(requests.length, 1);
  const unfinished = fixture("completed", "in_progress");
  await assert.rejects(unfinished.run, /MONITOR_MODEL_INCOMPLETE/);
  assert.equal(unfinished.requests.length, 1);
});
