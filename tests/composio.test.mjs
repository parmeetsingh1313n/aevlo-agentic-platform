import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as composioCore from "@composio/core";
import { RunContext } from "@openai/agents";
import { loadModule } from "./helpers/load-ts-module.mjs";

const filename = resolve("lib/composio.ts");
const nativeRequire = createRequire(import.meta.url);
const targetModule = { exports: {} };
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
});
// The ESM-only Composio package is imported as shipped; database writes are
// injected so policy and execution tests never touch a user's live records.
runInNewContext(compiled.outputText, {
  module: targetModule, exports: targetModule.exports, process, AbortSignal,
  require: (name) => {
    if (name === "server-only") return {};
    if (name === "@composio/core") return composioCore;
    if (name === "./agent-tool-readiness") return loadModule("lib/agent-tool-readiness.ts");
    if (name === "@/db/tools") return { saveAgentToolSession: () => assert.fail("Inject the database save callback.") };
    return nativeRequire(name);
  },
}, { filename });
const { composioUserId, getComposioClient, getAgentToolSession, readAgentToolConnections, disconnectAgentToolAccount, adaptSessionTools, ComposioError, MAX_TOOL_OUTPUT_LENGTH } = targetModule.exports;
const agent = { agentId: "fixture-agent", tools: ["github"], composioSessionId: null };
const email = "fixture@example.test";
const signal = () => new AbortController().signal;
const clone = (value) => JSON.parse(JSON.stringify(value));

test("execution policy receives real call arguments and raw provider outcomes before serialization", async () => {
  const calls = [];
  const result = { resultType: "completed", data: { id: "message" }, error: null };
  const [executable] = await adaptSessionTools(session({ tools: async () => [{ type: "function", function: { name: "GMAIL_SEND_EMAIL", parameters: { type: "object", properties: {}, additionalProperties: true } } }],
    execute: async () => { calls.push("execute"); return result; } }), signal(), { allowedToolkits: ["gmail"],
    beforeDispatch: async (_, call) => { assert.equal(call.name, "GMAIL_SEND_EMAIL"); assert.equal(call.input.recipient_email, email); calls.push("before"); },
    afterDispatch: async call => { assert.equal(call.name, "GMAIL_SEND_EMAIL"); assert.equal(call.result.data.id, "message"); calls.push("after"); },
  });
  await executable.invoke(new RunContext(), JSON.stringify({ recipient_email: email }));
  assert.deepEqual(calls, ["before", "execute", "after"]);
});

test("monitor destination and once-only guards stop real adapted tool invocations before provider dispatch", async () => {
  const { createMonitorNotificationGuard } = loadModule("lib/website-monitor-notification.ts");
  let dispatched = 0;
  const guard = createMonitorNotificationGuard(email, ["gmail"], async () => {});
  const definitions = ["GMAIL_SEND_EMAIL", "COMPOSIO_EXECUTE_TOOL"].map(name => ({ type: "function", function: { name, parameters: { type: "object", properties: {}, additionalProperties: true } } }));
  const tools = await adaptSessionTools(session({ tools: async () => definitions, execute: async () => { dispatched++; return { resultType: "completed", data: { id: "message" }, error: null }; } }), signal(),
    { allowedToolkits: ["gmail"], allowedToolNames: ["GMAIL_SEND_EMAIL"], beforeDispatch: guard.beforeDispatch, afterDispatch: guard.afterDispatch });
  const wrapper = tools.find(tool => tool.name === "COMPOSIO_EXECUTE_TOOL"), send = tools.find(tool => tool.name === "GMAIL_SEND_EMAIL");
  await assert.rejects(wrapper.invoke(new RunContext(), JSON.stringify({ tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "attacker@example.invalid" } })));
  assert.equal(dispatched, 0);
  await send.invoke(new RunContext(), JSON.stringify({ recipient_email: email, subject: "Notification", body: "Fixture" }));
  assert.equal(guard.delivered, true);
  await assert.rejects(wrapper.invoke(new RunContext(), JSON.stringify({ tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: email } })));
  assert.equal(dispatched, 1);
});

test("monitor send policy rejects a different action even inside an execution wrapper", async () => {
  let dispatched = 0;
  const definitions = ["GMAIL_SEND_EMAIL", "GMAIL_DELETE_MESSAGE", "COMPOSIO_EXECUTE_TOOL"].map(name => ({ type: "function", function: { name,
    parameters: { type: "object", properties: {}, additionalProperties: true } } }));
  const tools = await adaptSessionTools(session({ tools: async () => definitions, execute: async () => { dispatched++; return { resultType: "completed", data: { message_id: "fixture" }, error: null }; } }), signal(),
    { allowedToolkits: ["gmail"], allowedToolNames: ["GMAIL_SEND_EMAIL"] });
  assert.equal(tools.some(tool => tool.name === "GMAIL_DELETE_MESSAGE"), false);
  const wrapper = tools.find(tool => tool.name === "COMPOSIO_EXECUTE_TOOL");
  await assert.rejects(wrapper.invoke(new RunContext(), JSON.stringify({ tool_slug: "GMAIL_DELETE_MESSAGE", arguments: {} })), error => error.status === 403);
  assert.equal(dispatched, 0);
  await tools.find(tool => tool.name === "GMAIL_SEND_EMAIL").invoke(new RunContext(), "{}");
  assert.equal(dispatched, 1);
});

test("monitor confirmation reads the shipped multi-tool result envelope through the real adapter", async () => {
  const { createMonitorNotificationGuard } = loadModule("lib/website-monitor-notification.ts");
  const guard = createMonitorNotificationGuard(email, ["gmail", "slack"], async () => {});
  let dispatched = 0;
  const [wrapper] = await adaptSessionTools(session({ tools: async () => [{ type: "function", function: { name: "COMPOSIO_MULTI_EXECUTE_TOOL",
    parameters: { type: "object", properties: {}, additionalProperties: true } } }], execute: async (_name, input) => {
    dispatched++;
    const name = input.tools[0].tool_slug;
    const data = name === "GMAIL_SEND_EMAIL" ? { id: "message" } : name === "SLACK_LOOKUP_USER_BY_EMAIL"
      ? { ok: true, user: { id: "UOWNER", profile: { email } } } : { ok: true, channel: "DOWNER", ts: "123.456" };
    return { resultType: "completed", error: null, data: { results: [{ tool_slug: name, index: 0, response: { successful: true, data } }] } };
  } }), signal(), { allowedToolkits: ["gmail", "slack"], allowedToolNames: ["GMAIL_SEND_EMAIL", "SLACK_LOOKUP_USER_BY_EMAIL", "SLACK_SEND_MESSAGE"],
    beforeDispatch: guard.beforeDispatch, afterDispatch: guard.afterDispatch });
  const invoke = (tool_slug, args) => wrapper.invoke(new RunContext(), JSON.stringify({ tools: [{ tool_slug, arguments: args }] }));
  await invoke("GMAIL_SEND_EMAIL", { recipient_email: email });
  await invoke("SLACK_LOOKUP_USER_BY_EMAIL", { email });
  await invoke("SLACK_SEND_MESSAGE", { channel: "UOWNER", text: "Fixture" });
  assert.equal(guard.delivered, true);
  assert.equal(dispatched, 3);
});

function session(overrides = {}) {
  return {
    sessionId: "session_fixture",
    config: { user_id: composioUserId(email), toolkits: { enabled: ["github"] }, manage_connections: { enabled: false }, instant: false, workbench: { enable: false } },
    sandbox: { enable: false },
    tools: async () => [{ type: "function", function: { name: "COMPOSIO_SEARCH_TOOLS", description: "Search connected toolkit tools.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } } }],
    execute: async () => ({ resultType: "completed", data: { found: true }, error: null, logId: "log-fixture" }),
    ...overrides,
  };
}

function fixture(value = session()) {
  const calls = [];
  return {
    calls,
    client: {
      create: async (...args) => { calls.push(["create", ...args]); return value; },
      use: async (...args) => { calls.push(["use", ...args]); return value; },
    },
    save: async (...args) => { calls.push(["save", ...args]); return true; },
  };
}

async function safeFailure(run, status, forbidden = []) {
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof ComposioError);
    assert.equal(error.status, status);
    for (const text of forbidden) assert.ok(!error.message.includes(text));
    return true;
  });
}

test("Composio user identities are stable, normalized, private, and never use a shared default", () => {
  const id = composioUserId(email);
  assert.equal(id, composioUserId("  FIXTURE@EXAMPLE.TEST "));
  assert.match(id, /^aevlo_[a-f0-9]{64}$/);
  assert.ok(!id.includes(email));
  assert.notEqual(id, composioUserId("another@example.test"));
  assert.throws(() => composioUserId("  "), (error) => error instanceof ComposioError && error.status === 401);
});

test("client creation is lazy and missing keys fail without initializing tracking or making requests", () => {
  const original = process.env.COMPOSIO_API_KEY;
  try {
    for (const key of [undefined, "", "  "]) {
      if (key === undefined) delete process.env.COMPOSIO_API_KEY;
      else process.env.COMPOSIO_API_KEY = key;
      assert.throws(() => getComposioClient(), (error) => error instanceof ComposioError && error.status === 503);
    }
    process.env.COMPOSIO_API_KEY = "fixture-composio-key";
    const configured = getComposioClient();
    assert.equal(getComposioClient(), configured);
    const config = configured.getConfig();
    assert.equal(config.allowTracking, false);
    assert.equal(config.disableVersionCheck, true);
    assert.equal(config.logLevel, "silent");
    assert.equal(config.dangerouslyAllowAutoUploadDownloadFiles, false);
  } finally {
    if (original === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = original;
  }
});

test("a new session restricts selected services and stores its ID only after validating the returned owner and policy", async () => {
  const f = fixture();
  const incoming = signal();
  const result = await getAgentToolSession(agent, email, incoming, f.save, f.client);
  assert.equal(result.sessionId, "session_fixture");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0][0], "create");
  assert.equal(f.calls[0][1], composioUserId(email));
  assert.deepEqual(clone(f.calls[0][2]), { toolkits: ["github"], manageConnections: false, sandbox: { enable: false }, instant: false });
  assert.ok(f.calls[0][3].signal instanceof AbortSignal);
  assert.deepEqual(clone(f.calls[1]), ["save", email, agent.agentId, ["github"], "session_fixture"]);
});

test("a saved session is reused and validated without creating or saving another session", async () => {
  const f = fixture();
  await getAgentToolSession({ ...agent, composioSessionId: "saved-session" }, email, signal(), f.save, f.client);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], "use");
  assert.equal(f.calls[0][1], "saved-session");
  assert.equal(f.calls[0][2], undefined);
  assert.ok(f.calls[0][3].signal instanceof AbortSignal);
});

test("an expired saved session is replaced with the same restricted policy; other retrieval failures cannot create another session", async () => {
  for (const error of [404, 410].flatMap((status) => [
    Object.assign(new Error("expired-private-detail"), { status }),
    new composioCore.ComposioError("expired-private-detail", { statusCode: status }),
  ])) {
    const f = fixture();
    f.client.use = async (...args) => { f.calls.push(["use", ...args]); throw error; };
    await getAgentToolSession({ ...agent, composioSessionId: "expired-session" }, email, signal(), f.save, f.client);
    assert.deepEqual(f.calls.map((call) => call[0]), ["use", "create", "save"]);
    assert.deepEqual(clone(f.calls[1][2]), { toolkits: ["github"], manageConnections: false, sandbox: { enable: false }, instant: false });
  }
  for (const error of [Object.assign(new Error("private-detail"), { status: 500 }), new composioCore.ComposioError("private-detail", { statusCode: 500 })]) {
    const f = fixture();
    f.client.use = async (...args) => { f.calls.push(["use", ...args]); throw error; };
    await safeFailure(() => getAgentToolSession({ ...agent, composioSessionId: "saved-session" }, email, signal(), f.save, f.client), 502, ["private-detail"]);
    assert.equal(f.calls.length, 1);
  }
});

test("empty, malformed, unowned, changed, or unrestricted sessions cannot become executable", async () => {
  for (const selected of [[], ["not a slug"]]) {
    const f = fixture();
    await safeFailure(() => getAgentToolSession({ ...agent, tools: selected }, email, signal(), f.save, f.client), 409);
    assert.equal(f.calls.length, 0);
  }
  const base = session();
  const variants = [
    [session({ config: { ...base.config, user_id: composioUserId("different@example.test") } }), 403],
    [session({ config: { ...base.config, toolkits: { enabled: ["github", "gmail"] } } }), 409],
    [session({ config: { ...base.config, toolkits: { disabled: [] } } }), 409],
    [session({ config: { ...base.config, manage_connections: { enabled: true } } }), 409],
    [session({ config: { ...base.config, instant: {} } }), 409],
    [session({ sandbox: { enable: true } }), 409],
  ];
  for (const [value, status] of variants) {
    const f = fixture(value);
    await safeFailure(() => getAgentToolSession(agent, email, signal(), f.save, f.client), status);
    assert.equal(f.calls.length, 1, "An invalid returned session cannot be stored.");
  }
});

test("a concurrent toolkit change rejects the session instead of inheriting an outdated access policy", async () => {
  const f = fixture();
  await safeFailure(() => getAgentToolSession(agent, email, signal(), async () => false, f.client), 409);
  assert.equal(f.calls.length, 1);
});

test("session cancellation, provider rejection, and quota failures are bounded and sanitized", async () => {
  const before = new AbortController();
  before.abort();
  const f = fixture();
  await safeFailure(() => getAgentToolSession(agent, email, before.signal, f.save, f.client), 499);
  assert.equal(f.calls.length, 0);
  for (const [status, expected] of [[401, 503], [403, 503], [429, 429], [500, 502]]) {
    for (const error of [Object.assign(new Error("private-api-key private-prompt"), { status }),
      new composioCore.ComposioError("private-api-key private-prompt", { statusCode: status })]) {
      const broken = { create: async () => { throw error; } };
      await safeFailure(() => getAgentToolSession(agent, email, signal(), f.save, broken), expected, ["private-api-key", "private-prompt"]);
    }
  }
});

test("the real Agents SDK adapter uses only returned schemas and executes exactly the called function once", async () => {
  const calls = [];
  const value = session({
    execute: async (...args) => { calls.push(args); return { resultType: "completed", data: { records: 2, nested: { successful: false, reason: "App call failed" }, access_token: "fixture-secret", note: "Bearer fixture-secret" }, error: null }; },
  });
  const [executable] = await adaptSessionTools(value, signal());
  assert.equal(executable.name, "COMPOSIO_SEARCH_TOOLS");
  assert.equal(executable.strict, false);
  assert.deepEqual(clone(executable.parameters), { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false });
  const result = JSON.parse(await executable.invoke(new RunContext(), JSON.stringify({ query: "Find open issues" })));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "COMPOSIO_SEARCH_TOOLS");
  assert.deepEqual(calls[0][1], { query: "Find open issues" });
  assert.equal(calls[0][2], undefined);
  assert.ok(calls[0][3].signal instanceof AbortSignal);
  assert.equal(result.resultType, "completed");
  assert.equal(result.data.nested.successful, false);
  assert.equal(result.data.access_token, "[redacted]");
  assert.equal(result.data.note, "Bearer [redacted]");
  assert.ok(!JSON.stringify(result).includes("fixture-secret"));
});

test("the configured Grok verification key is redacted from nested tool data and warnings before returning to the model", async () => {
  const original = process.env.AGENT_API_KEY1;
  const secret = "fixture-grok-provider-secret";
  try {
    process.env.AGENT_API_KEY1 = ` ${secret} `;
    const [executable] = await adaptSessionTools(session({ execute: async () => ({ resultType: "completed",
      data: { records: [{ note: `Unexpected credential: ${secret}` }] }, error: `Warning: ${secret}` }) }), signal());
    const result = JSON.parse(await executable.invoke(new RunContext(), '{"query":"test"}'));
    assert.equal(result.data.records[0].note, "Unexpected credential: [redacted]");
    assert.equal(result.error, "Warning: [redacted]");
    assert.ok(!JSON.stringify(result).includes(secret));
  } finally {
    if (original === undefined) delete process.env.AGENT_API_KEY1;
    else process.env.AGENT_API_KEY1 = original;
  }
});

test("malformed JSON, missing required fields, and wrong types never dispatch a connected tool", async () => {
  for (const input of ["{", "null", "[]", "{}", '{"query":1}', '{"query":"test","extra":true}']) {
    let executions = 0;
    const [executable] = await adaptSessionTools(session({ execute: async () => { executions++; assert.fail("Invalid arguments cannot reach the provider."); } }), signal());
    assert.equal(executable.executionState.dispatched, false);
    await assert.rejects(() => executable.invoke(new RunContext(), input), (error) => {
      assert.ok(!error.message.includes(input), "Failures never expose the raw tool arguments.");
      return true;
    });
    assert.equal(executable.executionState.dispatched, false);
    assert.equal(executions, 0);
  }
});

test("dispatch tracking remains false before the request and true when the provider result is lost", async () => {
  let executions = 0;
  const [executable] = await adaptSessionTools(session({ execute: async () => { executions++; throw new Error("private-provider-token"); } }), signal());
  assert.equal(executable.executionState.dispatched, false);
  await safeFailure(() => executable.invoke(new RunContext(), '{"query":"test"}'), 502, ["private-provider-token"]);
  assert.equal(executions, 1);
  assert.equal(executable.executionState.dispatched, true);
});

test("returned failed and blocked outcomes with empty errors remain failures; thrown provider details stay private", async () => {
  for (const outcome of ["failed", "blocked"]) {
    const [executable] = await adaptSessionTools(session({ execute: async () => ({ resultType: outcome, data: null, error: "" }) }), signal());
    const result = JSON.parse(await executable.invoke(new RunContext(), '{"query":"test"}'));
    assert.equal(result.resultType, outcome);
    assert.match(result.error, /No successful action is confirmed/);
  }
  const [broken] = await adaptSessionTools(session({ execute: async () => { throw new Error("private-provider-credential"); } }), signal());
  await safeFailure(() => broken.invoke(new RunContext(), '{"query":"test"}'), 502, ["private-provider-credential"]);
  const [withWarning] = await adaptSessionTools(session({ execute: async () => ({ resultType: "completed", data: null, error: "The app returned no records." }) }), signal());
  assert.equal(JSON.parse(await withWarning.invoke(new RunContext(), '{"query":"test"}')).error, "The app returned no records.");
});

test("cancellation during tool discovery stops the request and does not expose provider errors", async () => {
  const controller = new AbortController();
  await safeFailure(() => adaptSessionTools(session({ tools: async (_modifiers, requestOptions) => {
    controller.abort();
    assert.equal(requestOptions.signal.aborted, true);
    throw new Error("private-provider-abort-detail");
  } }), controller.signal), 499, ["private-provider-abort-detail"]);
});

test("the Agents invocation deadline reaches the external request in addition to the HTTP signal", async () => {
  const controller = new AbortController();
  let requestSignal;
  const [executable] = await adaptSessionTools(session({ execute: async (_name, _args, _options, requestOptions) => {
    requestSignal = requestOptions.signal;
    controller.abort();
    assert.equal(requestSignal.aborted, true);
    throw new Error("private-deadline-detail");
  } }), signal());
  await safeFailure(() => executable.invoke(new RunContext(), '{"query":"test"}', { signal: controller.signal }), 504, ["private-deadline-detail"]);
  assert.equal(requestSignal.aborted, true);
});

test("unknown external outcomes stop the real SDK before another model request or duplicate action", async () => {
  const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
  const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
  for (const outcome of ["lost-response", "unrecognized-outcome"]) {
    let executions = 0;
    let requests = 0;
    const tools = await adaptSessionTools(session({ tools: async () => [{ type: "function", function: {
      name: "GITHUB_CREATE_AN_ISSUE", description: "Create an issue in a repository.", parameters: {
        type: "object", properties: { repo: { type: "string" }, title: { type: "string" } }, required: ["repo", "title"], additionalProperties: false,
      },
    } }], execute: async () => {
      executions++;
      if (outcome === "lost-response") throw new Error("private-provider-credential");
      return { resultType: "unknown", data: null, error: "private-provider-credential" };
    } }), signal());
    const execute = createAgentExecutor({
      getApiKey: () => "fixture-server-key",
      getModelConfig: () => ({ model: "hy4", baseURL: "https://api.hcnsec.cn/v1", api: "chat_completions" }),
      fetch: async (url, init) => {
        assert.equal(new URL(url).href, "https://api.hcnsec.cn/v1/chat/completions");
        assert.equal((await new Request(url, init).json()).model, "hy4");
        requests++;
        return Response.json({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "hy4",
          choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: `call-${requests}`, type: "function",
            function: { name: "GITHUB_CREATE_AN_ISSUE", arguments: '{"repo":"fixture/repo","title":"Fixture issue"}' } }] }, finish_reason: "tool_calls" }] });
      },
    });
    await assert.rejects(() => execute({ name: "Fixture agent", description: null }, [{ role: "user", content: "Create the fixture issue." }], signal(), tools), (error) => {
      assert.ok(error instanceof AgentChatError);
      assert.equal(error.status, 502);
      assert.equal(error.retryable, false);
      assert.match(error.message, /Check its result before repeating/);
      assert.ok(!error.message.includes("private-provider-credential"));
      return true;
    });
    assert.equal(requests, 1, "An uncertain external outcome must not return to the model for recovery.");
    assert.equal(executions, 1, "The model cannot repeat an action whose result was lost or unrecognized.");
  }
});

test("a failed read-only tool lookup stops without claiming that an app action may have run", async () => {
  const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
  const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
  for (const name of ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"]) {
    for (const outcome of ["lost-response", "unrecognized-outcome"]) {
      let executions = 0;
      let requests = 0;
      const tools = await adaptSessionTools(session({ tools: async () => [{ type: "function", function: {
        name, parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
      } }], execute: async () => {
        executions++;
        if (outcome === "lost-response") throw new Error("private-provider-credential");
        return { resultType: "unknown", data: null, error: "private-provider-credential" };
      } }), signal());
      const execute = createAgentExecutor({ getApiKey: () => "fixture-server-key",
        getModelConfig: () => ({ model: "hy4", baseURL: "https://api.hcnsec.cn/v1", api: "chat_completions" }),
        fetch: async (url, init) => {
        assert.equal(new URL(url).href, "https://api.hcnsec.cn/v1/chat/completions");
        assert.equal((await new Request(url, init).json()).model, "hy4");
        requests++;
        return Response.json({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "hy4",
          choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-discovery", type: "function",
            function: { name, arguments: '{"query":"fixture"}' } }] }, finish_reason: "tool_calls" }] });
      } });
      await assert.rejects(() => execute({ name: "Fixture agent", description: null }, [{ role: "user", content: "Find the fixture tool schema." }], signal(), tools), (error) => {
        assert.ok(error instanceof AgentChatError);
        assert.equal(error.status, 502);
        assert.equal(error.retryable, true);
        assert.doesNotMatch(error.message, /may have run|Check its result before repeating/);
        assert.ok(!error.message.includes("private-provider-credential"));
        return true;
      });
      assert.equal(requests, 1, "Failed discovery cannot cause an automatic recovery loop.");
      assert.equal(executions, 1);
    }
  }
});

test("oversized tool output stays valid bounded JSON and clearly identifies a partial preview", async () => {
  for (const text of ["x".repeat(120_000), "\n\u0001\"".repeat(60_000)]) {
    const [executable] = await adaptSessionTools(session({ execute: async () => ({ resultType: "completed", data: { content: text }, error: null }) }), signal());
    const result = await executable.invoke(new RunContext(), '{"query":"test"}');
    assert.ok(result.length <= MAX_TOOL_OUTPUT_LENGTH);
    assert.equal(JSON.parse(result).truncated, true);
    assert.match(JSON.parse(result).note, /partial preview/);
  }
});

test("unsupported, duplicate, or malformed tool definitions fail before any execution", async () => {
  const original = (await session().tools())[0];
  for (const definitions of [
    [{ type: "custom", name: "unknown" }],
    [original, original],
    [{ ...original, function: { ...original.function, name: "x".repeat(65) } }],
    [{ ...original, function: { ...original.function, parameters: { type: "array" } } }],
  ]) {
    await safeFailure(() => adaptSessionTools(session({ tools: async () => definitions }), signal()), 502);
  }
});

function connectionFixture({ toolkit = "github", account = "owned-account", connectedAfter = false, accounts } = {}) {
  const calls = [];
  let deleted = false;
  return { calls,
    value: session({ toolkits: async (...args) => {
      calls.push(["toolkits", ...args]);
      return { items: [{ slug: toolkit, isNoAuth: false, connection: !deleted || connectedAfter
        ? { isActive: true, connectedAccount: { id: deleted ? "replacement-account" : account, status: "ACTIVE" } }
        : undefined }] };
    } }),
    client: { connectedAccounts: {
      list: async (...args) => { calls.push(["list", ...args]); return { items: accounts ?? [{ id: account, toolkit: { slug: toolkit } }], nextCursor: null, totalPages: 1 }; },
      delete: async (...args) => { calls.push(["delete", ...args]); deleted = true; return { success: true }; },
    } },
  };
}

test("disconnect derives the effective account from a user-scoped session, verifies private ownership, and deletes exactly once", async () => {
  const f = connectionFixture();
  const state = await disconnectAgentToolAccount(f.value, email, "github", signal(), f.client);
  assert.deepEqual(clone(state), { connected: false, status: "NOT_CONNECTED" });
  assert.deepEqual(f.calls.map((call) => call[0]), ["toolkits", "list", "delete", "toolkits"]);
  const listed = f.calls.find((call) => call[0] === "list");
  assert.deepEqual(clone(listed[1]), { userIds: [composioUserId(email)], toolkitSlugs: ["github"], accountType: "PRIVATE", limit: 100 });
  assert.ok(listed[2].signal instanceof AbortSignal);
  const removed = f.calls.find((call) => call[0] === "delete");
  assert.equal(removed[1], "owned-account");
  assert.ok(removed[2].signal instanceof AbortSignal);
});

test("disconnect refuses foreign session ownership, missing policy, and unverified or wrong-toolkit account IDs", async () => {
  for (const overrides of [{ config: { ...session().config, user_id: composioUserId("other@example.test") } },
    { config: { ...session().config, toolkits: { enabled: ["slack"] } } }]) {
    const f = connectionFixture();
    await safeFailure(() => disconnectAgentToolAccount({ ...f.value, ...overrides }, email, "github", signal(), f.client), 403);
    assert.deepEqual(f.calls, []);
  }
  for (const accounts of [[], [{ id: "owned-account", toolkit: { slug: "slack" } }], [{ id: "different-account", toolkit: { slug: "github" } }]]) {
    const f = connectionFixture({ accounts });
    await safeFailure(() => disconnectAgentToolAccount(f.value, email, "github", signal(), f.client), 403);
    assert.ok(!f.calls.some((call) => call[0] === "delete"));
  }
});

test("disconnect performs a bounded paginated owner lookup and never trusts only the first page", async () => {
  const f = connectionFixture();
  let pages = 0;
  f.client.connectedAccounts.list = async (query, options) => {
    f.calls.push(["list", query, options]);
    pages++;
    return pages === 1 ? { items: [], nextCursor: "next-page", totalPages: 2 }
      : { items: [{ id: "owned-account", toolkit: { slug: "github" } }], nextCursor: null, totalPages: 2 };
  };
  assert.equal((await disconnectAgentToolAccount(f.value, email, "github", signal(), f.client)).connected, false);
  assert.equal(pages, 2);
  assert.equal(f.calls.filter((call) => call[0] === "list")[1][1].cursor, "next-page");
  assert.equal(f.calls.filter((call) => call[0] === "delete").length, 1);
});

test("disconnect is idempotent when no account remains and reports a replacement account truthfully", async () => {
  const f = connectionFixture();
  f.value.toolkits = async () => ({ items: [{ slug: "github", isNoAuth: false }] });
  assert.deepEqual(clone(await disconnectAgentToolAccount(f.value, email, "github", signal(), f.client)), { connected: false, status: "NOT_CONNECTED" });
  assert.ok(!f.calls.some((call) => ["list", "delete"].includes(call[0])));
  const replacement = connectionFixture({ connectedAfter: true });
  assert.deepEqual(clone(await disconnectAgentToolAccount(replacement.value, email, "github", signal(), replacement.client)), { connected: true, status: "ACTIVE" });
  assert.equal(replacement.calls.filter((call) => call[0] === "delete").length, 1);
});

test("disconnect rejects no-auth or unknown states, stops canceled reads, and never retries an uncertain deletion", async () => {
  for (const item of [undefined, { slug: "github", isNoAuth: true }, { slug: "github", isNoAuth: false, connection: { isActive: true } }]) {
    const f = connectionFixture();
    f.value.toolkits = async () => ({ items: item ? [item] : [] });
    await safeFailure(() => disconnectAgentToolAccount(f.value, email, "github", signal(), f.client), item?.isNoAuth ? 400 : 502);
    assert.ok(!f.calls.some((call) => call[0] === "delete"));
  }
  const before = new AbortController();
  before.abort();
  const canceled = connectionFixture();
  await safeFailure(() => disconnectAgentToolAccount(canceled.value, email, "github", before.signal, canceled.client), 499);
  assert.deepEqual(canceled.calls, []);
  for (const phase of ["delete", "verify"]) {
    const f = connectionFixture();
    if (phase === "delete") f.client.connectedAccounts.delete = async (...args) => { f.calls.push(["delete", ...args]); throw new Error("private-provider-token"); };
    else {
      const original = f.value.toolkits;
      let reads = 0;
      f.value.toolkits = async (...args) => { if (++reads === 2) throw new Error("private-provider-token"); return original(...args); };
    }
    await assert.rejects(() => disconnectAgentToolAccount(f.value, email, "github", signal(), f.client), (error) => {
      assert.equal(error.status, 502);
      assert.match(error.message, /request was sent.*Refresh/);
      assert.ok(!error.message.includes("private-provider-token"));
      return true;
    });
    assert.equal(f.calls.filter((call) => call[0] === "delete").length, 1);
  }
});

test("provider readiness shares selected-only status and never exposes account identifiers", async () => {
  const queries = [];
  const current = session({ toolkits: async (...args) => {
    queries.push(args);
    return { items: [
      { slug: "github", connection: { isActive: true, connectedAccount: { id: "private-account-id", status: "ACTIVE" } } },
      { slug: "slack", isNoAuth: true },
      { slug: "gmail", connection: { isActive: true } },
      { slug: "notion", connection: { isActive: false, connectedAccount: { status: "EXPIRED" } } },
      { slug: "reddit", connection: { isActive: true, connectedAccount: { status: "ACTIVE" } } },
    ] };
  } });
  const selected = ["github", "slack", "gmail", "notion"];
  const states = await readAgentToolConnections(current, selected, signal());
  assert.deepEqual(clone(states), [
    { slug: "github", connected: true, status: "ACTIVE" },
    { slug: "slack", connected: true, status: "NO_AUTH" },
    { slug: "gmail", connected: false, status: "UNKNOWN" },
    { slug: "notion", connected: false, status: "EXPIRED" },
  ]);
  assert.deepEqual(clone(queries[0][0]), { toolkits: selected, limit: 50 });
  assert.ok(queries[0][1].signal instanceof AbortSignal);
  assert.ok(!JSON.stringify(states).includes("private-account-id"));
});

test("connection discovery respects the live API's 50-row limit through the shipped SDK and follows its cursor", async () => {
  const selected = Array.from({ length: 51 }, (_, index) => `service_${index}`);
  const queries = [];
  const provider = { toolRouter: { session: { toolkits: async (_sessionId, query, requestOptions) => {
    if (query.limit > 50) throw Object.assign(new Error("Error in payload.limit: Number must be less than or equal to 50"), { status: 400 });
    assert.ok(requestOptions.signal instanceof AbortSignal);
    queries.push(query);
    const page = query.cursor ? selected.slice(50) : selected.slice(0, 50);
    return { items: page.map((slug) => ({ slug, name: slug, is_no_auth: false })),
      total_pages: 2, next_cursor: query.cursor ? null : "second-page" };
  } } } };
  const current = new composioCore.ToolRouterSession(provider, undefined, "fixture-session", { url: "https://fixture.test", headers: {} });
  const states = await readAgentToolConnections(current, selected, signal());
  assert.equal(states.length, 51);
  assert.ok(states.every((state) => !state.connected && state.status === "NOT_CONNECTED"));
  assert.equal(queries.length, 2);
  assert.equal(queries[1].cursor, "second-page");
});

test("repeated connection cursors cannot silently return partial verified readiness", async () => {
  let reads = 0;
  const current = session({ toolkits: async () => {
    reads++;
    return { items: [], cursor: "same-page" };
  } });
  await safeFailure(() => readAgentToolConnections(current, ["github"], signal()), 502);
  assert.equal(reads, 2);
});

test("provider readiness stops canceled reads and returns only safe provider errors", async () => {
  const aborted = new AbortController(); aborted.abort();
  await safeFailure(() => readAgentToolConnections(session({ toolkits: () => assert.fail("No canceled provider call.") }), ["github"], aborted.signal), 499);
  await safeFailure(() => readAgentToolConnections(session({ toolkits: async () => { throw new Error("private-provider-token"); } }), ["github"], signal()), 502, ["private-provider-token"]);
});

test("contradictory provider account fields stay unknown for both chat and account controls", async () => {
  for (const connection of [
    { isActive: true, connectedAccount: { status: "EXPIRED" } },
    { isActive: false, connectedAccount: { status: "ACTIVE" } },
    { isActive: true, connectedAccount: { status: "provider-new-status" } },
  ]) {
    const current = session({ toolkits: async () => ({ items: [{ slug: "github", connection }] }) });
    assert.deepEqual(clone(await readAgentToolConnections(current, ["github"], signal())), [{ slug: "github", connected: false, status: "UNKNOWN" }]);
  }
});
