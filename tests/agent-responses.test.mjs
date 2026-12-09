import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const { tool } = require("@openai/agents");
const { z } = require("zod");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const saved = { name: "Responses verifier", description: "Use only verified fixture data." };
const history = [{ role: "user", content: "Read the fixture status." }];
const signal = () => new AbortController().signal;
function envelope(output, overrides = {}) {
  return { id: "resp_fixture", object: "response", created_at: 1, status: "completed", error: null, incomplete_details: null,
    model: "gpt-6.1-sol", output, usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 }, ...overrides };
}
function text(value = "Verified fixture reply.") {
  return envelope([{ id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: value, annotations: [] }] }]);
}
function call(name, args = {}, id = "call_fixture") {
  return { id: `fc_${id}`, type: "function_call", call_id: id, name, arguments: JSON.stringify(args), status: "completed" };
}
function fixture(replies, overrides = {}) {
  const requests = [];
  const execute = createAgentExecutor({ getApiKey: () => "fixture-responses-key",
    getModelConfig: () => ({ model: "gpt-6.1-sol", baseURL: "https://freegg.app/v1", api: "responses" }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, headers: request.headers, body: JSON.parse(await request.text()), signal: init.signal });
      assert.ok(replies.length, "Do not retry a malformed or failed provider reply.");
      const reply = replies.shift();
      return typeof reply === "function" ? reply(input, init) : Response.json(reply);
    }, ...overrides });
  return { execute, requests };
}

test("Responses sends saved instructions and complete history to only the configured endpoint", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("No default or tracing endpoint is authorized."));
  const f = fixture([text()]);
  const messages = [{ role: "user", content: "First." }, { role: "assistant", content: "Previous." }, { role: "user", content: "Follow-up." }];
  assert.equal((await f.execute(saved, messages, signal())).response, "Verified fixture reply.");
  assert.equal(f.requests.length, 1);
  const { body, url, headers } = f.requests[0];
  assert.equal(url, "https://freegg.app/v1/responses");
  assert.equal(headers.get("authorization"), "Bearer fixture-responses-key");
  assert.equal(body.model, "gpt-6.1-sol");
  assert.equal(body.store, false); assert.equal(body.parallel_tool_calls, false); assert.equal(body.stream, false);
  assert.match(body.instructions, /Use only verified fixture data/);
  assert.deepEqual(body.input.map(item => ({ role: item.role, text: item.content[0].text })), messages.map(item => ({ role: item.role, text: item.content })));
  assert.equal(body.tools[0].name, "request_user_input");
  for (const field of ["temperature", "messages", "previous_response_id"]) assert.ok(!(field in body));
});

test("Responses native function results retain call IDs and return through a second model turn", async () => {
  let invocations = 0;
  const lookup = tool({ name: "read_status", description: "Read fixture", parameters: z.object({}), errorFunction: null,
    execute: async () => { invocations++; return "FIXTURE_READY"; } });
  const f = fixture([envelope([call(lookup.name)]), text("FIXTURE_READY")]);
  assert.equal((await f.execute(saved, history, signal(), [lookup])).response, "FIXTURE_READY");
  assert.equal(invocations, 1); assert.equal(f.requests.length, 2);
  const items = f.requests[1].body.input;
  assert.ok(items.some(item => item.type === "function_call" && item.call_id === "call_fixture"));
  assert.ok(items.some(item => item.type === "function_call_output" && item.call_id === "call_fixture" && item.output.includes("FIXTURE_READY")));
  assert.ok(f.requests.every(item => item.body.store === false && !item.body.previous_response_id));
});

test("Responses guided questions stop after one model request", async () => {
  const f = fixture([envelope([call("request_user_input", { questions: [{ id: "portal", prompt: "Which official portal should I open?", mode: "single",
    options: [{ id: "student", label: "Student portal" }, { id: "other", label: "University homepage" }] }] })])]);
  const reply = await f.execute(saved, history, signal());
  assert.equal(reply.interaction.questions[0].id, "portal");
  assert.equal(f.requests.length, 1);
});

test("Responses rejects incomplete, failed, refusal, empty and malformed replies without retry or dispatch", async (t) => {
  const privateDetail = "fixture-private-provider-detail";
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(JSON.stringify(args)));
  const invalid = [
    { ...text(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    { ...text(), status: "failed", error: { message: privateDetail, code: "server_error" } },
    { ...text(), status: "queued" },
    { ...text(), status: undefined },
    { ...text(), error: { message: privateDetail } },
    envelope([]),
    envelope([{ type: "message", id: "msg_refusal", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: privateDetail }] }]),
    text("  "), text({ privateDetail }),
    envelope([call("unknown_tool")]),
  ];
  for (const response of invalid) {
    const f = fixture([response]);
    await assert.rejects(() => f.execute(saved, history, signal()), error => {
      assert.ok(error instanceof AgentChatError); assert.equal(error.status, 502);
      assert.ok(!error.message.includes(privateDetail)); return true;
    });
    assert.equal(f.requests.length, 1);
  }
  assert.ok(logs.every(line => !line.includes(privateDetail)));
});

test("Responses prevents a mixed guided question and external action before either executes", async () => {
  let invocations = 0;
  const lookup = tool({ name: "read_status", parameters: z.object({}), execute: async () => { invocations++; return "READY"; } });
  const f = fixture([envelope([call("request_user_input", { questions: [{ id: "detail", prompt: "A detail?", mode: "single", options: [] }] }), call(lookup.name, {}, "other_call")])]);
  await assert.rejects(() => f.execute(saved, history, signal(), [lookup]), /conflicting actions/);
  assert.equal(invocations, 0); assert.equal(f.requests.length, 1);
});

test("Responses rejects unfinished calls and mixed refusals before dispatching any tool", async () => {
  let invocations = 0;
  const lookup = tool({ name: "read_status", parameters: z.object({}), execute: async () => { invocations++; return "READY"; } });
  const message = text().output[0];
  const refusal = { type: "refusal", refusal: "fixture-private-refusal" };
  const invalid = [
    envelope([{ ...call(lookup.name), status: "in_progress" }]),
    envelope([{ ...call(lookup.name), status: "incomplete" }]),
    envelope([{ ...call(lookup.name), status: null }]),
    envelope([{ ...call(lookup.name), call_id: "" }]),
    envelope([{ ...call(lookup.name), name: "" }]),
    envelope([{ ...call(lookup.name), arguments: null }]),
    envelope([call(lookup.name), call(lookup.name)]),
    envelope([call(lookup.name), { ...message, status: "in_progress" }]),
    envelope([call(lookup.name), { ...message, role: "user" }]),
    envelope([{ ...message, content: [...message.content, refusal] }, call(lookup.name)]),
    envelope([{ ...message, content: [refusal] }, call(lookup.name)]),
    envelope([{ ...message, content: [...message.content, refusal] }]),
  ];
  for (const response of invalid) {
    const f = fixture([response]);
    await assert.rejects(() => f.execute(saved, history, signal(), [lookup]), error => error instanceof AgentChatError && error.status === 502 && !error.message.includes("fixture-private"));
    assert.equal(f.requests.length, 1); assert.equal(invocations, 0);
  }
});

test("Responses allows separate reasoning and function calls without an optional status", async () => {
  let invocations = 0;
  const lookup = tool({ name: "read_status", parameters: z.object({}), execute: async () => { invocations++; return "READY"; } });
  const item = call(lookup.name); delete item.status;
  const f = fixture([envelope([{ id: "rs_fixture", type: "reasoning", summary: [] }, item]), text("READY")]);
  assert.equal((await f.execute(saved, history, signal(), [lookup])).response, "READY");
  assert.equal(invocations, 1); assert.equal(f.requests.length, 2);
});

test("Responses propagates Stop to the pending request without another call", async () => {
  const controller = new AbortController();
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  const f = fixture([async (_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
    ready();
  })]);
  const pending = f.execute(saved, history, controller.signal);
  const outcome = pending.then(() => assert.fail("Stopped task cannot complete."), error => error);
  await started; controller.abort();
  const error = await outcome;
  assert.ok(error instanceof AgentChatError); assert.equal(error.status, 499);
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].signal.aborted, true);
});

test("Responses auth and provider no-retry failures are sanitized with no endpoint fallback", async (t) => {
  const privateDetail = "fixture-private-key-and-prompt";
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(JSON.stringify(args)));
  for (const [status, expected] of [[401, 503], [403, 503], [429, 429], [500, 502]]) {
    const f = fixture([async () => Response.json({ error: { message: privateDetail } }, { status, headers: { "x-should-retry": "false" } })]);
    await assert.rejects(() => f.execute(saved, history, signal()), error => error instanceof AgentChatError && error.status === expected && !error.message.includes(privateDetail));
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, "https://freegg.app/v1/responses");
  }
  assert.ok(logs.every(line => !line.includes(privateDetail)));
});
