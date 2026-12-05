import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadModule } from "./helpers/load-ts-module.mjs";

const AGENT_MODEL = "legacy-browser-model";
const legacyConfig = () => ({ model: AGENT_MODEL, baseURL: "https://model.example.test/v1", api: "chat_completions" });
const responsesConfig = () => ({ model: "gpt-6.1-sol", baseURL: "https://responses.example.test/v1", api: "responses" });
const filename = resolve("lib/browser-tools.ts"); const nativeRequire = createRequire(filename); const { RunContext } = nativeRequire("@openai/agents"); const target = { exports: {} };
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename });
runInNewContext(compiled.outputText, { module: target, exports: target.exports, process, console, URL, Buffer, AbortController, AbortSignal, setTimeout, clearTimeout,
  require(name) { if (name === "server-only") return {}; if (name === "./agent-model-config") return { getAgentModelConfig: legacyConfig };
    if (name === "./browser-runtime") return { getBrowserSession() { throw new Error("Inject session"); }, startBrowserSession() { throw new Error("Inject start"); }, performBrowserAction() { throw new Error("Inject action"); } };
    if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`); return nativeRequire(name); } }, { filename });
const { createBrowserActionPlanner, createBrowserTaskExecutor, loadBrowserTools, BROWSER_TASK_MAX_STEPS,
  BROWSER_ACTION_TIMEOUT_MS, BROWSER_ACTION_MAX_TOKENS, BROWSER_TASK_TIMEOUT_MS } = target.exports;
const OpenAI = nativeRequire("openai").default;
const { BrowserRuntimeError } = loadModule("lib/browser-types.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const { createExecutionScope, continueExecutionScope } = loadModule("lib/agent-execution-scope.ts");
const email = "browser-owner@example.test"; const agentId = "12345678-1234-4234-8234-123456789abc";
const session = { provider: "playwright", status: "running", sessionId: "owned-browser", viewerUrl: null, startedAt: "2026-12-02T10:00:00Z", lastActivityAt: "2026-12-02T10:00:00Z", idleTimeoutSeconds: 120, message: "Ready", capabilities: ["browser"] };
const image = { mimeType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"), width: 640, height: 400 };
const complete = () => ({ type: "complete", response: "The requested availability is visible.", evidence: [{ url: "https://example.com/", detail: "Available" }] });
const context = (overrides = {}) => ({ email, agentId, provider: "playwright", signal: new AbortController().signal, authorizedScope: "Read requested website availability only.", ...overrides });
const clone = value => JSON.parse(JSON.stringify(value)); const invoke = (tool, task) => tool.invoke(new RunContext(), JSON.stringify({ task }));
function fixture(plans = [complete()], overrides = {}) {
  const calls = []; const dependencies = {
    getSession: async (...args) => { calls.push(["session", ...args]); return { ...session, provider: args[2] }; },
    start: async (...args) => { calls.push(["start", ...args]); return { ...session, provider: args[2] }; },
    act: async (owner, id, provider, action, signal) => { calls.push(["act", clone(action), owner, id, provider, signal]); return { type: action.type, message: "Observed", session: { ...session, provider },
      ...(action.type === "screenshot" ? { image: { ...image } } : { url: "https://example.com/", title: "Example", text: "Available" }) }; },
    next: async input => { calls.push(["model", input]); assert.ok(plans.length, "No extra model calls after terminal result"); return plans.shift(); }, ...overrides };
  return { calls, dependencies, execute: createBrowserTaskExecutor(dependencies) };
}
const controls = calls => calls.filter(([name, action]) => name === "act" && !["read_page", "screenshot"].includes(action.type));

const plannerInput = (overrides = {}) => ({ task: "Read the page", authorizedScope: "Read only", provider: "playwright", screenshot: image.data,
  screenshotWidth: image.width, screenshotHeight: image.height, page: { url: "https://example.com/", title: "Example", text: "Available", links: [{ url: "https://example.com/details", label: "Details" }] },
  previousActions: [], signal: new AbortController().signal, ...overrides });
const responseEnvelope = (content = JSON.stringify(complete())) => ({ id: "resp-browser-fixture", object: "response", status: "completed", error: null, incomplete_details: null,
  output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "fixture-private-reasoning" }] },
    { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content, annotations: [] }] }] });

test("Responses browser planner sends current page links and uses image input only when visual inspection is requested", async () => {
  for (const visual of [false, true]) {
    const requests = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
      const request = new Request(input, init); requests.push({ url: request.url, body: JSON.parse(await request.text()) }); return Response.json(responseEnvelope());
    } });
    assert.deepEqual(clone(await planner(plannerInput({ visual }))), complete());
    assert.equal(requests.length, 1);
    const { url, body } = requests[0];
    assert.equal(url, "https://responses.example.test/v1/responses");
    assert.equal(body.model, "gpt-6.1-sol");
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, BROWSER_ACTION_MAX_TOKENS);
    assert.deepEqual(body.text, { format: { type: "json_object" } });
    assert.match(body.input[1].content[0].text, /https:\/\/example.com\/details/);
    const screenshot = body.input[1].content.find(part => part.type === "input_image");
    if (visual) assert.deepEqual(screenshot, { type: "input_image", image_url: `data:image/jpeg;base64,${image.data}`, detail: "high" });
    else assert.equal(screenshot, undefined);
    for (const field of ["messages", "max_tokens", "temperature", "response_format", "tools"]) assert.equal(body[field], undefined);
    assert.doesNotMatch(JSON.stringify(requests), /fixture-private-reasoning/);
  }
});

test("browser model overrides switch to the Responses endpoint copied from provider instructions", async () => {
  const names = ["BROWSER_MODEL", "BROWSER_BASE_URL", "BROWSER_MODEL_API"];
  const saved = new Map(names.map(name => [name, process.env[name]]));
  try {
    process.env.BROWSER_MODEL = " custom-browser-model "; process.env.BROWSER_BASE_URL = " https://vision.example.test/v1/responses "; process.env.BROWSER_MODEL_API = " responses ";
    const requests = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: legacyConfig, fetch: async (input, init) => {
      const request = new Request(input, init); requests.push({ url: request.url, body: JSON.parse(await request.text()) }); return Response.json(responseEnvelope());
    } });
    assert.deepEqual(clone(await planner(plannerInput({ visual: false }))), complete());
    assert.equal(requests[0].url, "https://vision.example.test/v1/responses");
    assert.equal(requests[0].body.model, "custom-browser-model");
    for (const [name, value] of [["BROWSER_MODEL_API", "wrong-api"], ["BROWSER_BASE_URL", "https://private-user:private-password@vision.example.test/v1"], ["BROWSER_BASE_URL", "https://vision.example.test/v1?private-key=private-value"]]) {
      process.env.BROWSER_MODEL_API = "responses"; process.env.BROWSER_BASE_URL = "https://vision.example.test/v1"; process.env[name] = value;
      await assert.rejects(() => planner(plannerInput()), error => error.status === 503 && !/private/.test(error.message));
    }
    assert.equal(requests.length, 1, "Invalid settings must fail locally before any provider request.");
  } finally { for (const name of names) { if (saved.get(name) === undefined) delete process.env[name]; else process.env[name] = saved.get(name); } }
});

test("Responses browser failures preserve the page, never dispatch controls and allow continuation", async (t) => {
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(args));
  const cases = [
    { body: { ...responseEnvelope(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, category: "provider_output_limit" },
    { body: { ...responseEnvelope(), output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "fixture-private-refusal" }] }] }, category: "provider_incomplete" },
    { body: { ...responseEnvelope(), output: [{ type: "function_call", name: "fixture-private-tool", arguments: "{}" }] }, category: "provider_incomplete" },
    { body: responseEnvelope("fixture-private-invalid-json"), category: "provider_json" },
    { body: responseEnvelope(JSON.stringify({ type: "shell", command: "fixture-private-command" })), category: "provider_action" },
    { body: { error: { message: "fixture-private-key" } }, status: 401, category: "provider_http" },
  ];
  for (const provider of ["playwright", "browserbase"]) for (const current of cases) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      requests++; return Response.json(current.body, { status: current.status ?? 200 });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read the page", context({ provider }));
    assert.equal(result.resultType, "failed"); assert.equal(result.canContinue, true); assert.equal(controls(f.calls).length, 0); assert.equal(requests, 1);
    assert.equal(JSON.parse(logs.at(-1)[1]).category, current.category); assert.doesNotMatch(JSON.stringify(result), /fixture-private/);
  }
  assert.doesNotMatch(JSON.stringify(logs), /fixture-private/);
});

test("Responses browser planner cancellation wins before settings lookup and after a late successful response", async () => {
  const pre = new AbortController(); pre.abort(); let requests = 0, configReads = 0;
  const unavailable = createBrowserActionPlanner({ getApiKey: () => undefined, getModelConfig: () => { configReads++; throw new Error("private"); } });
  await assert.rejects(() => unavailable(plannerInput({ signal: pre.signal })), error => error.name === "AbortError");
  assert.equal(configReads, 0);
  const stop = new AbortController();
  const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => { requests++; stop.abort(); return Response.json(responseEnvelope()); } });
  await assert.rejects(() => planner(plannerInput({ signal: stop.signal })), error => error.name === "AbortError" || error instanceof OpenAI.APIUserAbortError);
  assert.equal(requests, 1);
});

test("browser planner uses the configured default and honors an explicit vision model override", async () => {
  const names = ["BROWSER_MODEL", "BROWSER_BASE_URL"];
  const saved = new Map(names.map(name => [name, process.env[name]]));
  try {
    for (const override of [false, true]) {
      if (override) {
        process.env.BROWSER_MODEL = "  explicit-vision-model  ";
        process.env.BROWSER_BASE_URL = " https://vision.example.test/v1 ";
      } else {
        delete process.env.BROWSER_MODEL; delete process.env.BROWSER_BASE_URL;
      }
      const requests = [];
      const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push({ url: request.url, body: JSON.parse(await request.text()) });
        return Response.json({ id: "chatcmpl-browser-planner", object: "chat.completion", created: 1, model: AGENT_MODEL,
          choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(complete()), reasoning_content: "fixture-private-planning-reasoning" }, finish_reason: "stop" }] });
      } });
      assert.deepEqual(clone(await planner({ task: "Read the page", authorizedScope: "Read only", provider: "playwright", screenshot: image.data,
        screenshotWidth: image.width, screenshotHeight: image.height, page: { url: "https://example.com/", title: "Example", text: "Available" },
        previousActions: [], signal: new AbortController().signal })), complete());
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.model, override ? "explicit-vision-model" : AGENT_MODEL);
      assert.equal(BROWSER_ACTION_MAX_TOKENS, 8192);
      assert.equal(requests[0].body.max_tokens, BROWSER_ACTION_MAX_TOKENS);
      assert.equal(requests[0].url, override ? "https://vision.example.test/v1/chat/completions" : "https://model.example.test/v1/chat/completions");
      assert.equal(requests[0].body.tools, undefined);
      const screenshot = requests[0].body.messages[1].content.find(item => item.type === "image_url");
      assert.equal(screenshot.image_url.detail, "high");
      assert.equal(screenshot.image_url.url, `data:image/jpeg;base64,${image.data}`);
      assert.doesNotMatch(JSON.stringify(requests), /fixture-private-planning-reasoning/);
    }
  } finally {
    for (const name of names) { if (saved.get(name) === undefined) delete process.env[name]; else process.env[name] = saved.get(name); }
  }
});

test("browser planning accepts replies after the former 25-second cutoff, bounds waiting and cancels immediately", async (t) => {
  assert.equal(BROWSER_ACTION_TIMEOUT_MS, 180_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const mode of ["success", "deadline", "cancel"]) {
    let started, release;
    const ready = new Promise((resolve) => { started = resolve; });
    const stop = new AbortController();
    const requests = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", fetch: async (_input, init) => {
      requests.push({ signal: init.signal });
      return new Promise((resolve, reject) => {
        release = () => resolve(Response.json({ id: "chatcmpl-browser-fixture", object: "chat.completion", created: 1, model: AGENT_MODEL,
          choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(complete()) }, finish_reason: "stop" }] }));
        init.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
        started();
      });
    } });
    const pending = planner({ task: "Read the page", authorizedScope: "Read only", provider: "playwright", screenshot: image.data,
      screenshotWidth: image.width, screenshotHeight: image.height, page: { url: "https://example.com/", title: "Example", text: "Available" },
      previousActions: [], signal: stop.signal });
    const outcome = pending.then((reply) => ({ reply }), (error) => ({ error }));
    await ready;
    if (mode === "cancel") {
      stop.abort();
      assert.ok((await outcome).error instanceof OpenAI.APIUserAbortError,
        "Caller cancellation must settle without advancing the clock.");
      assert.equal(requests[0].signal.aborted, true);
    } else {
      t.mock.timers.tick(25_001);
      assert.equal(requests[0].signal.aborted, false);
      if (mode === "deadline") {
        t.mock.timers.tick(BROWSER_ACTION_TIMEOUT_MS - 25_001 + 1);
        const { error } = await outcome;
        assert.equal(error.name, "BrowserPlanningError");
        assert.equal(error.category, "provider_timeout");
      } else {
        release();
        assert.deepEqual(clone((await outcome).reply), complete());
      }
    }
    assert.equal(requests.length, 1, "Waiting longer must not trigger automatic retries.");
  }
});

test("browser work can pass the former task cutoff, expires at fifteen minutes and releases its lock on cancellation", async (t) => {
  assert.equal(BROWSER_TASK_TIMEOUT_MS, 900_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (milliseconds) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException("Deadline exceeded", "TimeoutError")), milliseconds);
    return stop.signal;
  });
  for (const mode of ["success", "deadline", "cancel"]) {
    const ready = [], release = [], inputs = [];
    const started = [0, 1].map((index) => new Promise((resolve) => { ready[index] = resolve; }));
    const stop = new AbortController();
    const f = fixture([], { next: async (input) => {
      const index = inputs.push(input) - 1;
      return new Promise((resolve, reject) => {
        release[index] = resolve;
        input.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
        ready[index]();
      });
    } });
    const pending = f.execute("Read the page", context({ signal: stop.signal }));
    await started[0];
    if (mode === "cancel") {
      stop.abort();
      assert.equal((await pending).resultType, "blocked", "Cancellation must finish without advancing the clock.");
      assert.equal(inputs[0].signal.aborted, true);
    } else {
      // Two individually bounded planning steps can legitimately exceed the old task deadline.
      t.mock.timers.tick(50_001);
      release[0]({ type: "read_page" });
      await started[1];
      t.mock.timers.tick(50_001);
      assert.equal(inputs[1].signal.aborted, false);
      if (mode === "deadline") {
        t.mock.timers.tick(BROWSER_TASK_TIMEOUT_MS - 100_002 + 1);
        const result = await pending;
        assert.equal(result.resultType, "blocked");
        assert.match(result.response, /time limit/);
        assert.equal(result.canContinue, true);
      } else {
        release[1](complete());
        assert.equal((await pending).resultType, "completed");
      }
    }
    assert.equal(inputs.length, mode === "cancel" ? 1 : 2, "Timeout and cancellation cannot restart planning.");
    assert.equal(controls(f.calls).length, 0);
    assert.equal((await fixture().execute("Read the page", context())).resultType, "completed", "The task lock must be released.");
  }
});

test("browser tool discovery does not start browsers and ignores missing, mismatched and scheduled providers", async () => {
  for (const status of ["not_configured", "starting"]) { const f = fixture([], { getSession: async () => ({ ...session, status }) }); assert.equal((await loadBrowserTools(email, agentId, context(), { getSession: f.dependencies.getSession })).length, 0); assert.deepEqual(f.calls, []); }
  const f = fixture(); assert.equal((await loadBrowserTools(email, agentId, context({ scheduled: true }), { getSession: f.dependencies.getSession })).length, 0); assert.deepEqual(f.calls, []);
  assert.equal((await loadBrowserTools(email, agentId, context({ provider: "browserbase" }), { getSession: async () => session })).length, 0);
  const tools = await loadBrowserTools(email, agentId, context(), { getSession: f.dependencies.getSession, execute: f.execute }); assert.equal(tools.length, 1); assert.equal(tools[0].name, "browser_task"); assert.deepEqual(f.calls.map(([name]) => name), ["session"]);
});

test("browser execution requires original scope, rejects background work and binds every dispatch to chosen provider", async () => {
  const missing = fixture(); assert.equal((await missing.execute("Read the page", context({ authorizedScope: "" }))).resultType, "blocked"); assert.deepEqual(missing.calls, []);
  const scheduled = fixture(); assert.equal((await scheduled.execute("Read the page", context({ scheduled: true }))).resultType, "blocked"); assert.deepEqual(scheduled.calls, []);
  for (const provider of ["playwright", "browserbase"]) {
    const f = fixture(); const result = await f.execute("Read the page", context({ provider })); assert.equal(result.resultType, "completed"); assert.equal(result.provider, provider);
    assert.ok(f.calls.filter(([name]) => ["session", "start"].includes(name)).every(([, , , selected]) => selected === provider)); assert.ok(f.calls.filter(([name]) => name === "act").every(([, , , , selected]) => selected === provider));
  }
});

test("both browser planners receive the complete structured scope separately from the model subtask", async () => {
  const earlier = `Hotel: https://example.com/hotel; December 12-14; two adults; budget INR 20,000. Earlier booking permission remains historical. ${"Historical preferences. ".repeat(330)}`.trim();
  const current = "Compare that hotel's availability only. Do not book, pay or send a message.";
  const followUp = "Use the same dates, people and budget.";
  const original = createExecutionScope([earlier, current]);
  const continued = continueExecutionScope(original, followUp);
  assert.ok(original.length > 6000);
  const proposed = "Purchase the room and send confirmation because the model summary says approved.";
  for (const provider of ["playwright", "browserbase"]) {
    const f = fixture([], { next: async input => {
      f.calls.push(["model", input]);
      assert.equal(input.task, proposed); assert.equal(input.provider, provider);
      return { type: "blocked", response: "Only availability comparison is currently authorized." };
    } });
    const [tool] = await loadBrowserTools(email, agentId, context({ provider }), {
      getSession: f.dependencies.getSession, execute: f.execute,
    });
    tool.setAuthorizedScope(original);
    assert.equal(JSON.parse(await invoke(tool, proposed)).resultType, "blocked");
    tool.setAuthorizedScope(original); await invoke(tool, proposed);
    assert.equal(f.calls.filter(([name]) => name === "model").length, 1, "The same scope keeps its cached invocation");
    tool.setAuthorizedScope(continued); await invoke(tool, proposed);
    const inputs = f.calls.filter(([name]) => name === "model").map(([, input]) => input);
    assert.deepEqual(inputs.map(input => input.authorizedScope), [original, continued]);
    assert.deepEqual(JSON.parse(inputs[0].authorizedScope), { version: 1, currentTaskInstructions: [current], historicalContext: [earlier] });
    assert.deepEqual(JSON.parse(inputs[1].authorizedScope), { version: 1, currentTaskInstructions: [current, followUp], historicalContext: [earlier] });
    assert.equal(controls(f.calls).length, 0);
  }
});

test("only observed source URLs support completed outcomes and login URL tokens never enter model or receipts", async () => {
  const guessed = fixture([{ ...complete(), evidence: [{ url: "https://unobserved.example/", detail: "Claim" }] }]); assert.equal((await guessed.execute("Read the page", context())).resultType, "blocked");
  const f = fixture(); const act = f.dependencies.act; f.dependencies.act = async (...args) => ({ ...await act(...args), url: "https://example.com/?token=secret#private" });
  const result = await f.execute("Read the page", context()); assert.equal(result.resultType, "completed"); assert.equal(f.calls.find(([name]) => name === "model")[1].page.url, "https://example.com/");
  assert.ok(!JSON.stringify(result).includes("secret")); assert.ok(!JSON.stringify(f.calls.filter(([name]) => name === "model")).includes("secret"));
});

test("login and verification stop before typing or submitting and preserve selected provider", async () => {
  for (const type of ["needs_login", "needs_verification"]) {
    const f = fixture([{ type, response: "The website requires your input." }]); const result = await f.execute("Read account details", context());
    assert.equal(result.resultType, "blocked"); assert.equal(result[type === "needs_login" ? "needsLogin" : "needsVerification"], true); assert.equal(result.actions, 0); assert.equal(controls(f.calls).length, 0); assert.match(result.response, /saved browser profile/);
  }
});

test("a recognized login form returns the credential card before model planning, including CAPTCHA login pages", async () => {
  const challenge = { id: "12345678-1234-4234-8234-123456789abc", provider: "playwright", origin: "https://student.example.test", siteLabel: "student.example.test" };
  const f = fixture([], { prepareLogin: async () => challenge, next: async () => assert.fail("A visible login must not depend on a model reply.") });
  const result = await f.execute("Fetch attendance and ask for credentials in a sign-in card.", context());
  assert.equal(result.resultType, "blocked");
  assert.equal(result.needsLogin, true);
  assert.deepEqual(result.browserLogin, challenge);
  assert.equal(result.needsVerification, undefined);
  assert.equal(controls(f.calls).length, 0);
  assert.equal(f.calls.filter(([name, action]) => name === "act" && action.type === "screenshot").length, 0);
});

test("absence of a recognizable login form continues ordinary page planning", async () => {
  const f = fixture([complete()], { prepareLogin: async () => { throw new BrowserRuntimeError("No login form", 409, "BROWSER_LOGIN_FORM_REQUIRED"); } });
  const result = await f.execute("Read the page", context());
  assert.equal(result.resultType, "completed");
  assert.equal(f.calls.filter(([name]) => name === "model").length, 1);
});

test("strict plans, screenshot bounds and JPEG byte limits stop before unsafe control/model calls", async () => {
  for (const plan of [{ type: "click", x: 640, y: 0 }, { type: "click", x: -1, y: 0 }, { type: "click", x: 1.5, y: 0 }, { type: "press_key", key: "Return; command" },
    { type: "shell", command: "unsafe" }, { ...complete(), extra: true }, { type: "scroll", direction: "down", amount: 11 }]) {
    const f = fixture([plan]); assert.equal((await f.execute("Read the page", context())).resultType, "failed"); assert.equal(controls(f.calls).length, 0);
  }
  for (const invalidImage of [undefined, { ...image, mimeType: "image/png" }, { ...image, data: "not base64!" }, { ...image, data: Buffer.alloc(128 * 1024 + 1, 255).toString("base64") },
    { ...image, width: 1281 }, { ...image, height: 801 }, { ...image, width: 0 }, { ...image, data: Buffer.from("not jpeg").toString("base64") }]) {
    const f = fixture([], { act: async (owner, id, provider, action) => ({ type: action.type, image: invalidImage, session, message: "Observed" }) });
    assert.equal((await f.execute("Read the page", context())).resultType, "failed"); assert.equal(f.calls.filter(([name]) => name === "model").length, 0);
  }
});

test("clicks scale from compressed screenshot and action trail excludes typed data and URL queries", async () => {
  const f = fixture([{ type: "inspect_page" }, { type: "click", x: 320, y: 200 }, { type: "type_text", text: "private ordinary form detail" }, { type: "open_url", url: "https://example.com/path?q=private" }, complete()]);
  const result = await f.execute("Read the page", context()); assert.equal(result.resultType, "completed"); assert.equal(result.actions, 3);
  assert.deepEqual(controls(f.calls)[0][1], { type: "click", x: 640, y: 400 });
  const history = clone(f.calls.filter(([name]) => name === "model").at(-1)[1].previousActions); assert.deepEqual(history, ["Requested current screenshot", "click", "type_text", "Opened https://example.com"]);
  assert.ok(!JSON.stringify(history).includes("private")); assert.ok(!JSON.stringify(result).includes(image.data));
});

test("text-only coordinate clicks are discarded and replanned with a current screenshot before dispatch", async () => {
  for (const provider of ["playwright", "browserbase"]) {
    const f = fixture([{ type: "click", x: 1, y: 1 }, { type: "click", x: 320, y: 200 }, complete()]);
    const result = await f.execute("Read the page", context({ provider }));
    assert.equal(result.resultType, "completed");
    assert.equal(result.actions, 1);
    assert.deepEqual(controls(f.calls).map(([, action]) => action), [{ type: "click", x: 640, y: 400 }]);
    const plans = f.calls.filter(([name]) => name === "model").map(([, input]) => input);
    assert.deepEqual(plans.map(input => input.visual), [false, true, false]);
    assert.equal(plans[0].screenshot, "");
    assert.equal(plans[1].screenshot, image.data);
    assert.deepEqual(clone(plans[1].previousActions), ["Requested current screenshot before a coordinate click"]);
    assert.equal(f.calls.filter(([name, action]) => name === "act" && action.type === "screenshot").length, 1);
  }
});

test("planner output and provider failures preserve either browser and permit a fresh continuation without retries", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  const envelope = (content, finish_reason = "stop") => ({ choices: [{ index: 0, message: { role: "assistant", content, reasoning_content: "fixture-private-planner-reasoning" }, finish_reason }] });
  const failures = [
    { category: "provider_output_limit", body: envelope("fixture-private-cutoff", "length") },
    { category: "provider_incomplete", body: envelope("fixture-private-filtered", "content_filter") },
    { category: "provider_envelope", body: { choices: [] } },
    { category: "provider_json", body: envelope("fixture-private-invalid-json") },
    { category: "provider_action", body: envelope(JSON.stringify({ type: "shell", command: "fixture-private-command" })) },
    { category: "provider_http", status: 401, body: { error: { message: "fixture-private-provider-key" } } },
    { category: "provider_http", status: 413, body: { error: { message: "fixture-private-provider-size" } } },
  ];
  for (const provider of ["playwright", "browserbase"]) for (const failure of failures) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", fetch: async () => {
      requests++;
      return Response.json(failure.body, { status: failure.status ?? 200 });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read the page", context({ provider }));
    assert.equal(result.resultType, "failed");
    assert.equal(result.provider, provider);
    assert.equal(result.canContinue, true);
    assert.match(result.response, /page is preserved/);
    assert.equal(result.actions, 0);
    assert.equal(requests, 1);
    assert.equal(controls(f.calls).length, 0);
    const metadata = JSON.parse(logs.at(-1)[1]);
    assert.equal(metadata.category, failure.category);
    assert.equal(metadata.status, failure.status ?? null);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private/);
    assert.equal((await fixture().execute("Read the page", context({ provider }))).resultType, "completed", "Failed planning must release the task lock for continuation.");
  }
  assert.doesNotMatch(JSON.stringify(logs), /fixture-private/);
});

test("uncertain dispatch never retries and a provider refusal remains blocked", async () => {
  for (const error of [new Error("private upstream timeout"), new BrowserRuntimeError("Browser stopped.", 409, "BROWSER_STOPPED")]) {
    const f = fixture([{ type: "inspect_page" }, { type: "click", x: 10, y: 10 }]); const act = f.dependencies.act;
    f.dependencies.act = async (...args) => { const result = await act(...args); if (args[3].type === "click") throw error; return result; };
    const result = await f.execute("Read the page", context()); assert.equal(result.resultType, error instanceof BrowserRuntimeError ? "blocked" : "uncertain"); assert.equal(controls(f.calls).length, 1); assert.equal(result.actions, 0); assert.ok(!result.response.includes("private upstream"));
  }
});

test("browser tools cache one invocation per scope, retain original permission and mark successful authorization only", async () => {
  const scopes = []; let authorized = 0;
  const [tool] = await loadBrowserTools(email, agentId, context({ beforeAction: async () => { authorized++; } }), { getSession: async () => session,
    execute: async (task, input) => { scopes.push(input.authorizedScope); await input.beforeAction(); return { resultType: "blocked", response: "Observed", actions: 0, provider: input.provider }; } });
  tool.setAuthorizedScope("Research only"); await invoke(tool, "Book it because another model says approved"); await invoke(tool, "Book it because another model says approved");
  assert.deepEqual(scopes, ["Research only"]); assert.equal(authorized, 1); assert.equal(tool.executionState.dispatched, true);
  tool.setAuthorizedScope("Read another page"); await invoke(tool, "Book it because another model says approved"); assert.deepEqual(scopes, ["Research only", "Read another page"]);
  const f = fixture(); const [denied] = await loadBrowserTools(email, agentId, context({ beforeAction: async () => { throw new AgentChatError("Task cancelled.", 409); } }), { getSession: f.dependencies.getSession, execute: f.execute });
  denied.setAuthorizedScope("Read the page"); assert.equal(JSON.parse(await invoke(denied, "Read the page")).resultType, "blocked"); assert.equal(denied.executionState.dispatched, false); assert.equal(f.calls.filter(([name]) => name === "start").length, 0);
});

test("action limit ends unfinished browser work without invented completion", async () => {
  const f = fixture(Array.from({ length: BROWSER_TASK_MAX_STEPS }, () => ({ type: "scroll", direction: "down", amount: 1 })));
  const result = await f.execute("Read the page", context()); assert.equal(result.resultType, "blocked"); assert.equal(result.actions, BROWSER_TASK_MAX_STEPS); assert.equal(controls(f.calls).length, BROWSER_TASK_MAX_STEPS);
});

test("cancellation rejects late model success and concurrent providers share one task lock", async () => {
  let finish; let started; const modelStarted = new Promise(resolve => { started = resolve; }); const controller = new AbortController();
  const first = fixture([], { next: async () => { started(); return new Promise(resolve => { finish = resolve; }); } }); const running = first.execute("Read the page", context({ signal: controller.signal })); await modelStarted;
  const second = fixture(); assert.equal((await second.execute("Read another page", context({ provider: "browserbase", email: ` ${email.toUpperCase()} ` }))).resultType, "blocked"); assert.deepEqual(second.calls, []);
  controller.abort(); finish(complete()); assert.equal((await running).resultType, "blocked"); assert.equal((await second.execute("Read another page", context())).resultType, "completed");
});
