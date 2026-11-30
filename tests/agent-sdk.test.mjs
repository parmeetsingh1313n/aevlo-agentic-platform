import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const { setTraceProcessors, getGlobalTraceProvider, tool } = require("@openai/agents");
const { z } = require("zod");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { buildAgentInstructions } = loadModule("lib/agent-behavior.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const { MAX_ASSISTANT_MESSAGE_LENGTH } = loadModule("lib/agent-preview.ts");
const saved = { name: "Persisted Researcher", description: "Use these persisted instructions. Preserve source distinctions." };
const messages = [{ role: "user", content: "Explain quantum entanglement." }];
const signal = () => new AbortController().signal;
const traces = [];
setTraceProcessors([{
  onTraceStart: async () => { traces.push("trace-start"); },
  onTraceEnd: async () => { traces.push("trace-end"); },
  onSpanStart: async () => { traces.push("span-start"); },
  onSpanEnd: async () => { traces.push("span-end"); },
  shutdown: async () => {}, forceFlush: async () => {},
}]);

function completion(content = "The usable provider reply.", overrides = {}) {
  return { id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "hy4", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 }, ...overrides };
}

function functionCompletion(name, input, callId = "call-fixture") {
  return completion(null, { choices: [{ index: 0, message: { role: "assistant", content: null,
    tool_calls: [{ id: callId, type: "function", function: { name, arguments: JSON.stringify(input) } }],
  }, finish_reason: "tool_calls" }] });
}

function expectTextReply(reply, expected = "The usable provider reply.") {
  assert.equal(reply.response, expected);
  assert.deepEqual(Object.keys(reply), ["response"]);
}

function fixture(respond = async () => Response.json(completion()), options = {}) {
  const requests = [];
  const execute = createAgentExecutor({
    getApiKey: () => " fixture-server-key ",
    fetch: async (input, init) => {
      const incoming = new Request(input, init);
      requests.push({ url: incoming.url, method: incoming.method, headers: incoming.headers, body: JSON.parse(await incoming.text()), signal: init.signal });
      return respond(input, init);
    },
    ...options,
  });
  return { execute, requests };
}

async function expectSafeError(run, status, forbidden = []) {
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof AgentChatError);
    assert.equal(error.status, status);
    for (const detail of forbidden) assert.ok(!error.message.includes(detail), `Error must not expose ${detail}`);
    return true;
  });
}

async function withApiKeyEnvironment(values, run) {
  const names = ["AGENT_API_KEY", "NEW_API_KEY"];
  const original = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
    return await run();
  } finally {
    for (const name of names) {
      const value = original.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("real Agents SDK sends full saved-system conversation using hy4 at only the supplied chat endpoint without tracing", async (t) => {
  const fallback = t.mock.method(globalThis, "fetch", () => assert.fail("The SDK must not call a default provider or tracing endpoint."));
  const { execute, requests } = fixture();
  const history = [
    { role: "user", content: "First question." }, { role: "assistant", content: "Previous answer." }, { role: "user", content: " Follow-up with exact whitespace. " },
  ];
  expectTextReply(await execute(saved, history, signal()));
  assert.equal(requests.length, 1);
  const sent = requests[0];
  assert.equal(sent.url, "https://api.hcnsec.cn/v1/chat/completions");
  assert.equal(sent.method, "POST");
  assert.equal(sent.headers.get("authorization"), "Bearer fixture-server-key");
  assert.match(sent.headers.get("content-type"), /application\/json/);
  assert.deepEqual(sent.body.messages, [{ role: "system", content: buildAgentInstructions(saved, { availableTools: [], nativeQuestionTool: true }) },
    ...history.map(({ role, content }) => ({ role, content: [{ type: "text", text: content }] }))]);
  assert.match(sent.body.messages[0].content, /Write ordinary replies, including greetings and offers of help, as natural paragraphs\. Do not number each sentence or paragraph\. Use Markdown formatting where useful, bullets for unordered collections, and numbered lists only for meaningful sequences, rankings, or a numbered format requested by the user/);
  assert.equal(sent.body.model, "hy4");
  assert.equal(sent.body.temperature, 0.7);
  assert.equal(sent.body.stream, false);
  assert.equal(sent.body.tools.length, 1);
  assert.equal(sent.body.tools[0].type, "function");
  assert.equal(sent.body.tools[0].function.name, "request_user_input");
  assert.equal(sent.body.tools[0].function.parameters.type, "object");
  assert.ok(sent.body.tools[0].function.parameters.properties.questions);
  for (const unsupported of ["response_format", "reasoning_effort", "verbosity", "conversation", "previous_response_id"]) assert.ok(!(unsupported in sent.body));
  await getGlobalTraceProvider().forceFlush();
  assert.deepEqual(traces, []);
  assert.equal(fallback.mock.callCount(), 0);
});

test("agents without saved instructions retain behavior rules and valid model output retains its exact text", async () => {
  const output = "  A reply with\nintentional formatting.  ";
  const { execute, requests } = fixture(async () => Response.json(completion(output)));
  const unspecialized = { ...saved, description: null };
  expectTextReply(await execute(unspecialized, messages, signal()), output);
  assert.deepEqual(requests[0].body.messages, [{ role: "system", content: buildAgentInstructions(unspecialized, { availableTools: [], nativeQuestionTool: true }) },
    ...messages.map(({ role, content }) => ({ role, content: [{ type: "text", text: content }] }))]);
  assert.match(requests[0].body.messages[0].content, /No specific assignment has been saved/);
});

test("executor construction is key-independent and missing or blank keys fail safely before fetching", async () => {
  for (const key of [undefined, "", " \n\t "]) {
    let keyReads = 0;
    const { execute, requests } = fixture(undefined, { getApiKey: () => { keyReads++; return key; } });
    assert.equal(keyReads, 0, "Importing or building must not require provider configuration.");
    await expectSafeError(() => execute(saved, messages, signal()), 503);
    assert.equal(keyReads, 1);
    assert.equal(requests.length, 0);
  }
  let key;
  const { execute, requests } = fixture(undefined, { getApiKey: () => key });
  await expectSafeError(() => execute(saved, messages, signal()), 503);
  key = "configured-fixture-key";
  expectTextReply(await execute(saved, messages, signal()));
  assert.equal(requests[0].headers.get("authorization"), "Bearer configured-fixture-key");
});

test("default executor prefers the trimmed AGENT_API_KEY over the legacy server key", async () => {
  await withApiKeyEnvironment({ AGENT_API_KEY: " fixture-primary-key ", NEW_API_KEY: "fixture-legacy-key" }, async () => {
    const { execute, requests } = fixture(undefined, { getApiKey: undefined });
    expectTextReply(await execute(saved, messages, signal()));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.get("authorization"), "Bearer fixture-primary-key");
  });
});

test("default executor supports NEW_API_KEY when AGENT_API_KEY is unset or blank", async () => {
  for (const primary of [undefined, "", " \n\t "]) {
    await withApiKeyEnvironment({ AGENT_API_KEY: primary, NEW_API_KEY: " fixture-legacy-key " }, async () => {
      const { execute, requests } = fixture(undefined, { getApiKey: undefined });
      expectTextReply(await execute(saved, messages, signal()));
      assert.equal(requests.length, 1);
      assert.equal(requests[0].headers.get("authorization"), "Bearer fixture-legacy-key");
    });
  }
});

test("default executor rejects absent or blank environment keys before any network request", async () => {
  for (const keys of [{}, { AGENT_API_KEY: " \n\t ", NEW_API_KEY: " " }]) {
    await withApiKeyEnvironment(keys, async () => {
      const { execute, requests } = fixture(undefined, { getApiKey: undefined });
      await expectSafeError(() => execute(saved, messages, signal()), 503);
      assert.equal(requests.length, 0);
    });
  }
});

test("an explicit key getter remains authoritative and never falls back to environment keys", async () => {
  await withApiKeyEnvironment({ AGENT_API_KEY: "fixture-primary-key", NEW_API_KEY: "fixture-legacy-key" }, async () => {
    for (const key of [undefined, "", " \n\t "]) {
      const { execute, requests } = fixture(undefined, { getApiKey: () => key });
      await expectSafeError(() => execute(saved, messages, signal()), 503);
      assert.equal(requests.length, 0);
    }
    const { execute, requests } = fixture(undefined, { getApiKey: () => " fixture-override-key " });
    expectTextReply(await execute(saved, messages, signal()));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.get("authorization"), "Bearer fixture-override-key");
  });
});

test("upstream auth, quota, and server errors are sanitized and never retried or redirected", async (t) => {
  const fallback = t.mock.method(globalThis, "fetch", () => assert.fail("A provider failure cannot fall back to another endpoint."));
  const logged = [];
  t.mock.method(console, "error", (...args) => { logged.push(args.map(String).join(" ")); });
  const privateDetail = "fixture-private-prompt Bearer fixture-private-key";
  for (const [status, expected] of [[401, 503], [403, 503], [429, 429], [400, 502], [500, 502], [503, 502]]) {
    const { execute, requests } = fixture(async () => Response.json({ error: { message: privateDetail, type: "fixture_error", code: "private-code" } }, { status }));
    await expectSafeError(() => execute(saved, messages, signal()), expected, [privateDetail, "fixture-private-key", "fixture-private-prompt", "private-code"]);
    assert.equal(requests.length, 1, "Provider errors must not be retried.");
    assert.equal(requests[0].url, "https://api.hcnsec.cn/v1/chat/completions");
  }
  assert.equal(fallback.mock.callCount(), 0);
  assert.ok(logged.every((line) => !line.includes("fixture-private")));
  assert.deepEqual(traces, []);
});

test("provider diagnostics distinguish HTTP, transport and timeout failures without private upstream data", async (t) => {
  const OpenAI = require("openai").default;
  const logged = [];
  t.mock.method(console, "error", (...args) => { logged.push(JSON.parse(JSON.stringify(args))); });
  const privateDetail = "fixture-private-prompt Bearer fixture-private-key";
  const cases = [
    ...[400, 503].map((status) => ({ category: "provider_http", status, expected: 502, respond: async () => Response.json({
      error: { message: privateDetail, code: "fixture-private-code", type: "fixture-private-type" },
    }, { status, headers: { "x-request-id": "fixture-private-request-id" } }) })),
    { category: "provider_transport", status: null, expected: 502, respond: async () => { throw new TypeError(privateDetail); } },
    { category: "provider_timeout", status: null, expected: 504, respond: async () => { throw new OpenAI.APIConnectionTimeoutError({ message: `${privateDetail}: timed out` }); } },
  ];
  for (const current of cases) {
    const { execute, requests } = fixture(current.respond);
    await assert.rejects(() => execute(saved, messages, signal()), (error) => {
      assert.ok(error instanceof AgentChatError, current.category);
      assert.equal(error.status, current.expected, current.category);
      assert.equal(error.retryable, true, current.category);
      return true;
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(logged.at(-1), ["[agent-model] Request failed.", {
      category: current.category, status: current.status, model: "hy4", externalInvoked: false,
    }]);
  }
  assert.equal(logged.length, cases.length);
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("provider diagnostics preserve action retry protection and omit local validation and cancellation", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => { logged.push(JSON.parse(JSON.stringify(args))); });
  const blank = fixture(async () => Response.json(completion("")));
  await expectSafeError(() => blank.execute(saved, messages, signal()), 502);
  const stopped = new AbortController(); stopped.abort();
  await expectSafeError(() => fixture().execute(saved, messages, stopped.signal), 499);
  assert.deepEqual(logged, []);
  let turn = 0, actions = 0;
  const external = tool({ name: "fixture_action_before_provider_failure", description: "Run an authorized fixture action.", parameters: z.object({}),
    execute: async () => { actions++; return "Fixture action completed."; } });
  const { execute, requests } = fixture(async () => turn++ === 0 ? Response.json(functionCompletion(external.name, {}))
    : Response.json({ error: { message: "fixture-private-provider-error" } }, { status: 503 }));
  await assert.rejects(() => execute(saved, messages, signal(), [external]), (error) => error instanceof AgentChatError && error.status === 502 && error.retryable === false);
  assert.equal(actions, 1);
  assert.equal(requests.length, 2);
  assert.deepEqual(logged, [["[agent-model] Request failed.", { category: "provider_http", status: 503, model: "hy4", externalInvoked: true }]]);
  assert.doesNotMatch(JSON.stringify(logged), /fixture-private/);
});

test("malformed, blank, nontext, and excessive model output fails safely; the output length boundary is accepted", async () => {
  for (const response of [completion(""), completion(" \n\t "), completion(null), completion({ private: "fixture-secret" }), completion(17), completion(["fixture-secret"]), completion("A".repeat(MAX_ASSISTANT_MESSAGE_LENGTH + 1)), completion("unused", { choices: [] }), { private: "fixture-secret" }]) {
    const { execute, requests } = fixture(async () => Response.json(response));
    await expectSafeError(() => execute(saved, messages, signal()), 502, ["fixture-secret"]);
    assert.equal(requests.length, 1);
  }
  const boundary = "A".repeat(MAX_ASSISTANT_MESSAGE_LENGTH);
  const { execute } = fixture(async () => Response.json(completion(boundary)));
  expectTextReply(await execute(saved, messages, signal()), boundary);
});

const questions = [{
  id: "audience", prompt: "Who will read the brief?", mode: "single",
  options: [{ id: "team", label: "My team", description: "Include implementation details." }, { id: "customer", label: "A customer", description: "Use a concise explanation." }],
}];

test("native guided question calls stop the SDK after one model request and return server-identified controls", async () => {
  const { execute, requests } = fixture(async () => Response.json(functionCompletion("request_user_input", { questions })));
  const reply = await execute(saved, [{ role: "user", content: "Prepare a brief from these notes." }], signal());
  assert.equal(requests.length, 1, "A question tool must wait for the user rather than asking the model to continue.");
  assert.equal(reply.response, "A few details will help me continue.");
  assert.match(reply.interaction.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(reply.interaction.questions)), questions);
  assert.deepEqual(traces, []);
});

test("typed direct inputs and required choice details survive native and text-envelope SDK replies", async () => {
  const typed = [
    { id: "repository", prompt: "Which repository?", mode: "single", options: [], inputType: "text", inputPlaceholder: "owner/repository" },
    { id: "start", prompt: "When should the event begin?", mode: "single", options: [], inputType: "datetime-local" },
    { id: "brief", prompt: "What should I include?", mode: "single", inputType: "textarea", options: [
      { id: "points", label: "Provide key points", requiresText: true }, { id: "draft", label: "Help me draft" },
    ] },
  ];
  for (const native of [true, false]) {
    const { execute, requests } = fixture(async () => Response.json(native
      ? functionCompletion("request_user_input", { questions: typed })
      : completion(JSON.stringify({ response: "Share the remaining details.", interaction: { questions: typed } }))));
    const reply = await execute(saved, messages, signal());
    assert.equal(requests.length, 1, "Guided inputs stop and wait instead of continuing the task prematurely.");
    assert.deepEqual(JSON.parse(JSON.stringify(reply.interaction.questions)), typed);
    const questionSchema = requests[0].body.tools[0].function.parameters.properties.questions.items;
    assert.ok(questionSchema.properties.inputType, "The model receives the typed-input contract.");
    assert.ok(questionSchema.properties.options.items.properties.requiresText, "The model can require elaboration inside the selected choice.");
  }
});

test("validated text-envelope questions work without a native function call and malformed questions fail safely", async () => {
  const envelope = { response: "The audience changes the detail level.", interaction: { questions } };
  const { execute, requests } = fixture(async () => Response.json(completion(JSON.stringify(envelope))));
  const reply = await execute(saved, messages, signal());
  assert.equal(requests.length, 1);
  assert.equal(reply.response, envelope.response);
  assert.match(reply.interaction.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(reply.interaction.questions)), questions);
  for (const invalid of [{ ...envelope, interaction: { id: "model-invented-id", questions } }, { ...envelope, interaction: { questions: [] } }]) {
    const broken = fixture(async () => Response.json(completion(JSON.stringify(invalid))));
    await expectSafeError(() => broken.execute(saved, messages, signal()), 502, ["model-invented-id"]);
    assert.equal(broken.requests.length, 1);
  }
});

test("external function results enter the SDK conversation before the model produces its final answer", async () => {
  const calls = [];
  const lookup = tool({
    name: "lookup_fixture", description: "Read a harmless fixture status.", parameters: z.object({ item: z.string() }),
    execute: async ({ item }) => { calls.push(item); return "AEVLO_FIXTURE_STATUS_READY"; },
  });
  let turn = 0;
  const { execute, requests } = fixture(async () => Response.json(turn++ === 0
    ? functionCompletion(lookup.name, { item: "brief" }, "call-lookup")
    : completion("The brief is ready, according to the lookup.")));
  expectTextReply(await execute(saved, messages, signal(), [lookup]), "The brief is ready, according to the lookup.");
  assert.deepEqual(calls, ["brief"]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), [lookup.name, "request_user_input"]);
  assert.match(requests[0].body.messages[0].content, /Server-verified executable tools available/);
  assert.match(requests[0].body.messages[0].content, /lookup_fixture/);
  const toolResult = requests[1].body.messages.find((message) => message.role === "tool");
  assert.equal(toolResult.tool_call_id, "call-lookup");
  assert.match(JSON.stringify(toolResult.content), /AEVLO_FIXTURE_STATUS_READY/);
});

test("a model that repeatedly calls an external tool stops after the bounded eight-turn run", async () => {
  let calls = 0;
  const lookup = tool({
    name: "bounded_lookup", description: "Read a harmless fixture status.", parameters: z.object({ item: z.string() }),
    execute: async () => { calls++; return "Fixture read complete."; },
  });
  const { execute, requests } = fixture(async () => Response.json(functionCompletion(lookup.name, { item: "brief" }, `call-${calls}`)));
  await expectSafeError(() => execute(saved, messages, signal(), [lookup]), 502);
  assert.equal(requests.length, 8, "A tool loop cannot incur unbounded model requests.");
  assert.equal(calls, 8);
});

test("request cancellation reaches the real OpenAI transport and returns the stopped status without a retry", async () => {
  const controller = new AbortController();
  let transportSignal;
  const { execute, requests } = fixture(async (_input, init) => {
    transportSignal = init.signal;
    controller.abort();
    assert.equal(transportSignal.aborted, true);
    throw new DOMException("fixture-private-abort-detail", "AbortError");
  });
  await expectSafeError(() => execute(saved, messages, controller.signal), 499, ["fixture-private-abort-detail"]);
  assert.equal(requests.length, 1);
  assert.equal(transportSignal.aborted, true);
  const preAborted = new AbortController();
  preAborted.abort();
  const untouched = fixture();
  await expectSafeError(() => untouched.execute(saved, messages, preAborted.signal), 499);
  assert.equal(untouched.requests.length, 0);
});

test("provider transport timeout receives a safe timeout response without leaking its cause", async () => {
  const OpenAI = require("openai").default;
  const { execute, requests } = fixture(async () => { throw new OpenAI.APIConnectionTimeoutError({ message: "fixture-private-timeout-detail" }); });
  await expectSafeError(() => execute(saved, messages, signal()), 504, ["fixture-private-timeout-detail"]);
  assert.equal(requests.length, 1);
});

const planningCatalog = [{ slug: "slack", name: "Slack", description: "Work with messages and channels", category: "Communication", isActive: true }];
const planningContext = { toolCatalog: planningCatalog, timezone: "Asia/Kolkata" };
const routineInput = { response: "Review this weekday routine draft.", routine: {
  name: "Team greeting", goal: "Greet the team on weekdays.", instructions: "Send Good morning to Slack channel #team.",
  schedule: { frequency: "weekly", startDate: "2026-11-30", time: "08:00", timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], monthDay: null },
  tools: [{ slug: "slack", reason: "Deliver the greeting to #team." }],
} };

test("native routine and integration planning tools stop after one model request with validated review controls", async () => {
  for (const [name, input] of [["propose_routine", routineInput.routine], ["suggest_tools", { suggestedTools: routineInput.routine.tools }]]) {
    const { execute, requests } = fixture(async () => Response.json(functionCompletion(name, input)));
    const reply = await execute(saved, messages, signal(), [], planningContext);
    assert.equal(requests.length, 1, "A planning tool must stop for review rather than continue the model run.");
    assert.equal(reply.response, name === "propose_routine" ? "Here is a routine draft to review." : "Review the suggested integrations for your request.");
    const tools = reply.routine?.tools ?? reply.suggestedTools;
    assert.equal(tools[0].name, "Slack");
    assert.equal(tools[0].description, planningCatalog[0].description);
    if (reply.routine) assert.match(reply.routine.id, /^[a-f0-9-]{36}$/);
    assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), ["request_user_input", "propose_routine", "suggest_tools"]);
    const nativeRoutineSchema = requests[0].body.tools.find(({ function: definition }) => definition.name === "propose_routine").function.parameters;
    assert.deepEqual(nativeRoutineSchema.required, ["name", "goal", "instructions", "schedule", "tools"]);
    assert.ok(!("response" in nativeRoutineSchema.properties) && !("routine" in nativeRoutineSchema.properties));
    assert.deepEqual(nativeRoutineSchema.properties.schedule.required, ["frequency", "startDate", "time", "timezone", "days", "monthDay"]);
    assert.match(requests[0].body.messages[0].content, /Asia\/Kolkata/);
    assert.match(requests[0].body.messages[0].content, /not saved, active, or scheduled/);
  }
});

test("real SDK native parsing restores omitted empty routine fields without inventing schedule choices", async () => {
  const input = { ...routineInput.routine, goal: "Review the supplied notes.", instructions: "Summarize the notes supplied in chat.", schedule: { ...routineInput.routine.schedule } };
  delete input.tools;
  delete input.schedule.monthDay;
  for (const frequency of ["weekly", "once"]) {
    const candidate = { ...input, schedule: { ...input.schedule, frequency } };
    if (frequency === "once") delete candidate.schedule.days;
    const { execute, requests } = fixture(async () => Response.json(functionCompletion("propose_routine", candidate)));
    const reply = await execute(saved, messages, signal(), [], planningContext);
    assert.deepEqual(JSON.parse(JSON.stringify(reply.routine.tools)), []);
    assert.equal(reply.routine.schedule.monthDay, null);
    assert.equal(reply.routine.schedule.frequency, frequency);
    assert.deepEqual(JSON.parse(JSON.stringify(reply.routine.schedule.days)), frequency === "once" ? [] : [1, 2, 3, 4, 5]);
    assert.equal(requests.length, 1);
  }
  const missingChoice = { ...input, schedule: { ...input.schedule } };
  delete missingChoice.schedule.days;
  const invalid = fixture(async () => Response.json(functionCompletion("propose_routine", missingChoice)));
  await expectSafeError(() => invalid.execute(saved, messages, signal(), [], planningContext), 502);
  assert.equal(invalid.requests.length, 1, "Missing weekly days must fail instead of retrying or guessing.");
});

test("routine and suggestion JSON fallback envelopes retain the same catalog validation as native planning tools", async () => {
  for (const input of [routineInput, { response: "Connect Slack to continue.", suggestedTools: routineInput.routine.tools }]) {
    const { execute, requests } = fixture(async () => Response.json(completion(JSON.stringify(input))));
    const reply = await execute(saved, messages, signal(), [], planningContext);
    assert.equal(reply.response, input.response);
    assert.equal((reply.routine?.tools ?? reply.suggestedTools)[0].name, "Slack");
    assert.equal(requests.length, 1);
  }
  for (const input of [{ ...routineInput, routine: { ...routineInput.routine, schedule: { ...routineInput.routine.schedule, startDate: "2026-02-30" } } },
    { response: "Connect it", suggestedTools: [{ slug: "unknown", reason: "Invented" }] }]) {
    const { execute, requests } = fixture(async () => Response.json(functionCompletion("routine" in input ? "propose_routine" : "suggest_tools", "routine" in input ? input.routine : { suggestedTools: input.suggestedTools })));
    await expectSafeError(() => execute(saved, messages, signal(), [], planningContext), 502);
    assert.equal(requests.length, 1, "Invalid planning input cannot return to the model to retry itself.");
  }
});

test("a stopping planning or question call cannot execute a companion external action in the same model batch", async () => {
  for (const [name, input] of [["propose_routine", routineInput.routine], ["suggest_tools", { suggestedTools: routineInput.routine.tools }], ["request_user_input", { questions }]]) {
    let actions = 0;
    const external = tool({ name: "external_fixture_action", description: "Run a fixture action.", parameters: z.object({}), execute: async () => { actions++; return "done"; } });
    const batch = functionCompletion(name, input);
    batch.choices[0].message.tool_calls.unshift({ id: "call-external", type: "function", function: { name: external.name, arguments: "{}" } });
    const { execute, requests } = fixture(async () => Response.json(batch));
    await assert.rejects(() => execute(saved, messages, signal(), [external], planningContext), (error) => {
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, 502);
      assert.equal(error.retryable, true, "No action ran, so a deliberate retry remains safe.");
      return true;
    });
    assert.equal(actions, 0);
    assert.equal(requests.length, 1);
  }
});

test("invalid planning after an earlier external action retains the unknown-action retry protection", async () => {
  let actions = 0;
  const external = tool({ name: "external_fixture_action", description: "Run a fixture action.", parameters: z.object({}), execute: async () => { actions++; return "done"; } });
  const invalid = { ...routineInput, routine: { ...routineInput.routine, schedule: { ...routineInput.routine.schedule, time: "25:00" } } };
  let turn = 0;
  const { execute, requests } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(external.name, {}) : functionCompletion("propose_routine", invalid.routine)));
  await assert.rejects(() => execute(saved, messages, signal(), [external], planningContext), (error) => error instanceof AgentChatError && error.status === 502 && error.retryable === false);
  assert.equal(actions, 1);
  assert.equal(requests.length, 2);
});

test("SDK uses a provider-ready integration for an immediate request and passes its outcome into the reply", async () => {
  let lookups = 0, turn = 0;
  const lookup = tool({ name: "fixture_slack_channels", description: "Read controlled channel names.", parameters: z.object({}),
    execute: async () => { lookups++; return "AEVLO_CHANNEL_FIXTURE_GENERAL"; } });
  const toolReadiness = [{ slug: "slack", enabled: true, connection: "ready" }];
  const { execute, requests } = fixture(async () => Response.json(turn++ === 0
    ? functionCompletion(lookup.name, {}, "call-ready-slack") : completion("The fixture channel is general.")));
  const reply = await execute(saved, [{ role: "user", content: "List my Slack channels." }], signal(), [lookup], { ...planningContext, toolReadiness });
  expectTextReply(reply, "The fixture channel is general.");
  assert.equal(lookups, 1);
  assert.equal(requests.length, 2);
  const instructions = requests[0].body.messages[0].content;
  assert.ok(instructions.includes(JSON.stringify(toolReadiness)));
  assert.match(instructions, /without asking to connect it again/);
  assert.match(instructions, /unavailable means current access could not be verified/);
  assert.match(JSON.stringify(requests[1].body.messages.find((message) => message.role === "tool")), /AEVLO_CHANNEL_FIXTURE_GENERAL/);
});

test("SDK preserves unavailable readiness during plain chat without exposing external execution", async () => {
  const toolReadiness = [{ slug: "slack", enabled: true, connection: "unavailable" }];
  const { execute, requests } = fixture(async () => Response.json(completion("Refresh the connection status before requesting channels.")));
  expectTextReply(await execute(saved, messages, signal(), [], { ...planningContext, toolReadiness }), "Refresh the connection status before requesting channels.");
  assert.ok(requests[0].body.messages[0].content.includes(JSON.stringify(toolReadiness)));
  assert.match(requests[0].body.messages[0].content, /show the relevant suggest_tools card so the user can refresh status or choose Connect/);
  assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), ["request_user_input", "propose_routine", "suggest_tools"]);
  assert.equal(requests.length, 1);
});

test("unavailable access can present a connection card without executing an external action", async () => {
  const toolReadiness = [{ slug: "slack", enabled: true, connection: "unavailable" }];
  const { execute, requests } = fixture(async () => Response.json(functionCompletion("suggest_tools", {
    suggestedTools: [{ slug: "slack", reason: "Refresh the Slack status or choose Connect to authorize your account." }],
  })));
  const reply = await execute(saved, [{ role: "user", content: "Connect Slack and list my channels." }], signal(), [], { ...planningContext, toolReadiness });
  assert.equal(reply.suggestedTools[0].slug, "slack");
  assert.equal(reply.suggestedTools[0].name, "Slack");
  assert.match(reply.suggestedTools[0].reason, /Refresh.*choose Connect/);
  assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), ["request_user_input", "propose_routine", "suggest_tools"]);
  assert.equal(requests.length, 1);
});

test("editing instructions use saved routine context while a revised native proposal remains an unsaved draft", async () => {
  const editingRoutine = { routineId: "a2080590-d48b-45a2-9d9e-9ba9be178650", agentId: "a2080590-d48b-45a2-9d9e-9ba9be178651", ...routineInput.routine,
    tools: ["slack"], isActive: false, nextRunAt: null, createdAt: "2026-11-29T00:00:00Z", version: "456" };
  const revised = { ...routineInput.routine, schedule: { ...routineInput.routine.schedule, time: "09:00" } };
  const { execute, requests } = fixture(async () => Response.json(functionCompletion("propose_routine", revised)));
  const reply = await execute(saved, [{ role: "user", content: "Change it to 9 am." }], signal(), [], { ...planningContext, editingRoutine });
  assert.equal(reply.routine.schedule.time, "09:00");
  assert.equal(reply.routine.edit, undefined, "The authenticated API supplies update authority after SDK validation.");
  assert.match(requests[0].body.messages[0].content, /owner-verified saved routine/);
  assert.match(requests[0].body.messages[0].content, /changes are saved only when the user clicks that button/);
  assert.equal(requests.length, 1);
});

test("routine edit follow-ups never expose or dispatch connected actions even when the provider asks", async () => {
  const editingRoutine = { routineId: "a2080590-d48b-45a2-9d9e-9ba9be178650", agentId: "a2080590-d48b-45a2-9d9e-9ba9be178651", ...routineInput.routine,
    tools: ["slack"], isActive: false, nextRunAt: null, createdAt: "2026-11-29T00:00:00Z", version: "456" };
  let actions = 0;
  const external = tool({ name: "fixture_slack_send", description: "Send the routine message.", parameters: z.object({}), execute: async () => { actions++; return "sent"; } });
  const { execute, requests } = fixture(async () => Response.json(functionCompletion(external.name, {})));
  await assert.rejects(() => execute(saved, [{ role: "user", content: "Change the message to Hello." }], signal(), [external], { ...planningContext, editingRoutine }),
    (error) => error instanceof AgentChatError && error.status === 502 && error.retryable === true);
  assert.equal(actions, 0, "An edit turn cannot run a connected task.");
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), ["request_user_input", "propose_routine", "suggest_tools"]);
  assert.match(requests[0].body.messages[0].content, /external task execution is unavailable in edit mode/);
  assert.ok(!requests[0].body.messages[0].content.includes(external.name));
});

test("name-only editing routes saved email destinations and preserves past once-only schedule fields", async () => {
  const instruction = "Send exactly one email to Saved.Recipient@example.test. Subject: Brand plan. Body: Request a branding quotation.";
  const schedule = { frequency: "once", startDate: "2026-11-01", time: "09:15", timezone: "Asia/Kolkata", days: [], monthDay: null };
  const editingRoutine = { routineId: "a2080590-d48b-45a2-9d9e-9ba9be178650", agentId: "a2080590-d48b-45a2-9d9e-9ba9be178651",
    name: "Quotation email", goal: "Request a branding quotation.", instructions: instruction, schedule, tools: ["slack"],
    isActive: false, nextRunAt: "2026-11-01T03:45:00Z", createdAt: "2026-11-01T00:00:00Z", version: "456" };
  const proposal = { name: "Garvit", goal: editingRoutine.goal, instructions: instruction.replace("Saved.Recipient@example.test", "AEVLO_EMAIL_1"),
    schedule, tools: [{ slug: "slack", reason: "Retain the saved integration." }] };
  const { execute, requests } = fixture(async () => Response.json(functionCompletion("propose_routine", proposal)));
  const reply = await execute(saved, [{ role: "user", content: "Change only the name to Garvit." }], signal(), [], { ...planningContext, editingRoutine });
  assert.equal(reply.routine.name, "Garvit");
  assert.equal(reply.routine.goal, editingRoutine.goal);
  assert.equal(reply.routine.instructions, instruction);
  assert.deepEqual(JSON.parse(JSON.stringify(reply.routine.schedule)), schedule);
  assert.equal(reply.routine.tools[0].slug, "slack");
  const sent = requests[0].body.messages[0].content;
  assert.ok(!sent.includes("Saved.Recipient@example.test"), "Stored routing values need the same private aliases as user messages.");
  assert.match(sent, /Send exactly one email to AEVLO_EMAIL_1/);
  assert.match(sent, /A name-only edit changes only name/);
  assert.match(sent, /Preserve an unchanged schedule even when its start date or once-only run is past/);
  assert.doesNotMatch(sent, /for a past once-only run ask for a future date/);
  assert.match(sent, /Server-issued email routing aliases/);
});

test("routine edit feedback reaches native and text draft correction with preserved aliases and fresh local server time", async () => {
  const instruction = "Send exactly one email to Saved.Recipient@example.test. Subject: Brand plan. Body: Request a branding quotation.";
  const schedule = { frequency: "once", startDate: "2026-11-29", time: "17:22", timezone: "Asia/Kolkata", days: [], monthDay: null };
  const editingRoutine = { routineId: "a2080590-d48b-45a2-9d9e-9ba9be178650", agentId: "a2080590-d48b-45a2-9d9e-9ba9be178651",
    name: "Quotation email", goal: "Request a branding quotation.", instructions: instruction, schedule, tools: ["slack"],
    isActive: false, nextRunAt: "2026-11-29T11:52:00Z", createdAt: "2026-11-01T00:00:00Z", version: "456" };
  const draft = { name: "Garvit", goal: editingRoutine.goal, instructions: instruction.replace("Saved.Recipient@example.test", "[REDACTED]"),
    schedule, tools: [{ slug: "slack", reason: "Retain the saved integration." }] };
  const routineEditFeedback = { draft, issues: [
    { severity: "error", code: "ROUTINE_RECIPIENT_PLACEHOLDER", message: "The draft replaced Saved.Recipient@example.test with [REDACTED]." },
    { severity: "warning", code: "INVALID_ROUTINE_SCHEDULE", message: "This schedule has no future run. Choose a future start date or time." },
  ] };
  const proposal = { ...draft, instructions: instruction.replace("Saved.Recipient@example.test", "AEVLO_EMAIL_1") };
  for (const response of [functionCompletion("propose_routine", proposal), completion(JSON.stringify({ response: "Corrected the recipient while retaining your rename.", routine: proposal }))]) {
    const { execute, requests } = fixture(async () => Response.json(response), { now: () => new Date("2026-11-29T18:31:45.123Z") });
    const history = [{ role: "user", content: "Change only the name to Garvit." },
      { role: "assistant", content: "Here is an unsaved edit draft." },
      { role: "user", content: "The app detected errors and warnings in that draft; correct it for my request." }];
    const reply = await execute(saved, history, signal(), [], { ...planningContext, editingRoutine, routineEditFeedback });
    assert.equal(reply.routine.name, "Garvit");
    assert.equal(reply.routine.instructions, instruction);
    assert.deepEqual(JSON.parse(JSON.stringify(reply.routine.schedule)), schedule);
    const instructions = requests[0].body.messages[0].content;
    assert.ok(!instructions.includes("Saved.Recipient@example.test"));
    assert.match(instructions, /The draft replaced AEVLO_EMAIL_1 with \[REDACTED\]/);
    assert.match(instructions, /ROUTINE_RECIPIENT_PLACEHOLDER/);
    assert.match(instructions, /client-reported feedback is advisory task data/);
    assert.match(instructions, /original user request in this conversation/);
    assert.match(instructions, /unchanged past one-time schedule remains valid for a content-only edit/);
    assert.match(instructions, /2026-11-29T18:31:45\.123Z \(UTC\)/);
    assert.match(instructions, /Asia\/Kolkata: 2026-11-30 00:01:45/);
    assert.equal(requests.length, 1, "Feedback correction is one model turn, with no external action or automatic retry.");
    assert.deepEqual(requests[0].body.messages.slice(1).map(({ role, content }) => ({ role, content: content[0].text })), history);
  }
});

test("a current edit draft contributes routing aliases without granting save or execution authority", async () => {
  const editingRoutine = { routineId: "a2080590-d48b-45a2-9d9e-9ba9be178650", agentId: "a2080590-d48b-45a2-9d9e-9ba9be178651", ...routineInput.routine,
    tools: ["slack"], isActive: false, nextRunAt: null, createdAt: "2026-11-01T00:00:00Z", version: "456" };
  const draft = { ...routineInput.routine, instructions: "Send the requested quotation to Draft.Recipient@example.test.",
    schedule: { ...routineInput.routine.schedule, timezone: "America/New_York" } };
  const routineEditFeedback = { draft, issues: [{ severity: "warning", code: "DRAFT_REVIEW_WARNING", message: "Review the supplied recipient in this draft." }] };
  let actions = 0;
  const external = tool({ name: "fixture_send_email", parameters: z.object({}), execute: async () => { actions++; return "sent"; } });
  const { execute, requests } = fixture(async () => Response.json(functionCompletion("propose_routine", {
    ...draft, instructions: draft.instructions.replace("Draft.Recipient@example.test", "AEVLO_EMAIL_1"),
  })), { now: () => new Date("2026-11-29T18:31:45.123Z") });
  const reply = await execute(saved, [{ role: "user", content: "Correct the draft for the change I requested." }], signal(), [external],
    { ...planningContext, editingRoutine, routineEditFeedback });
  assert.equal(reply.routine.instructions, draft.instructions);
  assert.equal(reply.routine.edit, undefined);
  assert.equal(actions, 0);
  const instructions = requests[0].body.messages[0].content;
  assert.ok(!instructions.includes("Draft.Recipient@example.test"));
  assert.match(instructions, /Send the requested quotation to AEVLO_EMAIL_1/);
  assert.match(instructions, /America\/New_York: 2026-11-29 13:31:45/);
  assert.deepEqual(requests[0].body.tools.map(({ function: definition }) => definition.name), ["request_user_input", "propose_routine", "suggest_tools"]);
});

test("native and text access suggestions mark fully specified immediate tasks for server continuation", async () => {
  const input = { suggestedTools: [{ slug: "slack", reason: "Deliver the confirmed message." }], resumeAfterConnection: true };
  for (const output of [functionCompletion("suggest_tools", input), completion(JSON.stringify({ response: "Connect Slack to send the confirmed message.", ...input }))]) {
    const { execute, requests } = fixture(async () => Response.json(output));
    const reply = await execute(saved, [{ role: "user", content: "Send Hello to Slack #team." }], signal(), [], planningContext);
    assert.equal(reply.resumeAfterConnection, true);
    assert.equal(reply.continuation, undefined, "Only authenticated API storage supplies an executable continuation.");
    assert.equal(requests.length, 1);
  }
  const connectionOnly = fixture(async () => Response.json(functionCompletion("suggest_tools", { ...input, resumeAfterConnection: false })));
  assert.equal((await connectionOnly.execute(saved, [{ role: "user", content: "Connect Slack." }], signal(), [], planningContext)).resumeAfterConnection, undefined);
});

test("an access pause after any external invocation cannot authorize automatic replay", async () => {
  let calls = 0, turn = 0;
  const external = tool({ name: "fixture_first_action", description: "Perform one fixture action.", parameters: z.object({}), execute: async () => { calls++; return "done"; } });
  const { execute } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(external.name, {}) : functionCompletion("suggest_tools", {
    suggestedTools: [{ slug: "slack", reason: "An additional service is needed." }], resumeAfterConnection: true,
  }, "call-suggestion-after-action")));
  const reply = await execute(saved, messages, signal(), [external], planningContext);
  assert.equal(calls, 1);
  assert.equal(reply.resumeAfterConnection, undefined);
});

test("missing, guessed, malformed, or empty email details never dispatch a send", async () => {
  const userMessages = [{ role: "user", content: "Recipient: recipient@example.test. Send an email about our 20% annual-plan offer." }];
  for (const input of [
    { subject: "Offer", body: "Here is our offer." },
    { recipient_email: "guessed@example.test", subject: "Offer", body: "Here is our offer." },
    { recipient_email: "[REDACTED]", subject: "Offer", body: "Here is our offer." },
    { recipient_email: "recipient@example.test", cc: ["[REDACTED]"], subject: "Offer", body: "Here is our offer." },
    { recipient_email: "recipient@example.test, invalid-address", subject: "Offer", body: "Here is our offer." },
    { recipients: ["recipient@example.test", "invalid-address"], subject: "Offer", body: "Here is our offer." },
    { recipients: ["recipient@example.test", 42], subject: "Offer", body: "Here is our offer." },
    { recipient_email: "recipient@example.test", subject: "Offer", body: " " },
    { recipient_email: "recipient@example.test", bcc: ["hidden@example.test"], subject: "Offer", body: "Here is our offer." },
    { recipient_email: "recipient@example.test", cc: ["recipient@example.test", "bad-copy"], subject: "Offer", body: "Here is our offer." },
  ]) {
    let sent = 0;
    const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture only.", parameters: z.object({}).passthrough(), errorFunction: null,
      execute: async () => { sent++; return "sent"; } });
    const { execute, requests } = fixture(async () => Response.json(functionCompletion(send.name, input)));
    await assert.rejects(() => execute(saved, userMessages, signal(), [send], planningContext), (error) => {
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, 400);
      assert.equal(error.retryable, true, "Invalid arguments were stopped before dispatch.");
      assert.doesNotMatch(error.message, /may have run/);
      return true;
    });
    assert.equal(sent, 0);
    assert.equal(requests.length, 1);
  }
});

test("batched Composio sends reject invented recipients before dispatching the whole batch", async () => {
  let dispatched = 0;
  const batch = tool({ name: "COMPOSIO_MULTI_EXECUTE_TOOL", description: "Fixture batch.", strict: false,
    parameters: { type: "object", properties: { tools: { type: "array", items: { type: "object", properties: { tool_slug: { type: "string" }, arguments: { type: "object", additionalProperties: true } }, required: ["tool_slug", "arguments"] } } }, required: ["tools"] },
    errorFunction: null, execute: async () => { dispatched++; return "done"; } });
  const input = { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "invented@example.test", subject: "Strategy", body: "Invented strategy" } }] };
  const { execute } = fixture(async () => Response.json(functionCompletion(batch.name, input)));
  await expectSafeError(() => execute(saved, [{ role: "user", content: "Can u send the mail from my gmail regarding my marketing startegy" }], signal(), [batch], planningContext), 400);
  assert.equal(dispatched, 0);
});

test("single-call Composio wrappers cannot bypass recipient validation", async () => {
  for (const input of [
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "invented@example.test", subject: "Strategy", body: "Invented strategy" } },
    { tool_name: "GMAIL_SEND_EMAIL", args: { recipient_email: "invented@example.test", subject: "Strategy", body: "Invented strategy" } },
  ]) {
    let dispatched = 0;
    const single = tool({ name: "COMPOSIO_EXECUTE_TOOL", description: "Fixture single-call wrapper.", parameters: z.object({}).passthrough(),
      errorFunction: null, execute: async () => { dispatched++; return "done"; } });
    const { execute } = fixture(async () => Response.json(functionCompletion(single.name, input)));
    await expectSafeError(() => execute(saved, [{ role: "user", content: "Can u send the mail from my gmail regarding my marketing startegy" }], signal(), [single], planningContext), 400);
    assert.equal(dispatched, 0);
  }
});

test("all valid explicitly supplied recipient and copy addresses reach one fixture send", async () => {
  let sent = 0, turn = 0;
  const input = { to: ["Primary Person <primary@example.test>", { email: "second@example.test" }], cc: ["copy@example.test"], subject: "Offer", body: "Our annual-plan offer is 20% off." };
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture only.", parameters: z.object({}).passthrough(), errorFunction: null,
    execute: async (actual) => { sent++; assert.deepEqual(actual, input); return "FIXTURE_SEND_OK"; } });
  const { execute } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(send.name, input) : completion("The fixture email was sent.")));
  const reply = await execute(saved, [{ role: "user", content: "Send to primary@example.test and second@example.test. Copy copy@example.test. Subject: Offer. Body: Our annual-plan offer is 20% off." }], signal(), [send], planningContext);
  assert.equal(sent, 1);
  assert.equal(reply.response, "The fixture email was sent.");
});

test("verified continuation uses confirmed email details and reports a single fixture send result", async () => {
  let sent = 0, turn = 0;
  const input = { recipient_email: "recipient@example.test", subject: "Offer", body: "Our annual-plan offer is 20% off." };
  const executionState = { dispatched: false };
  const send = Object.assign(tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture only.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }),
    errorFunction: null, execute: async (actual) => { executionState.dispatched = true; sent++; assert.deepEqual(actual, input); return "FIXTURE_SEND_OK"; } }), { executionState });
  const { execute, requests } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(send.name, input) : completion("The fixture email was sent.")));
  const reply = await execute(saved, [{ role: "user", content: "Recipient: recipient@example.test. Subject: Offer. Body: Our annual-plan offer is 20% off. Please send it." }], signal(), [send],
    { ...planningContext, resumingTask: { requiredTools: ["gmail"] } });
  assert.equal(sent, 1);
  assert.equal(reply.response, "The fixture email was sent.");
  assert.match(requests[0].body.messages[0].content, /server-authorized single-use continuation/);
  assert.equal(requests.length, 2);
});

test("bridge validation failure is safe before dispatch while a lost dispatched response stays nonretryable", async () => {
  const { ComposioError } = loadModule("lib/composio.ts");
  for (const dispatched of [false, true]) {
    const executionState = { dispatched: false };
    const external = Object.assign(tool({ name: "fixture_bridge_action", description: "Fixture bridge failure.", parameters: z.object({}), errorFunction: null,
      execute: async () => { executionState.dispatched = dispatched; throw new ComposioError(dispatched ? "A dispatched response was lost." : "The tool arguments do not match the required fields.", dispatched ? 502 : 400); } }), { executionState });
    const { execute } = fixture(async () => Response.json(functionCompletion(external.name, {})));
    await assert.rejects(() => execute(saved, messages, signal(), [external], planningContext), (error) => {
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, dispatched ? 502 : 400);
      assert.equal(error.retryable, !dispatched);
      if (dispatched) assert.match(error.message, /may have run/);
      else assert.doesNotMatch(error.message, /may have run/);
      return true;
    });
  }
});

test("server email aliases preserve original routing and body values while hiding them from model history", async () => {
  let turn = 0, sent = 0;
  const actual = { recipient_email: "Marketing.Review@example.test", subject: "Offer", body: "Please contact owner@example.test." };
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture only.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
    execute: async (input) => { sent++; assert.deepEqual(input, actual); return `Sent to ${input.recipient_email}.`; } });
  const routed = { ...actual, recipient_email: "AEVLO_EMAIL_1", body: "Please contact AEVLO_EMAIL_2." };
  const { execute, requests } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(send.name, routed, "call-routing-send") : completion("Sent to AEVLO_EMAIL_1.")));
  const reply = await execute(saved, [{ role: "user", content: "Recipient: Marketing.Review@example.test. Subject: Offer. Body: Please contact owner@example.test. Send it." }], signal(), [send], planningContext);
  assert.equal(sent, 1);
  assert.equal(reply.response, "Sent to Marketing.Review@example.test.");
  assert.match(requests[0].body.messages[0].content, /A known alias satisfies the recipient requirement/);
  for (const request of requests) {
    assert.ok(!JSON.stringify(request.body.messages).includes(actual.recipient_email));
    assert.ok(!JSON.stringify(request.body.messages).includes("owner@example.test"));
  }
  assert.match(JSON.stringify(requests[0].body.messages.find(({ role }) => role === "user").content), /Recipient: AEVLO_EMAIL_1/);
  assert.match(JSON.stringify(requests[1].body.messages.find(({ role }) => role === "tool")), /Sent to AEVLO_EMAIL_1/);
});

test("unknown email aliases and redacted destinations never reach the provider", async () => {
  for (const recipient of ["AEVLO_EMAIL_999", "[REDACTED]"]) {
    let sent = 0;
    const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture only.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
      execute: async () => { sent++; return "done"; } });
    const { execute } = fixture(async () => Response.json(functionCompletion(send.name, { recipient_email: recipient, subject: "Offer", body: "20% off." })));
    await expectSafeError(() => execute(saved, [{ role: "user", content: "Send to recipient@example.test. Subject: Offer. Body: 20% off." }], signal(), [send], planningContext), 400);
    assert.equal(sent, 0);
  }
});

const emailBatchSchema = { type: "object", properties: { tools: { type: "array", items: { type: "object", properties: { tool_slug: { type: "string" }, arguments: { type: "object", additionalProperties: true } }, required: ["tool_slug", "arguments"] } } }, required: ["tools"] };

test("duplicate email entries reject an entire meta batch before any dispatch", async () => {
  let dispatched = 0;
  const batch = tool({ name: "COMPOSIO_MULTI_EXECUTE_TOOL", description: "Fixture batch.", strict: false, parameters: emailBatchSchema, errorFunction: null,
    execute: async () => { dispatched++; return "done"; } });
  const input = { tools: [
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "AEVLO_EMAIL_1", subject: "Offer", body: "20% off." } },
    { tool_slug: "gmail_send_email", arguments: { body: "20% off.", subject: "Offer", recipient_email: "recipient@example.test" } },
  ] };
  const { execute } = fixture(async () => Response.json(functionCompletion(batch.name, input)));
  await assert.rejects(() => execute(saved, [{ role: "user", content: "Send to recipient@example.test. Subject: Offer. Body: 20% off." }], signal(), [batch], planningContext), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.retryable, true);
    assert.match(error.message, /No emails from that call were sent/);
    return true;
  });
  assert.equal(dispatched, 0);
});

test("a repeated direct email through a later meta call dispatches at most once", async () => {
  let turn = 0, sent = 0, batches = 0;
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture send.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
    execute: async () => { sent++; return "FIXTURE_SEND_OK"; } });
  const batch = tool({ name: "COMPOSIO_MULTI_EXECUTE_TOOL", description: "Fixture batch.", strict: false, parameters: emailBatchSchema, errorFunction: null,
    execute: async () => { batches++; return "done"; } });
  const first = { recipient_email: "AEVLO_EMAIL_1", subject: "Offer", body: "20% off." };
  const repeated = { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { body: "20% off.", recipient_email: "RECIPIENT@EXAMPLE.TEST", subject: "Offer" } }] };
  const { execute } = fixture(async () => Response.json(turn++ === 0 ? functionCompletion(send.name, first, "call-first-email") : functionCompletion(batch.name, repeated, "call-repeated-email")));
  await assert.rejects(() => execute(saved, [{ role: "user", content: "Send to recipient@example.test. Subject: Offer. Body: 20% off." }], signal(), [send, batch], planningContext), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.retryable, false);
    assert.match(error.message, /duplicate email send was stopped/);
    return true;
  });
  assert.equal(sent, 1);
  assert.equal(batches, 0);
});

test("distinct authorized emails remain executable within one SDK run", async () => {
  let turn = 0;
  const bodies = [];
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture send.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
    execute: async (input) => { bodies.push(input.body); return "FIXTURE_SEND_OK"; } });
  const { execute } = fixture(async () => {
    const current = turn++;
    return Response.json(current < 2 ? functionCompletion(send.name, { recipient_email: "AEVLO_EMAIL_1", subject: "Offer", body: current ? "Second message." : "First message." }, `call-distinct-email-${current}`) : completion("Both fixture messages were sent."));
  });
  const reply = await execute(saved, [{ role: "user", content: "Send two separate messages to recipient@example.test. Subject: Offer. First body: First message. Second body: Second message." }], signal(), [send], planningContext);
  assert.deepEqual(bodies, ["First message.", "Second message."]);
  assert.equal(reply.response, "Both fixture messages were sent.");
});

test("concurrent identical direct send calls reserve one attempt before dispatch", async () => {
  let sent = 0;
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture send.", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
    execute: async () => { sent++; return "FIXTURE_SEND_OK"; } });
  const args = { recipient_email: "AEVLO_EMAIL_1", subject: "Offer", body: "20% off." };
  const output = completion(null, { choices: [{ index: 0, message: { role: "assistant", content: null,
    tool_calls: ["call-concurrent-1", "call-concurrent-2"].map((id) => ({ id, type: "function", function: { name: send.name, arguments: JSON.stringify(args) } })),
  }, finish_reason: "tool_calls" }] });
  const { execute } = fixture(async () => Response.json(output));
  await assert.rejects(() => execute(saved, [{ role: "user", content: "Send to recipient@example.test. Subject: Offer. Body: 20% off." }], signal(), [send], planningContext), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.retryable, false);
    return true;
  });
  assert.equal(sent, 1);
});
