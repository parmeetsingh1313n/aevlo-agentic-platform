import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const { tool, Runner } = require("@openai/agents"); const { z } = require("zod");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { hasFailedScheduledToolResult, scheduledToolEvidence, scheduledToolkitsForCall, scheduledAgentResultSchema } = loadModule("lib/scheduled-agent.ts");
const saved = { name: "Saved worker", description: "Follow the saved task." };
const messages = [{ role: "user", content: "Send the saved note to general." }];
const scheduled = (requiredToolkits = ["slack"]) => ({ routineName: "Daily note", goal: "Deliver the note", scheduledFor: "2026-11-29T03:30:00.000Z",
  timezone: "Asia/Kolkata", requiredToolkits, beforeExternalAction: async () => {} });
const signal = () => new AbortController().signal;
function completion(content) {
  return { id: "chatcmpl-scheduled", object: "chat.completion", created: 1, model: "MiniMax-M4",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
}
function call(name, args, id = "call-scheduled") {
  const result = completion(null); result.choices[0].message.tool_calls = [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }];
  result.choices[0].finish_reason = "tool_calls"; return result;
}
function fixture(replies, api = "chat_completions") {
  const requests = [];
  const execute = createAgentExecutor({ getApiKey: () => "fixture-server-key",
    getModelConfig: () => ({ model: "MiniMax-M4", baseURL: "https://api.hcnsec.cn/v1", api }),
    now: () => new Date("2026-11-29T03:30:00.000Z"), fetch: async (input, init) => {
    const request = new Request(input, init); requests.push(JSON.parse(await request.text()));
    assert.equal(request.url, `https://api.hcnsec.cn/v1/${api === "responses" ? "responses" : "chat/completions"}`);
    assert.equal(request.headers.get("authorization"), "Bearer fixture-server-key");
    assert.equal(requests.at(-1).model, "MiniMax-M4");
    assert.ok(replies.length, "An unfinished routine must not make extra model calls."); return Response.json(replies.shift());
  } }); return { execute, requests };
}
const completionCall = (status = "succeeded", response = "The saved task completed.") => call("complete_routine", { status, response }, "call-complete");

function completionWithUsage(api, usage) {
  if (api === "chat_completions") return { ...completionCall(), usage };
  return { id: "resp-scheduled", object: "response", created_at: 1, status: "completed", error: null, incomplete_details: null,
    model: "MiniMax-M4", output: [{ id: "fc-complete", type: "function_call", call_id: "call-complete", name: "complete_routine",
      arguments: JSON.stringify({ status: "succeeded", response: "The saved task completed." }), status: "completed" }], usage };
}

for (const api of ["chat_completions", "responses"]) {
  const input = api === "responses" ? "input_tokens" : "prompt_tokens";
  const output = api === "responses" ? "output_tokens" : "completion_tokens";
  for (const [name, usage] of [
    ["total only", { total_tokens: 20 }],
    ["input only", { [input]: 10 }],
    ["missing input", { [output]: 10, total_tokens: 20 }],
    ["missing output", { [input]: 10, total_tokens: 20 }],
    ["missing total", { [input]: 10, [output]: 10 }],
    ["null input", { [input]: null, [output]: 10, total_tokens: 20 }],
    ["boolean input", { [input]: false, [output]: 10, total_tokens: 20 }],
    ["string input", { [input]: "10", [output]: 10, total_tokens: 20 }],
    ["fractional input", { [input]: 0.5, [output]: 19.5, total_tokens: 20 }],
    ["negative input", { [input]: -1, [output]: 21, total_tokens: 20 }],
    ["unsafe total", { [input]: 10, [output]: 10, total_tokens: Number.MAX_SAFE_INTEGER + 1 }],
  ]) {
    test(`scheduled ${api} usage remains unknown for ${name} provider counts`, async () => {
      const result = await fixture([completionWithUsage(api, usage)], api).execute(saved, messages, signal(), [], undefined, scheduled([]));
      assert.equal(result.executionStatus, "succeeded");
      assert.equal(result.executionDetails.usage, undefined);
    });
  }
  test(`scheduled ${api} keeps explicitly measured zero token counts`, async () => {
    const result = await fixture([completionWithUsage(api, { [input]: 0, [output]: 0, total_tokens: 0 })], api)
      .execute(saved, messages, signal(), [], undefined, scheduled([]));
    assert.ok(result.executionDetails.usage, "Explicit zero counts are measured provider usage.");
    assert.deepEqual(JSON.parse(JSON.stringify(result.executionDetails.usage)),
      { requests: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0, coverage: "integration-model" });
  });
}

test("scheduled execution exposes real step verdicts and measured usage without tool payloads", async () => {
  const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async () => JSON.stringify({ resultType: "completed", data: { private_value: "not retained" } }) });
  const f = fixture([call(external.name, { text: "Private message body" }), completionCall()]);
  const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled());
  assert.ok(result.executionDetails, "Scheduled results must include checked execution details.");
  assert.deepEqual(JSON.parse(JSON.stringify(result.executionDetails)), { version: 1,
    steps: [{ name: "SLACK_SEND_MESSAGE", phase: "tool", status: "succeeded" }], evidence: [],
    usage: { requests: 2, inputTokens: 20, outputTokens: 20, totalTokens: 40, coverage: "integration-model" } });
  assert.doesNotMatch(JSON.stringify(result.executionDetails), /Private message body|private_value|not retained/);
});

test("scheduled failure keeps failed step evidence and omitted provider usage remains unknown", async () => {
  const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async () => JSON.stringify({ resultType: "failed", error: "Provider failed" }) });
  const f = fixture([call(external.name, { text: "Saved note" }), completionCall()]);
  const failed = await f.execute(saved, messages, signal(), [external], undefined, scheduled());
  assert.equal(failed.executionStatus, "failed");
  assert.ok(failed.executionDetails, "Failed scheduled results must retain checked step details.");
  assert.equal(failed.executionDetails.steps[0].status, "failed");
  const reply = completionCall("succeeded", "The requested summary."); delete reply.usage;
  const unknown = await fixture([reply]).execute(saved, messages, signal(), [], undefined, scheduled([]));
  assert.equal(unknown.executionDetails.version, 1);
  assert.equal(unknown.executionDetails.usage, undefined);
});

test("background SDK exposes completion and reviewed external tools, with no interactive or planning tools", async () => {
  const f = fixture([completionCall("blocked", "The saved destination is missing.")]);
  const result = await f.execute(saved, messages, signal(), [], undefined, scheduled([]));
  assert.equal(result.executionStatus, "blocked");
  assert.equal(f.requests[0].model, "MiniMax-M4");
  assert.deepEqual(f.requests[0].tools.map(({ function: fn }) => fn.name), ["complete_routine"]);
  assert.match(f.requests[0].messages[0].content, /cannot ask the user questions/);
  assert.match(f.requests[0].messages[0].content, /every required integration/);
});

test("delivery model receives verified browser output as task data and cannot repeat the browser phase", async () => {
  const sent = [];
  const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async (args) => { sent.push(args.text); return JSON.stringify({ resultType: "completed", data: { message_ts: "fixture" } }); } });
  const f = fixture([call(external.name, { text: "Confirmed receipt 123." }), completionCall("succeeded", "Receipt 123 delivered.")]);
  const context = { ...scheduled(), browserResult: { provider: "steel", resultType: "completed", actions: 3, response: "Confirmed receipt 123.",
    evidence: [{ url: "https://example.com/form", detail: "Receipt 123 is visible." }] } };
  const result = await f.execute(saved, messages, signal(), [external], undefined, context);
  assert.equal(result.executionStatus, "succeeded"); assert.deepEqual(sent, ["Confirmed receipt 123."]);
  const instructions = f.requests[0].messages[0].content;
  assert.match(instructions, /browser phase has already completed/);
  assert.match(instructions, /Do not repeat/); assert.match(instructions, /task data/);
  assert.ok(instructions.includes('"response":"Confirmed receipt 123."'));
  assert.ok(instructions.includes('"url":"https://example.com/form"'));
  assert.deepEqual(f.requests[0].tools.map(({ function: fn }) => fn.name).sort(), ["SLACK_SEND_MESSAGE", "complete_routine"]);
});

test("text-only routine success requires a valid factual terminal completion", async () => {
  const f = fixture([completionCall("succeeded", "The requested summary.")]);
  const result = await f.execute(saved, messages, signal(), [], undefined, scheduled([]));
  assert.equal(result.executionStatus, "succeeded"); assert.equal(result.response, "The requested summary.");
  const invalid = fixture([completion("I completed it.")]);
  await assert.rejects(() => invalid.execute(saved, messages, signal(), [], undefined, scheduled([])), /confirmed execution report/);
  assert.equal(invalid.requests.length, 1);
});

test("claiming integration success without a called tool is blocked", async () => {
  const f = fixture([completionCall()]);
  const result = await f.execute(saved, messages, signal(), [], undefined, scheduled());
  assert.equal(result.executionStatus, "blocked"); assert.equal(result.executionCode, "ROUTINE_ACTION_UNCONFIRMED");
});

test("provider envelope verdicts control completion while domain status and error fields remain task data", async () => {
  for (const [output, expected] of [[{ resultType: "completed", data: { message_ts: "fixture-ts", status: "error", error: "A discussed incident" }, error: null }, "succeeded"],
    [{ resultType: "failed", data: {}, error: null }, "failed"], [{ resultType: "blocked", data: {}, error: "Hook blocked execution" }, "blocked"],
    [{ resultType: "uncertain", data: {}, error: null }, "uncertain"]]) {
    let dispatches = 0; let authorizations = 0;
    const external = tool({ name: "SLACK_SEND_MESSAGE", description: "Send saved message", parameters: z.object({ text: z.string() }), errorFunction: null,
      execute: async () => { dispatches++; return JSON.stringify(output); } });
    const context = scheduled(); context.beforeExternalAction = async () => { authorizations++; };
    const f = fixture([call("SLACK_SEND_MESSAGE", { text: "Good morning" }), completionCall()]);
    const result = await f.execute(saved, messages, signal(), [external], undefined, context);
    assert.equal(dispatches, 1); assert.equal(authorizations, 1); assert.equal(f.requests.length, 2);
    assert.equal(result.executionStatus, expected);
  }
});

test("every saved required integration needs actual successful call evidence", async () => {
  const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), execute: async () => "Message delivered.", errorFunction: null });
  const f = fixture([call("SLACK_SEND_MESSAGE", { text: "Good morning" }), completionCall()]);
  const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled(["slack", "gmail"]));
  assert.equal(result.executionStatus, "blocked"); assert.equal(result.executionCode, "ROUTINE_ACTION_UNCONFIRMED");
});

test("a successful provider batch can confirm every reviewed integration", async () => {
  let batches = 0;
  const external = tool({ name: "COMPOSIO_MULTI_EXECUTE_TOOL", parameters: z.object({ tools: z.array(z.object({ tool_slug: z.string(), arguments: z.object({}).passthrough() })) }),
    execute: async () => { batches++; return JSON.stringify({ resultType: "completed", data: { results: [
      { tool_slug: "GOOGLECALENDAR_LIST_EVENTS", response: { successful: true, data: { events: [] } } },
      { tool_slug: "SLACK_SEND_MESSAGE", response: { successful: true, data: { message_ts: "fixture-ts" } } },
    ] }, error: null }); }, errorFunction: null });
  const f = fixture([call("COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "SLACK_SEND_MESSAGE", arguments: { text: "Good morning" } },
    { tool_slug: "GOOGLECALENDAR_LIST_EVENTS", arguments: {} }] }), completionCall()]);
  const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled(["slack", "googlecalendar"]));
  assert.equal(result.executionStatus, "succeeded"); assert.equal(batches, 1);
});

test("scheduled email dispatch preserves supplied routing aliases and cannot invent a recipient", async () => {
  const emailMessages = [{ role: "user", content: "Send the exact note Good morning to owner@example.com." }];
  const delivered = [];
  const external = tool({ name: "GMAIL_SEND_EMAIL", parameters: z.object({ recipient_email: z.string(), body: z.string() }), errorFunction: null,
    execute: async (args) => { delivered.push(args); return JSON.stringify({ resultType: "completed", data: { id: "fixture-message" }, error: null }); } });
  const f = fixture([call("GMAIL_SEND_EMAIL", { recipient_email: "AEVLO_EMAIL_1", body: "Good morning" }), completionCall()]);
  const result = await f.execute(saved, emailMessages, signal(), [external], undefined, scheduled(["gmail"]));
  assert.equal(result.executionStatus, "succeeded");
  assert.equal(delivered[0].recipient_email, "owner@example.com"); assert.equal(delivered[0].body, "Good morning");
  assert.ok(!JSON.stringify(f.requests).includes("owner@example.com"));
  const invalid = fixture([call("GMAIL_SEND_EMAIL", { recipient_email: "guessed@example.com", body: "Good morning" })]);
  await assert.rejects(() => invalid.execute(saved, emailMessages, signal(), [external], undefined, scheduled(["gmail"])), /actual recipient/);
  assert.equal(delivered.length, 1);
});

test("read-only discovery cannot establish that a required action completed", async () => {
  const discovery = tool({ name: "COMPOSIO_SEARCH_TOOLS", parameters: z.object({ query: z.string() }), execute: async () => "Found Slack send tool.", errorFunction: null });
  const f = fixture([call("COMPOSIO_SEARCH_TOOLS", { query: "Send Slack message" }), completionCall()]);
  const result = await f.execute(saved, messages, signal(), [discovery], undefined, scheduled());
  assert.equal(result.executionStatus, "blocked");
});

test("an external transport error stops the SDK without another model turn or repeat dispatch", async () => {
  let dispatches = 0;
  const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async () => { dispatches++; throw new Error("lost provider result with private details"); } });
  const f = fixture([call("SLACK_SEND_MESSAGE", { text: "Good morning" })]);
  const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled());
  assert.equal(result.executionStatus, "uncertain"); assert.equal(result.executionCode, "ROUTINE_ACTION_UNCERTAIN");
  assert.ok(!result.response.includes("private details"));
  assert.equal(dispatches, 1); assert.equal(f.requests.length, 1);
});

test("cancellation after scheduled completion preserves a dispatched action's uncertain outcome", async (t) => {
  const controller = new AbortController();
  const run = Runner.prototype.run;
  t.mock.method(Runner.prototype, "run", async function (...args) {
    const result = await run.apply(this, args);
    controller.abort();
    return result;
  });
  let dispatches = 0;
  const external = tool({ name: "SLACK_SEND_MESSAGE", description: "Fixture saved message", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async () => { dispatches++; return JSON.stringify({ resultType: "completed", data: { message_ts: "fixture-ts" }, error: null }); },
  });
  const f = fixture([call(external.name, { text: "Good morning" }), completionCall()]);
  const result = await f.execute(saved, messages, controller.signal, [external], undefined, scheduled());
  assert.equal(result.executionStatus, "uncertain"); assert.equal(result.executionCode, "ROUTINE_ACTION_UNCERTAIN");
  assert.equal(dispatches, 1); assert.equal(f.requests.length, 2);
});

test("execution evidence distinguishes failure, blocking and uncertainty without scanning arbitrary domain records", () => {
  assert.equal(scheduledAgentResultSchema.safeParse({ status: "uncertain", response: "The result could not be confirmed." }).success, true);
  for (const value of [{ resultType: "failed", error: null }, { result_type: "failed" }, { successful: false }]) assert.equal(hasFailedScheduledToolResult(value), true);
  for (const value of [{ resultType: "blocked" }, { resultType: "uncertain" }, { status: "FAILED", error: "Incident text" },
    { resultType: "completed", data: [{ success: false, status: "failed" }], error: null }]) assert.equal(hasFailedScheduledToolResult(value), false);
  assert.equal(hasFailedScheduledToolResult({ resultType: "completed", data: { message_ts: "fixture" }, error: null }), false);
  const raw = JSON.stringify({ tools: [{ tool_slug: "SLACK_SEND_MESSAGE", arguments: {} }, { tool_slug: "GMAIL_LIST_MESSAGES", arguments: {} }] });
  const evidence = scheduledToolEvidence("COMPOSIO_MULTI_EXECUTE_TOOL", raw, { resultType: "completed", data: { results: [
    { tool_slug: "GMAIL_LIST_MESSAGES", response: { successful: false, error: "read failed" } },
    { tool_slug: "SLACK_SEND_MESSAGE", response: { successful: true, data: { status: "failed", error: "Text describing an incident" } } },
  ] }, error: null }, ["slack", "gmail"]);
  assert.equal(evidence.status, "failed"); assert.deepEqual(Array.from(evidence.confirmedToolkits), ["slack"]);
  const missing = scheduledToolEvidence("COMPOSIO_MULTI_EXECUTE_TOOL", raw, { resultType: "completed", data: { results: [
    { tool_slug: "NOTION_GET_PAGE", response: { successful: true } },
  ] } }, ["slack", "gmail"]);
  assert.equal(missing.status, "uncertain"); assert.equal(missing.confirmedToolkits.length, 0);
});

test("a partial provider batch preserves confirmed work and the specific unfinished step", async () => {
  const external = tool({ name: "COMPOSIO_MULTI_EXECUTE_TOOL", parameters: z.object({ tools: z.array(z.object({ tool_slug: z.string(), arguments: z.object({}).passthrough() })) }),
    execute: async () => JSON.stringify({ resultType: "completed", data: { results: [
      { tool_slug: "GOOGLECALENDAR_LIST_EVENTS", response: { successful: true, data: { events: [{ summary: "Planning", id: "event-real" }] } } },
      { tool_slug: "SLACK_SEND_MESSAGE", response: { successful: false, error: "channel was archived" } },
    ] }, error: null }), errorFunction: null });
  const detail = "Calendar review found Planning. Slack delivery failed because the saved channel was archived; no message delivery is confirmed.";
  const f = fixture([call(external.name, { tools: [{ tool_slug: "GOOGLECALENDAR_LIST_EVENTS", arguments: {} },
    { tool_slug: "SLACK_SEND_MESSAGE", arguments: { text: "Planning" } }] }), completionCall("failed", detail)]);
  const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled(["googlecalendar", "slack"]));
  assert.equal(result.executionStatus, "failed"); assert.match(result.response, /Calendar review found Planning/);
  assert.match(result.response, /channel was archived/); assert.match(result.response, /Confirmed tool steps: GOOGLECALENDAR LIST EVENTS/);
});

test("uncertain receipts cannot be downgraded to failure or replayed by another model tool call", async () => {
  for (const next of [completionCall("failed", "The result was not received."), call("SLACK_SEND_MESSAGE", { text: "Good morning" }, "call-repeat")]) {
    let dispatches = 0;
    const external = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
      execute: async () => { dispatches++; return JSON.stringify({ resultType: "uncertain", data: {}, error: null }); } });
    const f = fixture([call(external.name, { text: "Good morning" }), next]);
    const result = await f.execute(saved, messages, signal(), [external], undefined, scheduled());
    assert.equal(result.executionStatus, "uncertain"); assert.equal(dispatches, 1); assert.equal(f.requests.length, 2);
    assert.match(result.response, /Check the connected service before repeating/);
  }
});

test("a failed prerequisite blocks a later dependent write before dispatch", async () => {
  let writes = 0;
  const read = tool({ name: "GOOGLECALENDAR_LIST_EVENTS", parameters: z.object({}), errorFunction: null,
    execute: async () => JSON.stringify({ resultType: "failed", data: {}, error: "calendar unavailable" }) });
  const write = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ text: z.string() }), errorFunction: null,
    execute: async () => { writes++; return "Sent"; } });
  const f = fixture([call(read.name, {}), call(write.name, { text: "Invented events" })]);
  const result = await f.execute(saved, messages, signal(), [read, write], undefined, scheduled(["googlecalendar", "slack"]));
  assert.equal(result.executionStatus, "failed"); assert.equal(writes, 0); assert.equal(f.requests.length, 2);
});

test("a seven-integration workflow feeds actual source results and a discovered destination into its dependent write", async () => {
  const sources = [
    ["GOOGLECALENDAR_LIST_EVENTS", { events: [{ id: "event-planning", summary: "Planning at 10:00" }] }],
    ["GITHUB_LIST_ISSUES", { issues: [{ id: "issue-release", title: "Release checklist", status: "blocked" }] }],
    ["NOTION_GET_PAGE", { id: "page-launch", content: "Launch approved" }],
    ["GOOGLEDOCS_GET_DOCUMENT", { documentId: "doc-brief", content: "Brief: focus on onboarding" }],
    ["REDDIT_GET_POST", { id: "post-feedback", title: "Users request clearer onboarding", error: "A field in the source discussion" }],
    ["GMAIL_LIST_MESSAGES", { messages: [{ id: "mail-partner", subject: "Partner confirmed Tuesday" }] }],
    ["SLACK_LIST_CHANNELS", { channels: [{ id: "channel-discovered", name: "general" }] }],
  ];
  const observed = [];
  const reads = sources.map(([name, data]) => tool({ name, parameters: z.object({}), errorFunction: null,
    execute: async () => { observed.push(name); return JSON.stringify({ resultType: "completed", data, error: null }); } }));
  const digest = "Planning at 10:00; Release checklist is blocked; Launch approved; focus on onboarding; users request clearer onboarding; Partner confirmed Tuesday.";
  const destination = sources.at(-1)[1].channels[0].id;
  const write = tool({ name: "SLACK_SEND_MESSAGE", parameters: z.object({ channel_id: z.string(), text: z.string() }), errorFunction: null,
    execute: async (args) => {
      assert.deepEqual(observed, sources.map(([name]) => name), "Dependent delivery waits for every actual source read.");
      assert.equal(args.channel_id, destination); assert.equal(args.text, digest);
      observed.push("SLACK_SEND_MESSAGE"); return JSON.stringify({ resultType: "completed", data: { message_ts: "confirmed-delivery" }, error: null });
    } });
  const f = fixture([...sources.map(([name], index) => call(name, {}, `call-source-${index}`)),
    call(write.name, { channel_id: destination, text: digest }, "call-destination"), completionCall("succeeded", digest)]);
  const result = await f.execute(saved, [{ role: "user", content: "Read today's Calendar, GitHub, Notion, Docs, Reddit and Gmail updates. Compose a digest and post it in Slack general." }], signal(),
    [...reads, write], undefined, scheduled(["googlecalendar", "github", "notion", "googledocs", "reddit", "gmail", "slack"]));
  assert.equal(result.executionStatus, "succeeded"); assert.equal(result.response, digest); assert.equal(f.requests.length, 9);
  for (const [, data] of sources) assert.ok(
    f.requests[7].messages.some((message) => message.role === "tool" && JSON.stringify(JSON.parse(message.content).data) === JSON.stringify(data)),
  "The model's dependent-write turn receives each actual source result.");
  assert.match(f.requests[0].messages[0].content, /dependency-ordered plan/);
});

test("direct and batch toolkit call evidence is derived from exact runtime arguments", () => {
  assert.deepEqual(Array.from(scheduledToolkitsForCall("SLACK_SEND_MESSAGE", "{}", ["slack", "gmail"])), ["slack"]);
  assert.deepEqual(Array.from(scheduledToolkitsForCall("COMPOSIO_MULTI_EXECUTE_TOOL", JSON.stringify({ tools: [
    { tool_slug: "SLACK_SEND_MESSAGE", arguments: {} }, { tool_slug: "GMAIL_SEND_EMAIL", arguments: {} }, { tool_slug: "SLACK_SEND_MESSAGE", arguments: {} },
  ] }), ["slack", "gmail"])), ["slack", "gmail"]);
  for (const name of ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS", "GITHUB_CREATE_ISSUE"]) assert.equal(scheduledToolkitsForCall(name, "{}", ["slack"]).length, 0);
  assert.equal(scheduledToolkitsForCall("COMPOSIO_EXECUTE_TOOL", "invalid JSON", ["slack"]).length, 0);
});
