import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const OpenAI = require("openai").default;
const { createTaskAssessor, checkedTaskAssessment, TASK_ASSESSMENT_TIMEOUT_MS, TASK_ASSESSMENT_MAX_TOKENS } = loadModule("lib/agent-task-assessment.ts");
const AGENT_MODEL = "legacy-assessment-model";
const legacyConfig = () => ({ model: AGENT_MODEL, baseURL: "https://model.example.test/v1", api: "chat_completions" });
const responsesConfig = () => ({ model: "gpt-6.1-sol", baseURL: "https://responses.example.test/v1", api: "responses" });
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const messages = [{ role: "user", content: "Open browser and go to GLA8085 portal and check my attendance." }];
const signal = () => new AbortController().signal;
const assessment = { kind: "task", summary: "Check portal attendance", matchingTools: [], continuesTask: false };
const functionTool = (name) => ({ type: "function", name, description: "Read the connected account." });
const completion = (content = JSON.stringify(assessment)) => ({
  id: "chatcmpl-assessment-fixture", object: "chat.completion", created: 1, model: AGENT_MODEL,
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
});
function fixture(respond = async () => Response.json(completion()), options = {}) {
  const requests = [];
  const assess = createTaskAssessor({ getApiKey: () => "fixture-private-key", getModelConfig: legacyConfig, ...options,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, body: JSON.parse(await request.text()), signal: init.signal });
      return respond(input, init);
    },
  });
  return { assess, requests };
}
async function expectSafeError(run, status) {
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof AgentChatError);
    assert.equal(error.status, status);
    assert.equal(error.retryable, true, "Assessment cannot execute actions, so its failures are safe to retry.");
    assert.doesNotMatch(error.message, /fixture-private/);
    return true;
  });
}
function captureDiagnostics(t) {
  const logged = [];
  t.mock.method(console, "error", (...args) => { logged.push(plain(args)); });
  return logged;
}

test("HTTP retry recovers task assessment on the configured endpoint", async t => {
  t.mock.method(console, "warn", () => {});
  for (const status of [401, 429, 523, 524]) {
    let attempts = 0;
    const f = fixture(async () => ++attempts === 1 ? Response.json({ error: "temporary rejection" }, { status }) : Response.json(completion()));
    assert.deepEqual(plain(await f.assess(messages, { tools: [] }, signal())), assessment);
    assert.equal(f.requests.length, 2); assert.equal(f.requests[0].url, f.requests[1].url);
    assert.deepEqual(f.requests[0].body, f.requests[1].body);
  }
});

const responseEnvelope = (content = JSON.stringify(assessment)) => ({ id: "resp-assessment-fixture", object: "response", status: "completed", error: null, incomplete_details: null,
  output: [ { type: "reasoning", summary: [{ type: "summary_text", text: "fixture-private-assessment-reasoning" }] },
    { type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: content, annotations: [] }] } ] });

test("Responses-only assessment sends bounded JSON input and uses completed assistant text", async () => {
  const f = fixture(async () => Response.json(responseEnvelope()), { getModelConfig: responsesConfig });
  assert.deepEqual(plain(await f.assess(messages, { tools: [] }, signal())), assessment);
  const { url, body } = f.requests[0];
  assert.equal(url, "https://responses.example.test/v1/responses");
  assert.equal(body.model, "gpt-6.1-sol");
  assert.equal(body.store, false);
  assert.equal(body.max_output_tokens, TASK_ASSESSMENT_MAX_TOKENS);
  assert.deepEqual(body.text, { format: { type: "json_object" } });
  assert.equal(body.input[0].role, "system");
  assert.equal(body.input[0].content[0].type, "input_text");
  assert.deepEqual(JSON.parse(body.input[1].content[0].text).conversation, messages);
  for (const field of ["messages", "max_tokens", "temperature", "response_format", "tools"]) assert.equal(body[field], undefined);
  assert.equal(f.requests.length, 1);
  assert.doesNotMatch(JSON.stringify(f.requests), /fixture-private-assessment-reasoning/);
});

test("Responses assessment rejects refusals, unfinished output and malicious JSON without leaking details", async (t) => {
  const logged = captureDiagnostics(t);
  for (const [output, category] of [
    [{ ...responseEnvelope(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, "provider_output_limit"],
    [{ ...responseEnvelope(), output: [{ type: "message", status: "completed", role: "assistant", content: [{ type: "refusal", refusal: "fixture-private-refusal" }] }] }, "provider_incomplete"],
    [responseEnvelope("fixture-private-invalid-json"), "invalid_json"],
    [responseEnvelope(JSON.stringify({ ...assessment, matchingTools: ["fixture-private-unavailable-tool"] })), "invalid_assessment"],
  ]) {
    const f = fixture(async () => Response.json(output), { getModelConfig: responsesConfig });
    await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 502);
    assert.equal(logged.at(-1)[1].category, category);
    assert.equal(f.requests.length, 1);
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("Responses assessment cancellation and configuration errors stop without leaking settings", async (t) => {
  const logged = captureDiagnostics(t);
  const misconfigured = fixture(undefined, { getModelConfig: () => { throw new Error("fixture-private-config"); } });
  await expectSafeError(() => misconfigured.assess(messages, { tools: [] }, signal()), 503);
  assert.equal(misconfigured.requests.length, 0);
  for (const outcome of ["success", "timeout"]) {
    const stop = new AbortController();
    const f = fixture(async () => { stop.abort(); if (outcome === "timeout") throw new OpenAI.APIConnectionTimeoutError({ message: "fixture-private-timeout" });
      return Response.json(responseEnvelope()); }, { getModelConfig: responsesConfig });
    await expectSafeError(() => f.assess(messages, { tools: [] }, stop.signal), 499);
    assert.equal(f.requests.length, 1);
  }
  assert.deepEqual(logged, []);
});

test("assessment reads validated JSON content and ignores separate reasoning", async () => {
  const output = completion();
  output.choices[0].message.reasoning_content = "fixture-private-assessment-reasoning";
  const f = fixture(async () => Response.json(output));
  assert.deepEqual(plain(await f.assess(messages, { tools: [] }, signal())), assessment);
  assert.equal(f.requests.length, 1);
  assert.doesNotMatch(JSON.stringify(f.requests), /fixture-private-assessment-reasoning/);
  output.choices[0].message.content = null;
  const invalid = fixture(async () => Response.json(output));
  await expectSafeError(() => invalid.assess(messages, { tools: [] }, signal()), 502);
  assert.equal(invalid.requests.length, 1);
});

test("assessment accepts replies after the former 35-second cutoff, bounds the wait and cancels immediately", async (t) => {
  assert.equal(TASK_ASSESSMENT_TIMEOUT_MS, 300_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  captureDiagnostics(t);
  for (const mode of ["success", "deadline", "cancel"]) {
    let started, release;
    const ready = new Promise((resolve) => { started = resolve; });
    const stop = new AbortController();
    const f = fixture(async (_input, init) => new Promise((resolve, reject) => {
      release = () => resolve(Response.json(completion()));
      init.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
      started();
    }));
    const pending = f.assess(messages, { tools: [] }, stop.signal);
    const outcome = pending.then((reply) => ({ reply }), (error) => ({ error }));
    await ready;
    if (mode === "cancel") {
      stop.abort();
      const { error } = await outcome;
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, 499, "Caller cancellation must settle without advancing the clock.");
      assert.equal(f.requests[0].signal.aborted, true);
    } else {
      t.mock.timers.tick(35_001);
      assert.equal(f.requests[0].signal.aborted, false);
      if (mode === "deadline") {
        t.mock.timers.tick(TASK_ASSESSMENT_TIMEOUT_MS - 35_001 + 1);
        const { error } = await outcome;
        assert.ok(error instanceof AgentChatError);
        assert.equal(error.status, 504);
        assert.equal(error.retryable, true);
      } else {
        release();
        assert.deepEqual(plain((await outcome).reply), assessment);
      }
    }
    assert.equal(f.requests.length, 1, "Waiting longer must not trigger automatic retries.");
  }
});

test("assessment uses the configured model and bounded JSON mode without executable tools or hidden retries", async () => {
  const f = fixture();
  const activeTask = { mode: "playwright", summary: "Check portal attendance", scope: "Server-owned task scope" };
  const context = { tools: [functionTool("account_read")], activeTask,
    catalog: [{ slug: "ready", name: "Ready account", description: "Read account data", category: "Knowledge", isActive: true },
      { slug: "disconnected", name: "Other account", description: "Read account data", category: "Knowledge", isActive: true }],
    readiness: [{ slug: "ready", enabled: true, connection: "ready" }, { slug: "disconnected", enabled: true, connection: "not_connected" }],
  };
  assert.deepEqual(plain(await f.assess(messages, context, signal())), assessment);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, "https://model.example.test/v1/chat/completions");
  assert.equal(f.requests[0].body.model, AGENT_MODEL);
  assert.equal(TASK_ASSESSMENT_MAX_TOKENS, 4096);
  assert.equal(f.requests[0].body.max_tokens, TASK_ASSESSMENT_MAX_TOKENS);
  assert.deepEqual(f.requests[0].body.response_format, { type: "json_object" });
  assert.equal(f.requests[0].body.tools, undefined);
  assert.equal(f.requests[0].body.temperature, 0);
  const payload = JSON.parse(f.requests[0].body.messages[1].content);
  assert.deepEqual(payload.conversation, messages);
  assert.deepEqual(payload.activeTask, activeTask);
  assert.deepEqual(payload.executableTools.map(({ name }) => name), ["account_read"]);
  assert.deepEqual(payload.readyIntegrations.map(({ slug }) => slug), ["ready"]);
  assert.deepEqual(payload.availableIntegrations, context.catalog.map(({ slug, name, description, category }) => ({ slug, name, description, category })));
  assert.deepEqual(payload.integrationReadiness, context.readiness);
});

test("checked assessment retains strict schema, exact tool allowlist and continuation type", () => {
  const tools = [functionTool("account_read")];
  const valid = { ...assessment, summary: "  Check portal attendance  ", matchingTools: ["account_read"], continuesTask: true };
  assert.deepEqual(plain(checkedTaskAssessment(valid, tools)), { ...valid, summary: "Check portal attendance" });
  assert.deepEqual(plain(checkedTaskAssessment({ ...valid, kind: "conversation" }, tools)).matchingTools, []);
  for (const invalid of [
    null, [], {}, { ...valid, kind: "action" }, { ...valid, summary: " " }, { ...valid, summary: "x".repeat(1201) },
    { ...valid, matchingTools: "account_read" }, { ...valid, matchingTools: ["account_read", "account_read"] },
    { ...valid, matchingTools: ["unavailable"] }, { ...valid, continuesTask: "true" }, { ...valid, addedAuthorization: true },
    { ...valid, kind: "conversation", matchingTools: ["unavailable"] },
  ]) {
    assert.throws(() => checkedTaskAssessment(invalid, tools), (error) => error instanceof AgentChatError && error.status === 502);
  }
});

test("assessment retains an explicit browser switch and connected planning intent without executable authority", () => {
  const tools = [functionTool("account_read")];
  for (const requestedMode of ["automatic", "playwright", "steel"]) {
    const input = { ...assessment, continuesTask: true, requestedMode, prefersConnectedTools: false };
    assert.deepEqual(plain(checkedTaskAssessment(input, tools)), input);
  }
  const connected = { ...assessment, matchingTools: ["account_read"], prefersConnectedTools: true };
  assert.deepEqual(plain(checkedTaskAssessment(connected, tools)), connected);
  assert.equal(checkedTaskAssessment({ ...assessment, prefersConnectedTools: true }, []).prefersConnectedTools, true);
  const disconnected = { ...assessment, prefersConnectedTools: true, requiresBrowser: false };
  assert.deepEqual(plain(checkedTaskAssessment(disconnected, [])), disconnected);
  assert.throws(() => checkedTaskAssessment({ ...disconnected, matchingTools: ["account_read"] }, []),
    error => error instanceof AgentChatError && error.status === 502);
  for (const invalid of [{ ...assessment, requestedMode: "chrome" }, { ...assessment, requestedMode: true },
    { ...assessment, prefersConnectedTools: "true" }, { ...assessment, requiresBrowser: "true" }]) {
    assert.throws(() => checkedTaskAssessment(invalid, tools), (error) => error instanceof AgentChatError && error.status === 502);
  }
});

test("mixed assessment preserves the explicit browser collector and connected delivery intent", () => {
  const mixed = { ...assessment, summary: "Use Steel to read attendance and send the report through Gmail",
    requestedMode: "steel", prefersConnectedTools: true, requiresBrowser: true };
  assert.deepEqual(plain(checkedTaskAssessment(mixed, [])), mixed);
  assert.deepEqual(plain(checkedTaskAssessment(assessment, [])), assessment, "An omitted browser requirement retains existing assessment behavior.");
});

test("assessment cannot turn retired cloud-provider selections into executable authority", () => {
  for (const requestedMode of ["firecrawl", "browserbase"]) {
    assert.throws(() => checkedTaskAssessment({ kind: "task", summary: "Check portal attendance", matchingTools: [], requestedMode }, []),
      error => error instanceof AgentChatError && error.status === 502);
  }
});

test("explanations cannot grant browser or connected-tool routing through assessment metadata", () => {
  const result = checkedTaskAssessment({ kind: "conversation", summary: "Explain Playwright", matchingTools: ["account_read"],
    requestedMode: "playwright", prefersConnectedTools: true, requiresBrowser: true }, [functionTool("account_read")]);
  assert.deepEqual(plain(result), { kind: "conversation", summary: "Explain Playwright", matchingTools: [] });
});

test("both assessment APIs expose disconnected integrations for report-delivery planning without authorizing tools", async () => {
  const conversation = [{ role: "user", content: "Read attendance using Cloud Steel." },
    { role: "assistant", content: "Your verified attendance report is ready." },
    { role: "user", content: "Send this report to my mentor email. No need for the Steel browser." }];
  const delivery = { kind: "task", summary: "Send the attendance report to the mentor by email",
    matchingTools: [], continuesTask: false, prefersConnectedTools: true, requiresBrowser: false };
  const catalog = [{ slug: "gmail", name: "Gmail", description: "Read and organize email", category: "Communication", isActive: true },
    { slug: "retired", name: "Retired service", description: "Unavailable capability", category: "Communication", isActive: false }];
  const readiness = [{ slug: "gmail", enabled: false, connection: "not_enabled", accountId: "fixture-private-account", email: "fixture-private@example.test" },
    { slug: "retired", enabled: true, connection: "ready" }];
  for (const config of [legacyConfig, responsesConfig]) {
    const output = JSON.stringify(delivery);
    const f = fixture(async () => Response.json(config === legacyConfig ? completion(output) : responseEnvelope(output)), { getModelConfig: config });
    assert.deepEqual(plain(await f.assess(conversation, { tools: [], catalog, readiness, executionPreference: "steel" }, signal())), delivery);
    const body = f.requests[0].body;
    const payload = JSON.parse(config === legacyConfig ? body.messages[1].content : body.input[1].content[0].text);
    assert.deepEqual(payload.availableIntegrations, [{ slug: "gmail", name: "Gmail", description: "Read and organize email", category: "Communication" }]);
    assert.deepEqual(payload.integrationReadiness, [{ slug: "gmail", enabled: false, connection: "not_enabled" }]);
    assert.deepEqual(payload.readyIntegrations, []);
    assert.deepEqual(payload.executableTools, []);
    assert.equal(payload.executionPreference, "steel");
    assert.doesNotMatch(JSON.stringify(payload), /fixture-private/);
  }
});

test("both assessment APIs receive saved preference and steering context with the complete conversation", async () => {
  const conversation = [{ role: "user", content: "Read this semester's attendance from the official portal." },
    { role: "assistant", content: "The portal is waiting for your sign-in." },
    { role: "user", content: "Use the browser agent; I am going." }];
  const activeTask = { mode: "playwright", summary: "Read official attendance", scope: "Server-owned original attendance instructions" };
  for (const config of [legacyConfig, responsesConfig]) {
    const f = fixture(async () => Response.json(config === legacyConfig ? completion() : responseEnvelope()), { getModelConfig: config });
    await f.assess(conversation, { tools: [], activeTask, executionPreference: "playwright",
      browserAvailability: { playwright: true, steel: false }, steering: true }, signal());
    const body = f.requests[0].body;
    const payload = JSON.parse(config === legacyConfig ? body.messages[1].content : body.input[1].content[0].text);
    assert.deepEqual(payload.conversation, conversation);
    assert.deepEqual(payload.activeTask, activeTask);
    assert.equal(payload.executionPreference, "playwright");
    assert.deepEqual(payload.browserAvailability, { playwright: true, steel: false });
    assert.equal(payload.steering, true);
  }
});

test("single complete JSON fences work while prose and multiple blocks remain invalid", async (t) => {
  const logged = captureDiagnostics(t);
  const json = JSON.stringify(assessment);
  for (const content of [json, `  ${json}\n`, `\`\`\`json\n${json}\n\`\`\``, `\`\`\`\n${json}\n\`\`\``, ` \`\`\`JSON\r\n${json}\r\n\`\`\` `]) {
    const f = fixture(async () => Response.json(completion(content)));
    assert.deepEqual(plain(await f.assess(messages, { tools: [] }, signal())), assessment);
    assert.equal(f.requests.length, 1);
  }
  assert.deepEqual(logged, []);
  for (const content of [
    `Here is the result: ${json}`, `Here is the result:\n\`\`\`json\n${json}\n\`\`\``,
    `\`\`\`json\n${json}\n\`\`\`\nMore information`, `\`\`\`json\n${json}\n\`\`\`\n\`\`\`json\n${json}\n\`\`\``,
    `\`\`\`javascript\n${json}\n\`\`\``, "fixture-private-provider-output",
  ]) {
    const f = fixture(async () => Response.json(completion(content)));
    await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 502);
    assert.equal(f.requests.length, 1);
    assert.equal(logged.at(-1)[1].category, "invalid_json");
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("empty, nontext and excessive provider content fails with bounded type diagnostics", async (t) => {
  const logged = captureDiagnostics(t);
  for (const response of [completion(""), completion(" \n\t "), completion(null), completion(17), completion(["fixture-private-content"]),
    completion({ "fixture-private-field": "fixture-private-content" }), completion("x".repeat(10001))]) {
    const f = fixture(async () => Response.json(response));
    await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 502);
    assert.equal(f.requests.length, 1);
    assert.equal(logged.at(-1)[1].category, "unusable_response");
    assert.equal(typeof logged.at(-1)[1].contentType, "string");
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("truncated and incomplete assessment envelopes cannot authorize a task or leak provider details", async (t) => {
  const logged = captureDiagnostics(t);
  const cases = [
    ["provider_output_limit", { ...completion(), choices: [{ ...completion().choices[0], finish_reason: "length" }] }],
    ...["tool_calls", "content_filter", null].map(finish_reason => ["provider_incomplete", { ...completion(), choices: [{ ...completion().choices[0], finish_reason }] }]),
    ["provider_incomplete", { choices: [] }],
    ["provider_incomplete", { "fixture-private-field": "fixture-private-content" }],
    ["provider_incomplete", null],
    ["provider_incomplete", { ...completion(), choices: [...completion().choices, ...completion().choices] }],
    ["provider_incomplete", { ...completion(), choices: [{ ...completion().choices[0], message: { role: "assistant", content: JSON.stringify(assessment), tool_calls: [{ id: "fixture-private-call", type: "function", function: { name: "fixture-private-tool", arguments: "fixture-private-arguments" } }] } }] }],
    ["provider_incomplete", { ...completion(), choices: [{ ...completion().choices[0], message: { role: "assistant", content: JSON.stringify(assessment), refusal: "fixture-private-refusal", reasoning_content: "fixture-private-reasoning" } }] }],
  ];
  for (const [category, response] of cases) {
    const f = fixture(async () => Response.json(response));
    await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 502);
    assert.equal(f.requests.length, 1);
    const diagnostic = logged.at(-1)[1];
    assert.equal(diagnostic.category, category);
    assert.equal(diagnostic.model, AGENT_MODEL);
    if (category === "provider_output_limit") assert.equal(diagnostic.maxTokens, TASK_ASSESSMENT_MAX_TOKENS);
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("invalid assessments log allowlisted field types without exposing values or unexpected field names", async (t) => {
  const logged = captureDiagnostics(t);
  const invalid = { kind: "fixture-private-kind", summary: "fixture-private-summary", matchingTools: ["fixture-private-tool"], continuesTask: "fixture-private-continuation",
    "fixture-private-field": "fixture-private-value" };
  const f = fixture(async () => Response.json(completion(JSON.stringify(invalid))));
  await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 502);
  assert.deepEqual(logged[0].slice(0, 1), ["[agent-assessment] Invalid result."]);
  assert.deepEqual(logged[0][1].fields, [
    { name: "kind", type: "string" }, { name: "summary", type: "string" }, { name: "matchingTools", type: "array" }, { name: "continuesTask", type: "string" },
  ]);
  assert.equal(logged[0][1].unexpectedFields, 1);
  assert.equal(logged[0][1].category, "invalid_assessment");
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
  for (const value of [null, [], 5, "fixture-private-text", { ...assessment, matchingTools: ["fixture-private-tool"] }, { ...assessment, matchingTools: ["account_read", "account_read"] }]) {
    const current = fixture(async () => Response.json(completion(JSON.stringify(value))));
    await expectSafeError(() => current.assess(messages, { tools: [functionTool("account_read")] }, signal()), 502);
    assert.equal(logged.at(-1)[1].category, "invalid_assessment");
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("provider no-retry responses have actionable safe errors and no endpoint fallback", async (t) => {
  const logged = captureDiagnostics(t);
  const fallback = t.mock.method(globalThis, "fetch", () => assert.fail("Assessment cannot fall back to a different model endpoint."));
  for (const [status, expected, message] of [[401, 503, /server API key/], [403, 503, /server API key/], [429, 429, /busy or its quota/], [400, 502, /could not assess/], [500, 502, /could not assess/], [503, 502, /could not assess/]]) {
    const f = fixture(async () => Response.json({ error: { message: "fixture-private-prompt Bearer fixture-private-key", code: "fixture-private-code", type: "fixture-private-type" } },
      { status, headers: { "x-request-id": "fixture-private-request-id", "x-should-retry": "false" } }));
    await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), expected);
    await assert.rejects(() => f.assess(messages, { tools: [] }, signal()), (error) => { assert.match(error.message, message); return true; });
    assert.equal(f.requests.length, 2, "The provider's no-retry directive is respected on each explicit assessment attempt.");
    assert.equal(logged.at(-1)[1].category, "provider_http");
    assert.equal(logged.at(-1)[1].status, status);
  }
  assert.equal(fallback.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("provider timeout and transport failures are classified without leaking upstream errors", async (t) => {
  const logged = captureDiagnostics(t);
  const cases = [
    { category: "provider_transport", status: 502, message: /could not reach/, respond: async () => { throw new TypeError("fixture-private-transport-error"); } },
    { category: "provider_timeout", status: 504, message: /too long to assess/, respond: async () => { throw new OpenAI.APIConnectionTimeoutError({ message: "fixture-private-timeout-error" }); } },
  ];
  for (const current of cases) {
    const f = fixture(current.respond);
    await assert.rejects(() => f.assess(messages, { tools: [] }, signal()), (error) => {
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, current.status);
      assert.equal(error.retryable, true);
      assert.match(error.message, current.message);
      assert.doesNotMatch(error.message, /fixture-private/);
      return true;
    });
    assert.equal(f.requests.length, 1);
    assert.equal(logged.at(-1)[0], "[agent-assessment] Request failed.");
    const diagnostic = logged.at(-1)[1];
    assert.equal(diagnostic.category, current.category);
    assert.equal(diagnostic.status, null);
    assert.equal(diagnostic.model, AGENT_MODEL);
    assert.ok(Number.isInteger(diagnostic.elapsedMs) && diagnostic.elapsedMs >= 0);
  }
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("caller cancellation wins over configuration, transport errors and late successful responses", async (t) => {
  const logged = captureDiagnostics(t);
  const pre = new AbortController(); pre.abort();
  const unavailable = fixture(undefined, { getApiKey: () => undefined });
  await expectSafeError(() => unavailable.assess(messages, { tools: [] }, pre.signal), 499);
  assert.equal(unavailable.requests.length, 0);
  for (const respond of [
    async (stop) => { stop.abort(); throw new OpenAI.APIConnectionTimeoutError({ message: "fixture-private-timeout-error" }); },
    async (stop) => { stop.abort(); return Response.json(completion()); },
  ]) {
    const stop = new AbortController();
    const f = fixture(async () => respond(stop));
    await expectSafeError(() => f.assess(messages, { tools: [] }, stop.signal), 499);
    assert.equal(f.requests.length, 1);
  }
  assert.deepEqual(logged, []);
});

test("missing authoritative assessment key fails locally without a provider request or diagnostics", async (t) => {
  const logged = captureDiagnostics(t);
  const original = process.env.AGENT_API_KEY;
  process.env.AGENT_API_KEY = "fixture-private-environment-key";
  try {
    for (const key of [undefined, "", "   "]) {
      const f = fixture(undefined, { getApiKey: () => key });
      await expectSafeError(() => f.assess(messages, { tools: [] }, signal()), 503);
      assert.equal(f.requests.length, 0);
    }
  } finally { if (original === undefined) delete process.env.AGENT_API_KEY; else process.env.AGENT_API_KEY = original; }
  assert.deepEqual(logged, []);
});
