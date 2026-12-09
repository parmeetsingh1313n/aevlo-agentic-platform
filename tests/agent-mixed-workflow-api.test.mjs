import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { parseExecutionTask } = loadModule("lib/agent-execution-choice.ts");
const { createExecutionScope } = loadModule("lib/agent-execution-scope.ts");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const require = createRequire(import.meta.url);
const { tool } = require("@openai/agents");
const { z } = require("zod");
const agentId = randomUUID(), owner = "owner@example.test";
const plain = value => JSON.parse(JSON.stringify(value));
const catalog = [{ slug: "gmail", name: "Gmail", description: "Read and send email", isActive: true }];
const history = { revision: randomUUID(), pending: false, error: "", retryable: true, messages: [
  { id: 1, role: "user", text: "Fetch my GLA attendance using Steel.", example: false, createdAt: new Date().toISOString() },
  { id: 2, role: "assistant", text: "Verified attendance: Physics 74%, Mathematics 90%.", executionPreference: "steel", example: false, createdAt: new Date().toISOString() },
] };
const input = text => ({ agentId, requestId: randomUUID(), messages: [{ role: "user", content: text }], timezone: "Asia/Kolkata" });
const request = body => new Request("http://localhost/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function fixture(overrides = {}) {
  const calls = { tools: 0, catalog: 0, browser: [], execute: [], close: [], finish: [] };
  const handler = createAgentChatHandler({
    getSession: async () => ({ user: { email: owner } }),
    get: async () => ({ agentId, name: "Attendance agent", description: "Fetch attendance and report it" }),
    getActiveExecution: async () => null,
    reserveHistory: async (_email, body) => ({ requestId: body.requestId, history }),
    finishHistory: async (...args) => { calls.finish.push(args); return history; },
    getTools: async () => { calls.tools++; return { tools: [], readiness: [{ slug: "gmail", enabled: false, connection: "missing" }] }; },
    getCatalog: async () => { calls.catalog++; return catalog; },
    browserConfigured: () => true,
    getBrowserTools: async (_email, _agentId, mode) => { calls.browser.push(mode); return [{ type: "function", name: "cloud_browser_task", description: "Cloud Steel" }]; },
    assessTask: async () => ({ kind: "task", summary: "Send the verified report to the mentor", matchingTools: [], prefersConnectedTools: true, requiresBrowser: false }),
    execute: async (_agent, messages, _signal, tools, planning) => {
      calls.execute.push({ messages: plain(messages), tools, planning: plain(planning) });
      return { response: "Choose your mentor address.", interaction: { id: randomUUID(), questions: [{ id: "mentor_email", prompt: "What is your mentor's email address?", mode: "single", options: [], inputType: "email" }] } };
    },
    closeBrowserSession: async (...args) => { calls.close.push(args); return { provider: "steel", status: "stopped", sessionId: null, viewerUrl: null, message: "The browser is closed. Steel did not confirm saving its latest login changes." }; },
    ...overrides,
  });
  return { handler, calls };
}

test("delivery of an existing report uses question planning even with disconnected email and remembered Steel", async () => {
  const f = fixture();
  const response = await f.handler(request(input("Send this attendance report to my mentor email.")));
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.interaction.questions[0].inputType, "email");
  assert.equal(f.calls.execute[0].planning.executionTask.mode, "automatic");
  assert.equal(f.calls.execute[0].planning.executionTask.workflow, "tools");
  assert.equal(f.calls.execute[0].planning.toolCatalog[0].slug, "gmail");
  assert.equal(f.calls.browser.length, 0, "Missing email access must not reopen Steel");
  assert.equal(reply.executionPreference, "steel");
  assert.ok(parseExecutionTask(reply.executionTask));
});

test("a tools-only recipient clarification retains planning routing without an executable tool match", async () => {
  const activeTask = { mode: "automatic", workflow: "tools", summary: "Send attendance", scope: createExecutionScope(["Send this attendance report to my mentor email."]) };
  const f = fixture({ getActiveExecution: async () => activeTask,
    assessTask: async () => ({ kind: "task", summary: "Send to the supplied mentor", matchingTools: [], continuesTask: true }) });
  const response = await f.handler(request(input("mentor@example.test")));
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.executionTask.workflow, "tools");
  assert.equal(f.calls.browser.length, 0);
  assert.deepEqual(JSON.parse(reply.executionTask.scope).currentTaskInstructions, ["Send this attendance report to my mentor email.", "mentor@example.test"]);
});

test("explicit Steel collection plus email loads catalog and tools without substituting browser provider", async () => {
  const f = fixture({ assessTask: async () => ({ kind: "task", summary: "Fetch attendance and email the report", matchingTools: [], prefersConnectedTools: true, requiresBrowser: true }) });
  const response = await f.handler(request(input("Use Cloud Steel to fetch current GLA attendance, then send the report via Gmail to my mentor.")));
  assert.equal(response.status, 200);
  const task = f.calls.execute[0].planning.executionTask;
  assert.equal(task.mode, "steel"); assert.equal(task.workflow, "browser_and_tools");
  assert.equal(f.calls.tools, 1); assert.equal(f.calls.catalog, 1);
  assert.deepEqual(f.calls.browser, ["steel"]);
  assert.equal(f.calls.execute[0].planning.toolCatalog[0].slug, "gmail");
});

test("completed mixed collection persists a delivery-only task for later email input", async () => {
  const f = fixture({ assessTask: async () => ({ kind: "task", summary: "Fetch and send attendance", matchingTools: [], prefersConnectedTools: true, requiresBrowser: true }),
    execute: async () => ({ response: "Verified Physics attendance: 74%. Enter your mentor email.", browserWorkflowComplete: true,
      interaction: { id: randomUUID(), questions: [{ id: "mentor", prompt: "Mentor email", mode: "single", options: [], inputType: "email" }] } }) });
  const response = await f.handler(request(input("Fetch GLA attendance in Steel and email my mentor the report.")));
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.executionTask.mode, "automatic"); assert.equal(reply.executionTask.workflow, "tools");
  assert.equal(reply.browserWorkflowComplete, undefined, "Internal completion metadata cannot become a chat claim");
  assert.equal(reply.executionPreference, "steel");
});

test("mixed browser sign-in acknowledgement retains question and integration planning alongside the selected browser", async () => {
  const task = { mode: "steel", workflow: "browser_and_tools", summary: "Fetch and email attendance", scope: createExecutionScope(["Use Steel to fetch attendance and email my mentor."]) };
  const f = fixture({ getActiveExecution: async () => task, assessTask: async () => assert.fail("Saved browser login acknowledgement already has its verified task") });
  const response = await f.handler(request(input("Signed in")));
  assert.equal(response.status, 200);
  assert.equal(f.calls.tools, 1); assert.equal(f.calls.catalog, 1);
  assert.equal(f.calls.execute[0].planning.executionTask.workflow, "browser_and_tools");
  assert.deepEqual(f.calls.browser, ["steel"]);
});

test("a saved delivery continuation never re-assesses the original mixed collection into new browser work", async () => {
  const original = "Use Steel to fetch attendance and send the report through Gmail to mentor@example.test.";
  const task = { mode: "automatic", workflow: "tools", summary: "Send verified attendance", scope: createExecutionScope([original]) };
  const stored = { messages: [{ role: "user", content: original }], requiredTools: ["gmail"], timezone: "Asia/Kolkata" };
  const f = fixture({ getActiveExecution: async () => task, getContinuation: async () => stored, takeContinuation: async () => stored,
    getTools: async () => ({ tools: [], readiness: [{ slug: "gmail", enabled: true, connection: "ready" }] }),
    assessTask: async () => assert.fail("Verified remaining delivery stage must not be reclassified from historical collection text") });
  const response = await f.handler(request({ agentId, requestId: randomUUID(), continuationId: randomUUID() }));
  assert.equal(response.status, 200);
  assert.equal(f.calls.browser.length, 0);
  assert.equal(f.calls.execute[0].planning.executionTask.workflow, "tools");
});

test("stop Steel plus send mentor report closes once and continues native email planning", async () => {
  const f = fixture();
  const response = await f.handler(request(input("Send this report to my mentor email no need of the steel browser stop that")));
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(f.calls.close.length, 1);
  assert.deepEqual(f.calls.close[0].slice(0, 3), [owner, agentId, "steel"]);
  assert.equal(f.calls.browser.length, 0);
  assert.equal(reply.interaction.questions[0].inputType, "email");
  assert.match(reply.response, /browser is closed/); assert.match(reply.response, /did not confirm saving/);
  assert.equal(reply.executionTask.workflow, "tools");
});

test("unconfirmed combined browser closure prevents delivery and never claims success", async () => {
  const f = fixture({ closeBrowserSession: async () => ({ provider: "steel", status: "running", sessionId: "still-running", viewerUrl: null, message: "Still running" }) });
  const response = await f.handler(request(input("Send this report to my mentor email and close the Steel browser")));
  assert.equal(response.status, 503);
  const reply = await response.json();
  assert.equal(reply.response, undefined); assert.match(reply.error, /closure.*confirmed/i);
  assert.equal(f.calls.execute.length, 0);
});

test("persisted workflow metadata rejects invalid authority and supports browser-to-tools handoff", () => {
  const task = { mode: "automatic", workflow: "tools", summary: "Send attendance", scope: createExecutionScope(["Send report"]) };
  assert.ok(parseExecutionTask(task));
  assert.equal(parseExecutionTask({ ...task, mode: "steel" }), null);
  assert.equal(parseExecutionTask({ ...task, connectedTools: [] }), null);
  assert.ok(parseExecutionTask({ ...task, mode: "steel", workflow: "browser_and_tools" }));
});

test("closed status survives failure to discover email access after a combined request", async () => {
  const f = fixture({ getTools: async () => { throw new Error("private provider details"); } });
  const response = await f.handler(request(input("Send this report to my mentor email and close the Steel browser")));
  const reply = await response.json();
  assert.equal(f.calls.close.length, 1); assert.equal(f.calls.execute.length, 0);
  assert.match(reply.error, /browser is closed/); assert.match(reply.error, /did not confirm saving/);
  assert.doesNotMatch(reply.error, /private provider details/);
  assert.equal(reply.retryable, false);
});

test("real planner asks mentor email, suggests Gmail, and resumes verified connection without reopening Steel or duplicate send", async () => {
  let activeTask = null, connected = false, waiting = null, sends = 0, providerCalls = 0;
  const continuationId = randomUUID();
  const report = "Verified current-semester attendance: Physics 74%, Mathematics 90%.";
  const conversation = [{ role: "user", content: "Fetch my GLA attendance using Steel." }, { role: "assistant", content: report },
    { role: "user", content: "Send this attendance report to my mentor email." }];
  const completion = (name, args, id) => ({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "fixture", choices: [{ index: 0,
    message: name ? { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }
      : { role: "assistant", content: "The fixture report was sent once." }, finish_reason: name ? "tool_calls" : "stop" }] });
  const responses = [
    completion("request_user_input", { questions: [{ id: "mentor", prompt: "What is your mentor's email address?", mode: "single", options: [], inputType: "email", inputPlaceholder: "mentor@example.com" }] }, "call-email-question"),
    completion("suggest_tools", { suggestedTools: [{ slug: "gmail", reason: "Send the requested attendance report" }], resumeAfterConnection: true }, "call-connection"),
    completion("GMAIL_SEND_EMAIL", { recipient_email: "AEVLO_EMAIL_1", subject: "Current semester attendance", body: report }, "call-send"),
    completion(null),
  ];
  const send = tool({ name: "GMAIL_SEND_EMAIL", description: "Fixture email only; no external delivery", parameters: z.object({ recipient_email: z.string(), subject: z.string(), body: z.string() }), errorFunction: null,
    execute: async args => { sends++; assert.equal(args.recipient_email, "mentor@example.test"); assert.equal(args.body, report); return "Fixture send confirmed"; } });
  const requests = [];
  const execute = createAgentExecutor({ getApiKey: () => "fixture-key", getModelConfig: () => ({ model: "fixture", baseURL: "https://provider.example.test/v1", api: "chat_completions" }),
    fetch: async (_url, init) => { providerCalls++; requests.push(JSON.parse(await new Request(_url, init).text()));
      return Response.json(responses.shift()); } });
  const f = fixture({ finishHistory: undefined, execute,
    getActiveExecution: async () => activeTask,
    getTools: async () => ({ tools: connected ? [send] : [], readiness: [{ slug: "gmail", enabled: connected, connection: connected ? "ready" : "missing" }] }),
    assessTask: async (_messages, context) => ({ kind: "task", summary: "Send the verified attendance report", matchingTools: connected ? [send.name] : [], prefersConnectedTools: true, requiresBrowser: false, continuesTask: Boolean(context.activeTask) }),
    saveContinuation: async context => { waiting = context; return { continuationId, requiredTools: context.requiredTools }; },
    getContinuation: async () => waiting,
    takeContinuation: async () => { const saved = waiting; waiting = null; return saved; },
  });
  let reply = await (await f.handler(request({ ...input("unused"), messages: conversation }))).json();
  assert.equal(reply.interaction.questions[0].inputType, "email"); assert.equal(sends, 0);
  activeTask = reply.executionTask;
  conversation.push({ role: "assistant", content: reply.response }, { role: "user", content: "Use mentor@example.test as the mentor email address." });
  reply = await (await f.handler(request({ ...input("unused"), messages: conversation }))).json();
  assert.equal(reply.suggestedTools[0].slug, "gmail"); assert.equal(reply.continuation.id, continuationId); assert.equal(sends, 0);
  activeTask = reply.executionTask; connected = true;
  const body = { agentId, requestId: randomUUID(), continuationId };
  const response = await f.handler(request(body));
  assert.equal(response.status, 200); reply = await response.json();
  assert.match(reply.response, /sent once/); assert.equal(reply.executionPreference, "steel");
  assert.equal(f.calls.browser.length, 0); assert.equal(sends, 1); assert.equal(providerCalls, 4);
  assert.ok(requests.every(payload => payload.messages.some(message => JSON.stringify(message.content).includes(report))));
  assert.equal((await f.handler(request({ ...body, requestId: randomUUID() }))).status, 409);
  assert.equal(sends, 1);
});
