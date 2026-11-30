import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const { tool } = require("@openai/agents"); const { z } = require("zod");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { hasFailedScheduledToolResult, scheduledToolkitsForCall, scheduledAgentResultSchema } = loadModule("lib/scheduled-agent.ts");
const saved = { name: "Saved worker", description: "Follow the saved task." };
const messages = [{ role: "user", content: "Send the saved note to general." }];
const scheduled = (requiredToolkits = ["slack"]) => ({ routineName: "Daily note", goal: "Deliver the note", scheduledFor: "2026-11-29T03:30:00.000Z",
  timezone: "Asia/Kolkata", requiredToolkits, beforeExternalAction: async () => {} });
const signal = () => new AbortController().signal;
function completion(content) {
  return { id: "chatcmpl-scheduled", object: "chat.completion", created: 1, model: "hy4",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
}
function call(name, args, id = "call-scheduled") {
  const result = completion(null); result.choices[0].message.tool_calls = [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }];
  result.choices[0].finish_reason = "tool_calls"; return result;
}
function fixture(replies) {
  const requests = [];
  const execute = createAgentExecutor({ getApiKey: () => "fixture-server-key", now: () => new Date("2026-11-29T03:30:00.000Z"), fetch: async (input, init) => {
    const request = new Request(input, init); requests.push(JSON.parse(await request.text()));
    assert.ok(replies.length, "An unfinished routine must not make extra model calls."); return Response.json(replies.shift());
  } }); return { execute, requests };
}
const completionCall = (status = "succeeded", response = "The saved task completed.") => call("complete_routine", { status, response }, "call-complete");

test("background SDK exposes completion and reviewed external tools, with no interactive or planning tools", async () => {
  const f = fixture([completionCall("blocked", "The saved destination is missing.")]);
  const result = await f.execute(saved, messages, signal(), [], undefined, scheduled([]));
  assert.equal(result.executionStatus, "blocked");
  assert.equal(f.requests[0].model, "hy4");
  assert.deepEqual(f.requests[0].tools.map(({ function: fn }) => fn.name), ["complete_routine"]);
  assert.match(f.requests[0].messages[0].content, /cannot ask the user questions/);
  assert.match(f.requests[0].messages[0].content, /every required integration/);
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

test("a successful actual action supports completion and a failed nested action prevents a success claim", async () => {
  for (const output of [{ resultType: "completed", data: { message_ts: "fixture-ts" }, error: null },
    { resultType: "completed", data: { tools: [{ successful: false, error: "missing message_ts" }] }, error: null },
    { resultType: "completed", data: { status: "error", error: "Tool failed" }, error: null }]) {
    let dispatches = 0; let authorizations = 0;
    const external = tool({ name: "SLACK_SEND_MESSAGE", description: "Send saved message", parameters: z.object({ text: z.string() }), errorFunction: null,
      execute: async () => { dispatches++; return JSON.stringify(output); } });
    const context = scheduled(); context.beforeExternalAction = async () => { authorizations++; };
    const f = fixture([call("SLACK_SEND_MESSAGE", { text: "Good morning" }), completionCall()]);
    const result = await f.execute(saved, messages, signal(), [external], undefined, context);
    assert.equal(dispatches, 1); assert.equal(authorizations, 1); assert.equal(f.requests.length, 2);
    assert.equal(result.executionStatus, output.data.message_ts ? "succeeded" : "failed");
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
    execute: async () => { batches++; return JSON.stringify({ resultType: "completed", data: { tools: [{ successful: true }, { successful: true }] }, error: null }); }, errorFunction: null });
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
  await assert.rejects(() => f.execute(saved, messages, signal(), [external], undefined, scheduled()), /may have run before this reply stopped/);
  assert.equal(dispatches, 1); assert.equal(f.requests.length, 1);
});

test("unattended completion accepts uncertainty and error detection includes nested provider envelopes", () => {
  assert.equal(scheduledAgentResultSchema.safeParse({ status: "uncertain", response: "The result could not be confirmed." }).success, true);
  for (const value of [{ resultType: "blocked" }, { status: "FAILED" }, { error: "provider error" }, { successful: false },
    JSON.stringify({ resultType: "completed", data: [{ success: false }] })]) assert.equal(hasFailedScheduledToolResult(value), true);
  assert.equal(hasFailedScheduledToolResult({ resultType: "completed", data: { message_ts: "fixture" }, error: null }), false);
});

test("direct and batch toolkit call evidence is derived from exact runtime arguments", () => {
  assert.deepEqual(Array.from(scheduledToolkitsForCall("SLACK_SEND_MESSAGE", "{}", ["slack", "gmail"])), ["slack"]);
  assert.deepEqual(Array.from(scheduledToolkitsForCall("COMPOSIO_MULTI_EXECUTE_TOOL", JSON.stringify({ tools: [
    { tool_slug: "SLACK_SEND_MESSAGE", arguments: {} }, { tool_slug: "GMAIL_SEND_EMAIL", arguments: {} }, { tool_slug: "SLACK_SEND_MESSAGE", arguments: {} },
  ] }), ["slack", "gmail"])), ["slack", "gmail"]);
  for (const name of ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS", "GITHUB_CREATE_ISSUE"]) assert.equal(scheduledToolkitsForCall(name, "{}", ["slack"]).length, 0);
  assert.equal(scheduledToolkitsForCall("COMPOSIO_EXECUTE_TOOL", "invalid JSON", ["slack"]).length, 0);
});
