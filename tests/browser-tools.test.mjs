import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadModule } from "./helpers/load-ts-module.mjs";

const AGENT_MODEL = "gpt-6.3-astra";
const responsesConfig = () => ({ model: AGENT_MODEL, baseURL: "https://sub.omniai.cc/v1", api: "responses" });
const browserEnv = {};
const filename = resolve("lib/browser-tools.ts"); const nativeRequire = createRequire(filename); const { RunContext } = nativeRequire("@openai/agents"); const target = { exports: {} };
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename });
runInNewContext(compiled.outputText, { module: target, exports: target.exports, process: { env: browserEnv }, console, URL, Buffer, AbortController, AbortSignal, setTimeout, clearTimeout, structuredClone,
  require(name) { if (name === "server-only") return {};
    if (name === "./agent-model-config") return { normalizeResponsesBaseURL: loadModule("lib/agent-model-config.ts").normalizeResponsesBaseURL,
      getAgentModelConfig: responsesConfig, getAgentApiKey: () => "fixture-agent-key" };
    if (name === "./browser-runtime") return { getBrowserSession() { throw new Error("Inject session"); }, startBrowserSession() { throw new Error("Inject start"); }, performBrowserAction() { throw new Error("Inject action"); } };
    if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`); return nativeRequire(name); } }, { filename });
const { createBrowserActionPlanner, createBrowserTaskExecutor, createManagedBrowserTaskExecutor, loadBrowserTools, BROWSER_TASK_MAX_STEPS,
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

test("browser task results are journaled under the actual session before the lease is released", async () => {
  const f = fixture(), order = [], receipts = [];
  const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, journal: async (owner, id, occurrence, task, result) => {
    order.push("journal");
    receipts.push([owner, id, occurrence, task, result.resultType]);
  } }, async (options, run) => {
    order.push("claim"); await run(options.signal); order.push("release");
  });
  assert.equal((await execute("Read availability", context())).resultType, "completed");
  assert.deepEqual(order, ["claim", "journal", "release"]);
  assert.deepEqual(receipts, [[email, agentId, session.sessionId, "Read availability", "completed"]]);
  assert.equal((await execute("Read availability", context({ expectedSessionId: "stale" }))).resultType, "blocked");
  assert.deepEqual(order.slice(3), ["claim", "release"]);
});

test("session summaries preserve evidence and uncertainty without retaining credentials or provider payloads", () => {
  const { browserTaskNote } = loadModule("lib/browser-session-journal.ts");
  const result = {
    actions: 2, resultType: "completed", response: "The October total was 18. Passcode was 456789.",
    browserLogin: { id: "private-challenge" }, image: "private-image",
    evidence: [{ url: "https://delivery.example.com/hidden-path?access_token=secret-data", detail: "18 deliveries for owner@example.org" }],
  };
  const task = "Read October totals at https://delivery.example.com/hidden-path?token=private-link. Password is 'my private password'.";
  const note = browserTaskNote(task, result);
  assert.match(note, /Read October totals[\s\S]+Completed[\s\S]+18 deliveries/);
  assert.match(note, /delivery\.example\.com/);
  assert.doesNotMatch(note, /456789|private-|my private|owner@|hidden-path|secret-data/);
  const uncertain = browserTaskNote(task, { ...result, resultType: "uncertain", response: "Check whether it was sent." });
  assert.match(uncertain, /Outcome unconfirmed/);
  assert.doesNotMatch(uncertain, /18 deliveries|Completed/);
  const blocked = browserTaskNote(task, { ...result, resultType: "blocked", needsLogin: true, response: "private-login" });
  assert.match(blocked, /required sign-in/);
  assert.doesNotMatch(blocked, /private-login/);
});

test("session summaries preserve Markdown tables in verified browser reports", () => {
  const { browserTaskNote } = loadModule("lib/browser-session-journal.ts");
  const note = browserTaskNote("Read Immersion attendance", {
    actions: 0,
    resultType: "completed",
    response: "**Immersion attendance: 0%**\n\n| Subject | Attended | Held | Attendance |\n|---|---:|---:|---:|\n| Communication | 0 | 12 | 0% |\n| **Total** | **0** | **104** | **0%** |",
    evidence: [{ url: "https://student.glauniversity.in/Main/Index", detail: "Emersion Details - Current term - Total 0/104 (0%)." }],
  });
  assert.match(note, /### Browser task/);
  assert.match(note, /\| Subject \| Attended \| Held \| Attendance \|/);
  assert.match(note, /\n\| Communication \| 0 \| 12 \| 0% \|/);
  assert.match(note, /### Verified sources/);
});

test("legacy browser summaries regain collapsed table rows at display time", () => {
  const { restoreBrowserSummaryMarkdown } = loadModule("lib/browser-summary-format.ts");
  const legacy = "Immersion attendance: 0% | Subject | Attended | Held | Attendance | |---|---:|---:|---:| | Communication | 0 | 12 | 0% | | **Total** | **0** | **104** | **0%** |";
  const formatted = restoreBrowserSummaryMarkdown(legacy);
  assert.match(formatted, /Immersion attendance: 0%\n\n\| Subject \|/);
  assert.match(formatted, /\n\|---\|---:\|---:\|---:\|/);
  assert.match(formatted, /\n\| Communication \| 0 \| 12 \| 0% \|/);
  assert.equal(restoreBrowserSummaryMarkdown("No attendance table here"), "No attendance table here");
});

test("a busy interactive browser reports its observed page without starting another task", async () => {
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(); const observed = [];
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => { throw new Error("Do not close"); },
      observe: async (...args) => { observed.push(args); return { url: "https://student.example.test/Home/Index", title: "Student Corner", text: "Attendance dashboard is visible", observedAt: "2026-12-08T08:20:00.000Z" }; } },
      async () => { throw new BrowserRuntimeError("Another task is using this browser. Try again shortly.", 409, "BROWSER_BUSY"); });
    const result = await execute("Show what the browser is showing", context({ provider }));
    assert.equal(result.resultType, "blocked"); assert.equal(result.actions, 0);
    assert.match(result.response, /Student Corner/); assert.match(result.response, /Attendance dashboard is visible/);
    assert.match(result.response, /2026-12-08T08:20:00.000Z/);
    assert.equal(observed.length, 1); assert.deepEqual(observed[0].slice(0, 3), [email, agentId, provider]);
    assert.deepEqual(f.calls, []);
  }
});

test("busy page observations cannot bypass scheduled work, missing permission or cancellation", async () => {
  for (const input of [scheduledContext(), context({ authorizedScope: "" }), context({ signal: AbortSignal.abort() })]) {
    const f = fixture(); let observations = 0;
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => session,
      observe: async () => { observations++; throw new Error("Must not observe"); } },
      async () => { throw new BrowserRuntimeError("Another task is using this browser. Try again shortly.", 409, "BROWSER_BUSY"); });
    assert.equal((await execute("Show the page", input)).resultType, "blocked"); assert.equal(observations, 0); assert.deepEqual(f.calls, []);
  }
});

test("an unavailable or invalid busy observation preserves the original task-lock result", async () => {
  for (const observe of [async () => null, async () => { throw new Error("private provider detail"); }, async () => ({ url: "javascript:alert(1)", title: "Invalid", text: "private detail", observedAt: "invalid" })]) {
    const f = fixture(); const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => session, observe },
      async () => { throw new BrowserRuntimeError("Another task is using this browser. Try again shortly.", 409, "BROWSER_BUSY"); });
    const result = await execute("Show the page", context());
    assert.equal(result.response, "Another task is using this browser. Try again shortly."); assert.deepEqual(f.calls, []);
  }
});

const scheduledContext = (overrides = {}) => context({ scheduled: true, maxActions: 8, timeoutSeconds: 30,
  authorizedScope: createExecutionScope(["Submit the reviewed status Available on https://example.com/."]),
  beforeAction: async () => {}, ...overrides });

const boundContext = (overrides = {}) => scheduledContext({ binding: { websiteUrl: 'https://example.com/',
  allowedOrigins: ['https://example.com'], scope: 'Read availability', inputs: {}, confirmation: { text: 'Available' } }, ...overrides });
const { runWithBrowserTaskContext } = loadModule('lib/browser-task-context.ts');
const checkpointed = run => runWithBrowserTaskContext({ ownerEmail: email, agentId, provider: 'playwright',
  taskLeaseId: '33333333-3333-4333-8333-333333333333', signal: new AbortController().signal, assertLease() {} }, run);

test('checkpoint acknowledgment loss prevents browser dispatch and a new mutation', async () => {
  const calls = [];
  const f = fixture([complete()]);
  const result = await checkpointed(() => f.execute('Read availability', boundContext({ checkpoint: {
    beforeDispatch: async kind => { calls.push(kind); throw new Error('Checkpoint commit acknowledgment lost'); },
    afterDispatch: async () => assert.fail('No operation was dispatched'),
    saveReceipt: async () => {},
  } })));
  assert.notEqual(result.resultType, 'completed');
  assert.equal(f.calls.some(([name]) => name === 'start'), false);
  assert.equal(controls(f.calls).length, 0);
  assert.deepEqual(calls, ['start']);
});

test('provider acknowledgment must persist before another mutation or completion', async () => {
  let begins = 0; let acknowledgments = 0;
  const f = fixture([complete()]);
  const result = await checkpointed(() => f.execute('Read availability', boundContext({ checkpoint: {
    beforeDispatch: async () => { begins++; return 'action-id'; },
    afterDispatch: async () => { acknowledgments++; throw new Error('Operation acknowledgment write lost'); },
    saveReceipt: async () => {},
  } })));
  assert.equal(result.resultType, 'uncertain');
  assert.equal(begins, 1); assert.equal(acknowledgments, 1);
  assert.equal(f.calls.filter(([name]) => name === 'start').length, 1);
  assert.equal(controls(f.calls).length, 0);
});

test('the terminal receipt is durable before cleanup and cleanup confirmation follows close', async () => {
  const order = [];
  const f = fixture();
  const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => {
    order.push('close'); return { ...session, status: 'stopped', sessionId: null };
  } }, async (options, run) => {
    const signal = new AbortController().signal;
    await checkpointed(() => run(signal)); await checkpointed(() => options.cleanup(signal));
  });
  const result = await execute('Read availability', boundContext({ checkpoint: {
    beforeDispatch: async () => 'action-id', afterDispatch: async () => {},
    saveReceipt: async (receipt, state) => { assert.equal(receipt.resultType, 'completed'); order.push(state); },
  } }));
  assert.equal(result.resultType, 'completed');
  assert.deepEqual(order, ['pending', 'close', 'confirmed']);
});

test('a receipt persistence interruption preserves the session under the production cleanup runner', async () => {
  const f = fixture(); let saved = 0; let closed = 0; let released = 0;
  const { createBrowserTaskLeaseRunner } = loadModule('lib/browser-task-lease.ts');
  const runLease = createBrowserTaskLeaseRunner({ store: {
    acquire: async () => ({ taskLeaseId: '33333333-3333-4333-8333-333333333333' }), renew: async () => {}, release: async () => { released++; },
  } });
  const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => {
    closed++; return { ...session, status: 'stopped', sessionId: null };
  } }, runLease);
  const result = await execute('Read availability', boundContext({ checkpoint: {
    beforeDispatch: async () => 'action-id', afterDispatch: async () => {}, saveReceipt: async () => { saved++; throw new Error('Receipt write lost'); },
  } }));
  assert.equal(result.resultType, 'uncertain'); assert.equal(saved, 1);
  assert.ok(result.evidence.length > 0);
  assert.equal(closed, 0); assert.equal(released, 1); assert.equal(result.cleanupFailed, true);
});

test('bound routines open the saved target and verify completion with a fresh read', async () => {
  const f = fixture();
  const result = await f.execute('Read availability', boundContext());
  assert.equal(result.resultType, 'completed');
  assert.deepEqual(controls(f.calls).map(([, action]) => action), [{ type: 'open_url', url: 'https://example.com/' }]);
  assert.equal(f.calls.filter(([name, action]) => name === 'act' && action.type === 'read_page').length, 2);
  assert.ok(result.evidence.some(item => /required confirmation/i.test(item.detail)));
});

test('bound routines reject a model completion when the latest page lacks confirmation', async () => {
  let reads = 0;
  const f = fixture([complete()], { act: async (_owner, _id, _provider, action) => ({ type: action.type,
    url: 'https://example.com/', title: 'Example', text: action.type === 'read_page' && ++reads === 2 ? 'Not submitted' : 'Available' }) });
  const result = await f.execute('Read availability', boundContext());
  assert.equal(result.resultType, 'blocked');
  assert.match(result.response, /confirmation/i);
  assert.equal(result.evidence, undefined);
});

test('bound routines fence navigation outside saved origins before dispatch', async () => {
  const f = fixture([{ type: 'open_url', url: 'https://another.example/' }]);
  const result = await f.execute('Read availability', boundContext());
  assert.equal(result.resultType, 'blocked');
  assert.equal(controls(f.calls).length, 1);
  assert.match(result.response, /authorized website/i);
});

test('a redirected bound page cannot authorize another action or model call', async () => {
  const f = fixture([], { act: async (_owner, _id, _provider, action) => ({ type: action.type,
    url: 'https://another.example/', title: 'Other website', text: 'Available' }) });
  const result = await f.execute('Read availability', boundContext());
  assert.equal(result.resultType, 'blocked');
  assert.equal(f.calls.filter(([name]) => name === 'model').length, 0);
});

test('a missing confirmation after a possible submission stays uncertain and is never replayed', async () => {
  let reads = 0, submissions = 0;
  const f = fixture([{ type: 'press_key', key: 'Return' }, complete()], { act: async (_owner, _id, _provider, action) => {
    if (action.type === 'press_key') submissions++;
    return { type: action.type, url: 'https://example.com/', title: 'Example', text: action.type === 'read_page' && ++reads === 4 ? 'Unknown result' : 'Available' };
  } });
  const result = await f.execute('Submit the reviewed status', boundContext());
  assert.equal(result.resultType, 'uncertain');
  assert.equal(submissions, 1);
});

test('bound login, verification and website choices after submission retain uncertainty without handoffs', async (t) => {
  const choices = { type: 'choose_website', response: 'Choose a destination.', options: [
    { url: 'https://example.com/one', label: 'One', description: 'First destination' },
    { url: 'https://example.com/two', label: 'Two', description: 'Second destination' },
  ] };
  for (const plan of [{ type: 'needs_login', response: 'Sign in again.' },
    { type: 'needs_verification', response: 'Complete verification.' }, choices]) await t.test(plan.type, async () => {
    const f = fixture([{ type: 'press_key', key: 'Return' }, plan]);
    const result = await f.execute('Submit once', boundContext());
    assert.equal(result.resultType, 'uncertain');
    assert.match(result.response, /review.*website.*do not repeat/i);
    for (const field of ['needsLogin', 'needsVerification', 'browserLogin', 'websiteChoices', 'canContinue']) assert.equal(result[field], undefined);
    assert.deepEqual(controls(f.calls).map(([, action]) => action.type), ['open_url', 'press_key']);
    assert.equal(f.calls.filter(([name]) => name === 'model').length, 2);
  });
});

test('a newly recognized bound login after submission does not prepare a credential card or recovery action', async () => {
  let submitted = false, preparationsAfterSubmission = 0, revealsAfterSubmission = 0;
  const challenge = { id: '12345678-1234-4234-8234-123456789abc', provider: 'playwright', origin: 'https://example.com', siteLabel: 'example.com' };
  const f = fixture([{ type: 'press_key', key: 'Return' }, { type: 'needs_login', response: 'Sign in again.' }], {
    prepareLogin: async () => {
      if (submitted) { preparationsAfterSubmission++; return challenge; }
      throw new BrowserRuntimeError('No form', 409, 'BROWSER_LOGIN_FORM_REQUIRED');
    },
    revealLogin: async () => { if (submitted) revealsAfterSubmission++; return false; },
  });
  const act = f.dependencies.act;
  f.dependencies.act = async (...args) => {
    const result = await act(...args);
    if (args[3].type === 'press_key') submitted = true;
    return { ...result, url: submitted ? 'https://example.com/login' : result.url };
  };
  const result = await f.execute('Submit once', boundContext());
  assert.equal(result.resultType, 'uncertain');
  assert.equal(preparationsAfterSubmission, 0); assert.equal(revealsAfterSubmission, 0);
  assert.equal(result.needsLogin, undefined); assert.equal(result.browserLogin, undefined);
  assert.deepEqual(controls(f.calls).map(([, action]) => action.type), ['open_url', 'press_key']);
});

test('bound confirmation still completes after submission without new login probing', async () => {
  let submitted = false, preparationsAfterSubmission = 0, revealsAfterSubmission = 0;
  const f = fixture([{ type: 'press_key', key: 'Return' }, complete()], {
    prepareLogin: async () => {
      if (submitted) preparationsAfterSubmission++;
      throw new BrowserRuntimeError('No form', 409, 'BROWSER_LOGIN_FORM_REQUIRED');
    },
    revealLogin: async () => { if (submitted) revealsAfterSubmission++; return false; },
  });
  const act = f.dependencies.act;
  f.dependencies.act = async (...args) => {
    const result = await act(...args);
    if (args[3].type === 'press_key') submitted = true;
    return { ...result, url: submitted ? 'https://example.com/done' : result.url };
  };
  const result = await f.execute('Submit once', boundContext());
  assert.equal(result.resultType, 'completed');
  assert.equal(preparationsAfterSubmission, 0); assert.equal(revealsAfterSubmission, 0);
  assert.ok(result.evidence.some(item => /required confirmation/i.test(item.detail)));
});

test('bound login before submission and legacy login after submission preserve their handoffs', async () => {
  const challenge = { id: '12345678-1234-4234-8234-123456789abc', provider: 'playwright', origin: 'https://example.com', siteLabel: 'example.com' };
  const bound = fixture([], { prepareLogin: async () => challenge });
  const before = await bound.execute('Submit once', boundContext());
  assert.equal(before.resultType, 'blocked'); assert.equal(before.needsLogin, true); assert.deepEqual(before.browserLogin, challenge);
  assert.deepEqual(controls(bound.calls).map(([, action]) => action.type), ['open_url']);
  for (const type of ['needs_login', 'needs_verification']) {
    const legacy = fixture([{ type: 'press_key', key: 'Return' }, { type, response: 'Your input is needed.' }]);
    const after = await legacy.execute('Submit once', scheduledContext());
    assert.equal(after.resultType, 'blocked'); assert.equal(after[type === 'needs_login' ? 'needsLogin' : 'needsVerification'], true);
    assert.deepEqual(controls(legacy.calls).map(([, action]) => action.type), ['press_key']);
  }
});

test('invalid bound targets stop before session inspection or startup', async () => {
  const f = fixture();
  const input = boundContext(); input.binding.websiteUrl = 'https://outside.example.com/';
  assert.equal((await f.execute('Read availability', input)).resultType, 'blocked');
  assert.deepEqual(f.calls, []);
});

test('bound login discovery cannot exceed the saved action cap', async () => {
  let reveals = 0;
  const f = fixture([complete()], {
    prepareLogin: async () => { throw new BrowserRuntimeError('No form', 409, 'BROWSER_LOGIN_FORM_REQUIRED'); },
    revealLogin: async () => { reveals++; return true; },
  });
  const result = await f.execute('Read availability', boundContext({ maxActions: 1 }));
  assert.equal(result.actions, 1); assert.equal(reveals, 0);
  assert.equal(result.resultType, 'completed');
});

test('cancellation during bound confirmation preserves uncertainty after one submission', async () => {
  const stop = new AbortController(); let reads = 0, submissions = 0;
  const f = fixture([{ type: 'press_key', key: 'Return' }, complete()], {
    act: async (_owner, _id, _provider, action) => {
      if (action.type === 'press_key') submissions++;
      if (action.type === 'read_page' && ++reads === 4) stop.abort();
      return { type: action.type, url: 'https://example.com/', title: 'Example', text: 'Available' };
    },
  });
  const result = await f.execute('Submit once', boundContext({ signal: stop.signal }));
  assert.equal(result.resultType, 'uncertain'); assert.equal(submissions, 1);
});

test('an outside destination after submission remains uncertain without dispatching it', async () => {
  const f = fixture([{ type: 'press_key', key: 'Return' }, { type: 'open_url', url: 'https://outside.example.com/' }]);
  const result = await f.execute('Submit once', boundContext());
  assert.equal(result.resultType, 'uncertain');
  assert.deepEqual(controls(f.calls).map(([, action]) => action.type), ['open_url', 'press_key']);
});

test('an outside screenshot stops bound planning before any click', async () => {
  const f = fixture([{ type: 'click', x: 10, y: 10 }], { act: async (_owner, _id, _provider, action) => ({ type: action.type,
    url: action.type === 'screenshot' ? 'https://outside.example.com/' : 'https://example.com/', title: 'Example', text: '', image }) });
  const result = await f.execute('Read availability', boundContext());
  assert.equal(result.resultType, 'blocked'); assert.equal(f.calls.filter(([name]) => name === 'model').length, 0);
});

test('a redirect during planning stops a bound action before dispatch', async () => {
  let url = 'https://example.com/', submissions = 0;
  const f = fixture([], {
    next: async () => { url = 'https://outside.example.com/'; return { type: 'press_key', key: 'Return' }; },
    act: async (_owner, _id, _provider, action) => {
      if (action.type === 'press_key') submissions++;
      return { type: action.type, url, title: 'Example', text: 'Available' };
    },
  });
  const result = await f.execute('Submit once', boundContext());
  assert.equal(result.resultType, 'blocked'); assert.equal(submissions, 0);
});

test('bound completion uses the server adapter confirmation verdict and sanitized evidence', async () => {
  for (const verified of [true, false]) {
    let checks = 0;
    const f = fixture([complete()], { verifyConfirmation: async (_owner, _id, _provider, binding, signal) => {
      checks++; assert.equal(binding.confirmation.url, 'https://example.com/?date=2026-12-11');
      assert.equal(signal.aborted, false); return { verified, url: 'https://example.com/' };
    } });
    const input = boundContext(); input.binding.confirmation.url = 'https://example.com/?date=2026-12-11';
    const result = await f.execute('Read availability', input);
    assert.equal(checks, 1); assert.equal(result.resultType, verified ? 'completed' : 'blocked');
    assert.doesNotMatch(JSON.stringify(result.evidence ?? []), /date=/);
  }
});

test("reviewed scheduled browser tasks allow interactive actions using saved limits and full authorization", async () => {
  let authorized = 0;
  const f = fixture([{ type: "inspect_page" }, { type: "click", x: 20, y: 30 }, complete()]);
  const result = await f.execute("Submit the reviewed status", scheduledContext({ beforeAction: async () => { authorized++; } }));
  assert.equal(result.resultType, "completed");
  assert.equal(result.actions, 1);
  assert.equal(controls(f.calls).length, 1);
  assert.ok(authorized >= 3);
  assert.ok(f.calls.filter(([name]) => name === "model").every(([, input]) => input.authorizedScope.includes("Submit the reviewed status Available")));
});

test("background login and verification without a recognizable form remain ordinary blockers", async () => {
  for (const type of ["needs_login", "needs_verification"]) {
    const f = fixture(Array.from({ length: type === "needs_login" ? 2 : 1 }, () => ({ type, response: "Access expired" })), {
      prepareLogin: async () => { throw new BrowserRuntimeError("No form", 409, "BROWSER_LOGIN_FORM_REQUIRED"); },
      revealLogin: async () => false,
    });
    const result = await f.execute("Read the saved portal", scheduledContext());
    assert.equal(result.resultType, "blocked");
    assert.equal(type === "needs_login" ? result.needsLogin : result.needsVerification, true);
    assert.equal(result.browserLogin, undefined);
    assert.equal(result.canContinue, undefined);
    assert.match(result.response, /next run/i);
  }
});

test("scheduled login hands off the same CAPTCHA card and retains only its bounded live browser", async () => {
  for (const provider of ["playwright", "steel"]) {
    const challenge = { id: "12345678-1234-4234-8234-123456789abc", provider, origin: "https://example.com", siteLabel: "example.com", captcha: { kind: "image" } };
    let held = false, closed = 0, opened = false;
    const f = fixture([], {
      prepareLogin: async () => { if (!opened) throw new BrowserRuntimeError("No form", 409, "BROWSER_LOGIN_FORM_REQUIRED"); return challenge; },
      revealLogin: async () => { opened = true; return true; },
      next: () => assert.fail("A recognized login must not require model planning"),
    });
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => { closed++; return { ...session, provider, status: "stopped", sessionId: null }; } },
      async (options, run) => { held = true; try { const outcome = await run(options.signal); await options.cleanup(new AbortController().signal); return outcome; } finally { held = false; } });
    const result = await execute("Open the saved portal login", scheduledContext({ provider }));
    assert.equal(result.resultType, "blocked"); assert.equal(result.needsLogin, true);
    assert.deepEqual(result.browserLogin, challenge); assert.equal(result.canContinue, undefined);
    assert.equal(closed, 0); assert.equal(held, false); assert.equal(controls(f.calls).length, 0);
    assert.match(result.response, /five minutes/i);
  }
});

function privateSignInFixture({ captcha = false, staysOnLogin = false, savedOrigin = "https://example.com" } = {}) {
  const { createBrowserLoginManager } = loadModule("lib/browser-login.ts");
  const form = { origin: "https://example.com", url: "https://example.com/sign-in?private-form",
    documentId: "private-document", fingerprint: "private-form", verificationRequired: captcha,
    ...(captcha ? { captcha: { digest: "private-digest", imageIndex: 0, inputIndex: 2 } } : {}) };
  const lookups = [], submissions = [], dispatches = [], receipts = [];
  let visible = true, forgotten = false;
  const manager = createBrowserLoginManager(async (_email, _agent, provider, _signal, run) => run({
    session: { ...session, provider },
    readForm: async () => visible ? form : null,
    submit: async (current, values) => {
      assert.equal(current, form);
      submissions.push(values);
      visible = staysOnLogin;
      return { submitted: true, verificationRequired: false };
    },
    readPage: async () => ({ url: "https://example.com/", title: "private-student", text: "private-password",
      observedAt: "2026-12-02T10:00:00.000Z" }),
  }));
  const f = fixture([complete()], {
    prepareLogin: manager.prepare,
    submitLogin: manager.submit,
    readLogin: async (owner, origin) => {
      lookups.push(clone({ ...owner, origin }));
      return forgotten ? null : { origin: savedOrigin, username: "private-student", password: "private-password" };
    },
  });
  const act = f.dependencies.act;
  f.dependencies.act = async (...args) => {
    const result = await act(...args);
    return visible ? { ...result, title: "Sign in", text: "private-login-page" } : result;
  };
  const checkpoint = {
    beforeDispatch: async kind => { dispatches.push(kind); return kind; },
    afterDispatch: async id => { dispatches.push(`ack:${id}`); },
    saveReceipt: async (receipt, state) => { receipts.push([state, clone(receipt)]); },
  };
  function checkPrivacy(result, expectedModelCalls) {
    const modelCalls = f.calls.filter(([name]) => name === "model");
    assert.equal(modelCalls.length, expectedModelCalls);
    assert.doesNotMatch(JSON.stringify([result, f.calls, receipts, dispatches]), /private-|username|password/i);
    for (const [, input] of modelCalls) {
      assert.equal(input.page.text, "Available", "The planner must get a new observation after sign-in.");
      assert.match(input.previousActions.at(-1), /Submitted sign-in/);
    }
  }
  return { ...f, manager, lookups, submissions, dispatches, receipts, checkpoint, checkPrivacy, forget: () => { forgotten = true; } };
}

test("a remembered Steel login is used once and the planner sees only the refreshed page", async () => {
  for (const staysOnLogin of [false, true]) {
    const f = privateSignInFixture({ staysOnLogin });
    const result = await f.execute("Read availability", context({ provider: "steel" }));
    assert.equal(result.resultType, staysOnLogin ? "blocked" : "completed");
    assert.equal(result.actions, 1);
    assert.equal(f.submissions.length, 1);
    assert.equal(f.submissions[0].username, "private-student");
    assert.equal(f.submissions[0].password, "private-password");
    assert.deepEqual(f.lookups, Array(2).fill({ email, agentId, provider: "steel", origin: "https://example.com" }));
    if (staysOnLogin) {
      assert.ok(result.browserLogin?.id);
      assert.equal(result.browserLogin.savedLogin, undefined, "A rejected login must not trigger a second attempt.");
    }
    f.checkPrivacy(result, staysOnLogin ? 0 : 1);
  }
});

test("a saved Steel login needs manual image verification and cannot be used after being forgotten", async () => {
  const f = privateSignInFixture({ captcha: true });
  const result = await f.execute("Read availability", context({ provider: "steel" }));
  assert.equal(result.needsLogin, true);
  assert.equal(result.browserLogin.savedLogin, true);
  assert.equal(result.browserLogin.captcha.kind, "image");
  const input = { id: result.browserLogin.id, username: "", password: "", useSavedLogin: true };
  await assert.rejects(f.manager.submit(email, agentId, "steel", input), { code: "BROWSER_LOGIN_INPUT" });
  f.forget();
  await assert.rejects(f.manager.submit(email, agentId, "steel", { ...input, captcha: "manual-fixture" }), { code: "BROWSER_LOGIN_STALE" });
  assert.equal(f.submissions.length, 0);
  f.checkPrivacy(result, 0);
});

test("a different requested site or fresh chat credentials prevent using a remembered account", async () => {
  for (const instruction of ["Read https://other.example.com/", "Read availability. [Sign-in details removed. Use the secure browser sign-in card.]"]) {
    const f = privateSignInFixture();
    const result = await f.execute("Read availability", context({ provider: "steel", authorizedScope: createExecutionScope([instruction]) }));
    assert.ok(result.browserLogin?.id);
    assert.equal(result.browserLogin.savedLogin, undefined);
    assert.equal(f.lookups.length, 0);
    assert.equal(f.submissions.length, 0);
    f.checkPrivacy(result, 0);
  }
});

test("a worker checkpoints routine sign-in once and stops for a challenge or a different saved origin", async t => {
  browserEnv.AEVLO_INNGEST_OWNER = "worker";
  t.after(() => { delete browserEnv.AEVLO_INNGEST_OWNER; });
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  const routineId = "44444444-4444-4444-8444-444444444444";
  for (const provider of ["steel", "playwright"]) for (const settings of [{}, { captcha: true }, { savedOrigin: "https://other.example.com" }]) {
    const f = privateSignInFixture(settings);
    const allowed = !settings.captcha && !settings.savedOrigin;
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies,
      close: async () => ({ ...session, provider, status: "stopped", sessionId: null }),
    }, createBrowserTaskLeaseRunner({ store: {
      acquire: async () => ({ taskLeaseId: "33333333-3333-4333-8333-333333333333" }),
      renew: async () => {}, release: async () => {},
    } }));
    const result = await execute("Read availability", boundContext({ provider, routineId, checkpoint: f.checkpoint }));
    assert.equal(result.resultType, allowed ? "completed" : "blocked");
    assert.equal(result.browserLogin, undefined);
    if (!allowed) assert.equal(result.needsLogin, true);
    assert.equal(f.submissions.length, allowed ? 1 : 0);
    assert.deepEqual(f.lookups, Array(allowed ? 2 : 1).fill({ email, agentId, provider, routineId, origin: "https://example.com" }));
    assert.deepEqual(f.dispatches, ["start", "ack:start", "open_url", "ack:open_url", ...(allowed ? ["sign_in", "ack:sign_in"] : [])]);
    assert.deepEqual(f.receipts.map(([state]) => state), ["pending", "confirmed"]);
    assert.doesNotMatch(JSON.stringify(f.receipts), /owned-browser|browserLogin|savedLogin|captcha/i);
    f.checkPrivacy(result, allowed ? 1 : 0);
  }
});

test("a separate worker detects login without issuing a card, closes once and leaves the owner a recovery path", async (t) => {
  browserEnv.AEVLO_INNGEST_OWNER = "worker";
  t.after(() => { delete browserEnv.AEVLO_INNGEST_OWNER; });
  const { createBrowserLoginManager } = loadModule("lib/browser-login.ts");
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  for (const provider of ["steel", "playwright"]) {
    const states = [];
    const manager = createBrowserLoginManager(async (_email, _agent, _provider, _signal, run) => run({
      session: { ...session, provider },
      readForm: async () => ({ origin: "https://example.com", url: "https://example.com/sign-in?private-form",
        documentId: "private-document", fingerprint: "private-form", captcha: { digest: "private-digest" } }),
      submit: () => assert.fail("A worker must never submit credentials"),
    }));
    const f = fixture([], { prepareLogin: async (...args) => {
      const metadata = await manager.prepare(...args);
      if (args[4] === "inspect") assert.deepEqual(clone(metadata), { siteLabel: "example.com" });
      return metadata;
    } });
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => {
      states.push("closed");
      return { ...session, provider, status: "stopped", sessionId: null };
    } }, createBrowserTaskLeaseRunner({ store: {
      acquire: async () => ({ taskLeaseId: "33333333-3333-4333-8333-333333333333" }),
      renew: async () => {}, release: async () => { states.push("released"); },
    } }));
    const result = await execute("Read availability", boundContext({ provider, checkpoint: {
      beforeDispatch: async kind => kind, afterDispatch: async () => {},
      saveReceipt: async (receipt, state) => {
        states.push(state);
        assert.equal(receipt.browserLogin, undefined);
        assert.doesNotMatch(JSON.stringify(receipt), /private-|owned-browser|captcha/i);
      },
    } }));
    assert.deepEqual(states, ["pending", "closed", "confirmed", "released"]);
    assert.equal(result.resultType, "blocked");
    assert.equal(result.needsLogin, true);
    assert.equal(result.browserLogin, undefined);
    assert.equal(result.canContinue, undefined);
    assert.match(result.response, /example\.com/);
    assert.match(result.response, provider === "steel" ? /Cloud Steel.*Stop browser/i : /Local Playwright.*worker/i);
    assert.match(result.response, /review.*Run now/i);
    assert.doesNotMatch(result.response, /form below|five minutes|private-/i);
    assert.deepEqual(controls(f.calls).map(([, action]) => action.type), ["open_url"]);

    const interactive = await f.execute("Open the sign-in page", context({ provider }));
    assert.ok(interactive.browserLogin?.id);
    assert.equal(interactive.browserLogin.sessionId, session.sessionId);
  }
});

test("a worker login reported without a visible form still requires a fresh owner-initiated run", async (t) => {
  browserEnv.AEVLO_INNGEST_OWNER = "worker";
  t.after(() => { delete browserEnv.AEVLO_INNGEST_OWNER; });
  const f = fixture([{ type: "needs_login", response: "Use the form below." }]);
  const result = await f.execute("Read the saved website", scheduledContext({ provider: "steel" }));
  assert.equal(result.resultType, "blocked");
  assert.equal(result.needsLogin, true);
  assert.equal(result.browserLogin, undefined);
  assert.match(result.response, /Cloud Steel.*Stop browser.*Run now/i);
  assert.doesNotMatch(result.response, /form below/i);
});

test("cancellation after preparing a scheduled credential card closes the browser and removes the handoff", async () => {
  const stop = new AbortController(); let closed = 0;
  const challenge = { id: "12345678-1234-4234-8234-123456789abc", provider: "steel", origin: "https://example.com", siteLabel: "example.com", captcha: { kind: "image" } };
  const f = fixture([], { prepareLogin: async () => challenge });
  const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => { closed++; return { ...session, provider: "steel", status: "stopped", sessionId: null }; } },
    async (options, run) => { const result = await run(options.signal); stop.abort(); await options.cleanup(new AbortController().signal); return result; });
  const result = await execute("Open portal login", scheduledContext({ provider: "steel", signal: stop.signal }));
  assert.equal(closed, 1); assert.equal(result.browserLogin, undefined); assert.notEqual(result.resultType, "completed");
});

test("scheduled limits are enforced and invalid limits never start a browser", async () => {
  const f = fixture(Array.from({ length: 3 }, () => ({ type: "scroll", direction: "down", amount: 1 })));
  const result = await f.execute("Read the portal", scheduledContext({ maxActions: 2 }));
  assert.equal(result.resultType, "blocked"); assert.equal(result.actions, 2);
  assert.equal(controls(f.calls).length, 2);
  assert.match(result.response, /saved action limit.*new run/i);
  assert.doesNotMatch(result.response, /current page|preserved|resume|continue/i);
  for (const config of [{ maxActions: 0 }, { maxActions: 61 }, { timeoutSeconds: 29 }, { timeoutSeconds: 901 }, { beforeAction: undefined }]) {
    const invalid = fixture();
    assert.equal((await invalid.execute("Read", scheduledContext(config))).resultType, "blocked");
    assert.equal(invalid.calls.length, 0);
  }
});

test("scheduled planning failures describe a new reviewed run instead of continuing a preserved page", async (t) => {
  t.mock.method(console, "error", () => {});
  const failures = [
    { body: { ...responseEnvelope(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } },
    { body: { ...responseEnvelope(), output: [] } },
    { body: responseEnvelope("fixture-private-invalid-json") },
    { body: { error: { message: "fixture-private-key" } }, status: 401 },
    { body: { error: { message: "fixture-private-request" } }, status: 413 },
    { timeout: true },
  ];
  for (const provider of ["steel", "playwright"]) for (const failure of failures) {
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      if (failure.timeout) throw new OpenAI.APIConnectionTimeoutError();
      return Response.json(failure.body, { status: failure.status ?? 200, ...(failure.status ? { headers: { "x-should-retry": "false" } } : {}) });
    } });
    let closed = 0;
    const f = fixture([], { next: planner });
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async () => {
      closed++; return { ...session, provider, status: "stopped", sessionId: null };
    } }, async (options, callback) => {
      const result = await callback(options.signal); await options.cleanup(new AbortController().signal); return result;
    });
    const result = await execute("Read the website", scheduledContext({ provider }));
    assert.equal(result.resultType, "failed");
    assert.equal(result.canContinue, undefined);
    assert.match(result.response, /model/i);
    assert.match(result.response, /review.*completed.*new run/i);
    assert.doesNotMatch(result.response, /browser is open|page is preserved|current page|continue|resume|fixture-private/i);
    assert.equal(closed, 1);
    assert.equal(controls(f.calls).length, 0);
  }
});

test("scheduled deadlines require reviewing the time limit and completed actions before a new run", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(AbortSignal, "timeout", () => {
    const stop = new AbortController();
    queueMicrotask(() => stop.abort(new DOMException("Deadline exceeded", "TimeoutError")));
    return stop.signal;
  });
  const f = fixture();
  const result = await f.execute("Read website", scheduledContext());
  assert.equal(result.resultType, "blocked");
  assert.match(result.response, /time limit.*review.*completed.*new run/i);
  assert.doesNotMatch(result.response, /current page|preserved|resume|continue/i);
  assert.equal(result.canContinue, undefined);
});

test("scheduled read aborts distinguish saved deadlines from user cancellation", async (t) => {
  for (const mode of ["deadline", "cancellation"]) await t.test(mode, async (t) => {
    t.mock.method(console, "error", () => {});
    const deadline = new AbortController(), stop = new AbortController();
    t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const f = fixture([{ type: "open_url", url: "https://example.com/details" }]);
    const act = f.dependencies.act; let reads = 0;
    f.dependencies.act = async (...args) => {
      if (args[3].type === "read_page" && ++reads === 2) {
        (mode === "deadline" ? deadline : stop).abort();
        throw new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
      }
      return act(...args);
    };
    const result = await f.execute("Read website", scheduledContext({ provider: "steel", signal: stop.signal }));
    assert.equal(result.resultType, "blocked");
    assert.match(result.response, mode === "deadline" ? /saved time limit.*review.*completed.*new run/i : /task was cancelled.*review.*completed.*new run/i);
    assert.doesNotMatch(result.response, /Browser work was stopped|current page|preserved|resume|continue/i);
    assert.equal(result.canContinue, undefined);
    assert.equal(result.actions, 1, "Completed actions remain counted when the next read is interrupted");
    assert.equal(reads, 2);
    assert.equal(controls(f.calls).length, 1, "An interrupted read must not replay the completed navigation");
    assert.equal(f.calls.filter(([name]) => name === "model").length, 1);
  });
});

test("scheduled aborts preserve uncertain in-flight actions and unrelated provider 499 messages", async (t) => {
  t.mock.method(console, "error", () => {});
  const deadline = new AbortController();
  let taskTimeout = deadline.signal;
  t.mock.method(AbortSignal, "timeout", () => taskTimeout);
  const f = fixture([{ type: "open_url", url: "https://example.com/details" }]);
  const act = f.dependencies.act;
  f.dependencies.act = async (...args) => {
    if (args[3].type === "open_url") {
      deadline.abort();
      throw new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
    }
    return act(...args);
  };
  const uncertain = await f.execute("Read website", scheduledContext());
  assert.equal(uncertain.resultType, "uncertain");
  assert.match(uncertain.response, /action may have completed.*reconcile.*new run/i);
  assert.doesNotMatch(uncertain.response, /saved time limit|task was cancelled/i);

  taskTimeout = new AbortController().signal;
  const providerMessage = "The provider stopped this browser operation.";
  const other = fixture([], { act: async () => { throw new BrowserRuntimeError(providerMessage, 499, "BROWSER_CANCELLED"); } });
  const result = await other.execute("Read website", scheduledContext());
  assert.equal(result.resultType, "blocked");
  assert.equal(result.response, providerMessage, "A provider 499 without task cancellation retains its own diagnosis");
});

test("scheduled browser failures require status and website review before a new run", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const stage of ["start", "read_page"]) {
    const f = fixture([], { [stage === "start" ? "start" : "act"]: async () => { throw new Error("fixture-private-error"); } });
    const result = await f.execute("Read website", scheduledContext());
    assert.equal(result.resultType, stage === "start" ? "uncertain" : "failed");
    assert.doesNotMatch(result.response, /current browser|preserved|resume|continue|fixture-private/i);
    assert.match(result.response, /review.*website.*new run/i);
  }
});

test("a definitive Steel create rejection reports its cause without implying a browser action may have completed", async (t) => {
  t.mock.method(console, "error", () => {});
  const message = "Steel rejected this browser request. Check its API key and server configuration before retrying.";
  let rejectedStarts = 0;
  const rejected = fixture([], { start: async () => { rejectedStarts++; throw new BrowserRuntimeError(message, 503, "BROWSER_CREATE_REJECTED"); } });
  const result = await rejected.execute("Go to GLA 8085 portal and fetch the emmersion attendance", context({ provider: "steel" }));
  assert.equal(result.resultType, "failed");
  assert.equal(result.response, message);
  assert.equal(result.actions, 0);
  assert.equal(rejectedStarts, 1);
  assert.equal(rejected.calls.some(([name]) => name === "act"), false);

  const uncertain = fixture([], { start: async () => { throw new BrowserRuntimeError("Recover this creation before starting another session.", 503, "BROWSER_CREATE_UNCERTAIN"); } });
  const unknown = await uncertain.execute("Go to GLA 8085 portal and fetch the emmersion attendance", context({ provider: "steel" }));
  assert.equal(unknown.resultType, "uncertain", "A lost create acknowledgment remains uncertain and must not be replayed");
  assert.match(unknown.response, /could not be confirmed/i);
});

test("scheduled sessions close inside the task fence and cleanup failures preserve evidence as uncertainty", async () => {
  const { createBrowserTaskLeaseRunner } = loadModule("lib/browser-task-lease.ts");
  for (const mode of ["scheduled", "chat", "close-failed", "cancelled"]) {
    let held = false, closed = 0;
    const stop = new AbortController();
    const f = fixture(mode === "cancelled" ? [] : [complete()], mode === "cancelled" ? { next: async () => { stop.abort(); return complete(); } } : {});
    const withLease = createBrowserTaskLeaseRunner({ store: {
      acquire: async () => { assert.equal(held, false); held = true; return { taskLeaseId: "fixture-task" }; },
      renew: async () => {}, release: async () => { held = false; },
    } });
    const execute = createManagedBrowserTaskExecutor({ ...f.dependencies, close: async (_owner, _id, provider, signal) => {
      assert.equal(held, true, "No other task can acquire the profile before close");
      assert.equal(signal.aborted, false, "Cleanup uses a separate deadline after cancellation");
      closed++;
      if (mode === "close-failed") throw new Error("private close body");
      return { ...session, provider, status: "stopped", sessionId: null };
    } }, withLease);
    const result = await execute("Read website", mode === "chat" ? context() : scheduledContext({ signal: stop.signal }));
    assert.equal(held, false);
    assert.equal(closed, mode === "chat" ? 0 : 1);
    assert.equal(result.resultType, mode === "close-failed" ? "uncertain" : mode === "cancelled" ? "blocked" : "completed");
    if (mode === "close-failed") { assert.equal(result.cleanupFailed, true); assert.ok(result.evidence.length); }
    assert.doesNotMatch(JSON.stringify(result), /private close/);
  }
});

const plannerInput = (overrides = {}) => ({ task: "Read the page", authorizedScope: "Read only", provider: "playwright", screenshot: image.data,
  screenshotWidth: image.width, screenshotHeight: image.height, page: { url: "https://example.com/", title: "Example", text: "Available", links: [{ url: "https://example.com/details", label: "Details" }] },
  previousActions: [], signal: new AbortController().signal, ...overrides });
const responseEnvelope = (content = JSON.stringify(complete())) => ({ id: "resp-browser-fixture", object: "response", status: "completed", error: null, incomplete_details: null,
  output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "fixture-private-reasoning" }] },
    { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content, annotations: [] }] }] });

test("interactive browser tools carry the request timezone and answer guidance without changing authorized scope", async () => {
  const requests = [];
  const next = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
    requests.push(JSON.parse(await new Request(input, init).text()));
    return Response.json(responseEnvelope());
  } });
  const f = fixture([], { next });
  const [browser] = await loadBrowserTools(email, agentId, context({ timezone: "Asia/Kolkata" }), { getSession: f.dependencies.getSession, execute: f.execute });
  browser.setAuthorizedScope("Read only.");
  await invoke(browser, "Read the page.");
  const prompt = requests[0].input[0].content[0].text;
  assert.match(prompt, /current local clock \(Asia\/Kolkata\)/);
  assert.match(prompt, /small Markdown table/);
  assert.match(requests[0].input[1].content[0].text, /authorizedScope\): "Read only\."/);
  await next(plannerInput({ scheduled: true, timezone: "Asia/Kolkata" }));
  await next(plannerInput({ timezone: "Invalid/Zone" }));
  for (const request of requests.slice(1)) assert.doesNotMatch(request.input[0].content[0].text, /current local clock|Invalid\/Zone/);
});

test("scheduled browser planning receives occurrence authorization without removing task approval gates", async () => {
  const requests = [];
  const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
    requests.push(JSON.parse(await new Request(input, init).text()));
    return Response.json(responseEnvelope());
  } });
  const scope = "Read attendance. Ask for approval before changing records. This draft does not authorize immediate execution.";
  for (const scheduled of [true, false]) await planner(plannerInput({ scheduled, authorizedScope: createExecutionScope([scope]), task: scope, visual: false }));
  const scheduledPrompt = requests[0].input[0].content[0].text;
  assert.match(scheduledPrompt, /activation or explicit Run now.*authorized this occurrence/i);
  assert.match(scheduledPrompt, /draft.*authoring phase.*do not undo/i);
  assert.match(scheduledPrompt, /task-specific approval.*scope.*required inputs/i);
  assert.doesNotMatch(requests[1].input[0].content[0].text, /authorized this occurrence/i);
  assert.ok(requests.every(request => request.input[1].content[0].text.includes(scope)), "Preserve substantive saved task constraints for both execution modes");
});

test("HTTP retry recovers scheduled browser planning without repeating its completed click", async t => {
  t.mock.method(console, "warn", () => {});
  for (const status of [401, 429, 523, 524]) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      requests++;
      if (requests === 3) return Response.json({ error: "temporary rejection" }, { status });
      return Response.json(responseEnvelope(JSON.stringify(requests === 1 ? { type: "inspect_page" } : requests === 2 ? { type: "click", x: 20, y: 30 } : complete())));
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read the reviewed page", scheduledContext());
    assert.equal(result.resultType, "completed"); assert.equal(requests, 4);
    assert.equal(controls(f.calls).length, 1); assert.equal(result.actions, 1);
  }
});

test("one incomplete planning retry refreshes evidence without replaying a prior browser action", async (t) => {
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(args));
  for (const scheduled of [false, true]) {
    const bodies = [responseEnvelope(JSON.stringify({ type: "inspect_page" })), responseEnvelope(JSON.stringify({ type: "click", x: 20, y: 30 })),
      { ...responseEnvelope(JSON.stringify({ type: "click", x: 40, y: 50 })), status: "incomplete" }, responseEnvelope()];
    const prompts = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
      const request = new Request(input, init); const body = JSON.parse(await request.text()); prompts.push(body.input[1].content[0].text);
      assert.ok(bodies.length); return Response.json(bodies.shift());
    } });
    const f = fixture([], { next: planner }); let reads = 0;
    const act = f.dependencies.act;
    f.dependencies.act = async (...args) => { const result = await act(...args); if (args[3].type === "read_page") result.text = `Available, fresh observation ${++reads}`; return result; };
    const result = await f.execute("Read website", scheduled ? scheduledContext({ maxActions: 4 }) : context());
    assert.equal(result.resultType, "completed");
    assert.equal(prompts.length, 4);
    assert.match(prompts[2], /fresh observation 3/); assert.match(prompts[3], /fresh observation 4/);
    assert.equal(f.calls.filter(([name]) => name === "start").length, 1);
    assert.equal(controls(f.calls).length, 1);
    assert.equal(result.actions, 1);
    assert.deepEqual(controls(f.calls).map(([, action]) => action.type), ["click"]);
  }
  assert.ok(logs.some(([, metadata]) => JSON.parse(metadata).reason === "response_status"));
});

test("planning retries stop after one incomplete response or the saved step budget", async (t) => {
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(args));
  for (const maxActions of [1, 2, 5]) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      requests++; return Response.json({ ...responseEnvelope(), output: [{ ...responseEnvelope().output.at(-1), status: "incomplete" }] });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read website", scheduledContext({ maxActions }));
    assert.equal(result.resultType, "failed");
    assert.match(result.response, /provider_incomplete/);
    assert.equal(requests, Math.min(maxActions, 2));
    assert.equal(controls(f.calls).length, 0);
    assert.equal(JSON.parse(logs.at(-1)[1]).reason, "message_status");
    assert.equal(result.canContinue, undefined);
  }
});

test("cancellation and deadline prevent an incomplete planning retry", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const mode of ["cancellation", "deadline"]) {
    const stop = new AbortController(), deadline = new AbortController(); let requests = 0;
    if (mode === "deadline") t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      requests++; (mode === "cancellation" ? stop : deadline).abort();
      return Response.json({ ...responseEnvelope(), status: "incomplete" });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read website", scheduledContext({ signal: stop.signal }));
    assert.equal(result.resultType, "blocked");
    assert.equal(requests, 1);
    assert.equal(controls(f.calls).length, 0);
    if (mode === "deadline") t.mock.restoreAll();
  }
});

test("the fresh planning step rechecks occurrence authorization before issuing a retry", async (t) => {
  t.mock.method(console, "error", () => {});
  let requests = 0, checks = 0;
  const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
    requests++; return Response.json({ ...responseEnvelope(), status: "incomplete" });
  } });
  const f = fixture([], { next: planner });
  const result = await f.execute("Read website", scheduledContext({ beforeAction: async () => {
    if (++checks === 3) throw new AgentChatError("This routine was stopped.", 499);
  } }));
  assert.equal(result.resultType, "blocked");
  assert.equal(checks, 3);
  assert.equal(requests, 1);
  assert.equal(f.calls.filter(([name, action]) => name === "act" && action.type === "read_page").length, 1);
});

test("Responses browser planner sends current page links and uses image input only when visual inspection is requested", async () => {
  for (const visual of [false, true]) {
    const requests = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
      const request = new Request(input, init); requests.push({ url: request.url, body: JSON.parse(await request.text()) }); return Response.json(responseEnvelope());
    } });
    assert.deepEqual(clone(await planner(plannerInput({ visual }))), complete());
    assert.equal(requests.length, 1);
    const { url, body } = requests[0];
    assert.equal(url, "https://sub.omniai.cc/v1/responses");
    assert.equal(body.model, AGENT_MODEL);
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

test("browser overrides normalize Responses and reject Chat Completions or unsafe settings before any request", async t => {
  t.after(() => { for (const name of Object.keys(browserEnv)) delete browserEnv[name]; });
  browserEnv.BROWSER_MODEL = " custom-browser-model ";
  browserEnv.BROWSER_BASE_URL = " https://vision.example.test/v1/responses ";
  browserEnv.BROWSER_MODEL_API = " responses ";
  const requests = [];
  const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async (input, init) => {
    const request = new Request(input, init); requests.push({ url: request.url, body: JSON.parse(await request.text()) }); return Response.json(responseEnvelope());
  } });
  assert.deepEqual(clone(await planner(plannerInput({ visual: false }))), complete());
  assert.equal(requests[0].url, "https://vision.example.test/v1/responses");
  assert.equal(requests[0].body.model, "custom-browser-model");
  for (const [name, value] of [
    ["BROWSER_MODEL_API", "wrong-api"],
    ["BROWSER_MODEL_API", "chat_completions"],
    ["BROWSER_BASE_URL", "https://vision.example.test/v1/chat/completions/"],
    ["BROWSER_BASE_URL", "https://private-user:private-password@vision.example.test/v1"],
    ["BROWSER_BASE_URL", "https://vision.example.test/v1?private-key=private-value"],
  ]) {
    browserEnv.BROWSER_MODEL_API = "responses"; browserEnv.BROWSER_BASE_URL = "https://vision.example.test/v1"; browserEnv[name] = value;
    await assert.rejects(() => planner(plannerInput()), error => error.status === 503 && !/private/.test(error.message));
  }
  assert.equal(requests.length, 1, "Invalid settings must fail locally before any provider request.");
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
  for (const provider of ["playwright", "steel"]) for (const current of cases) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", getModelConfig: responsesConfig, fetch: async () => {
      requests++; return Response.json(current.body, { status: current.status ?? 200, ...(current.status ? { headers: { "x-should-retry": "false" } } : {}) });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read the page", context({ provider }));
    assert.equal(result.resultType, "failed"); assert.equal(result.canContinue, true); assert.equal(controls(f.calls).length, 0);
    assert.equal(requests, current.category === "provider_incomplete" ? 2 : 1);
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

test("custom browser endpoints require a separate key and never receive the inherited provider key", async t => {
  t.after(() => { for (const name of Object.keys(browserEnv)) delete browserEnv[name]; });
  const requests = [];
  const planner = createBrowserActionPlanner({ fetch: async (input, init) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, auth: request.headers.get("authorization"), body: await request.json() });
    return Response.json(responseEnvelope());
  } });
  browserEnv.BROWSER_API_KEY = " fixture-browser-key ";
  assert.deepEqual(clone(await planner(plannerInput())), complete());
  assert.equal(requests[0].url, "https://sub.omniai.cc/v1/responses");
  assert.equal(requests[0].body.model, AGENT_MODEL);
  assert.equal(requests[0].auth, "Bearer fixture-agent-key");

  browserEnv.BROWSER_MODEL = "  explicit-vision-model  ";
  browserEnv.BROWSER_BASE_URL = " https://vision.example.test/v1 ";
  for (const missing of [undefined, "", "  "]) {
    browserEnv.BROWSER_API_KEY = missing;
    await assert.rejects(() => planner(plannerInput()), error => error.status === 503 && /BROWSER_API_KEY/.test(error.message));
    assert.equal(requests.length, 1);
  }
  browserEnv.BROWSER_API_KEY = " fixture-browser-key ";
  assert.deepEqual(clone(await planner(plannerInput())), complete());
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, "https://vision.example.test/v1/responses");
  assert.equal(requests[1].body.model, "explicit-vision-model");
  assert.equal(requests[1].auth, "Bearer fixture-browser-key");
  assert.equal(BROWSER_ACTION_MAX_TOKENS, 8192);
  for (const { body } of requests) {
    assert.equal(body.max_output_tokens, BROWSER_ACTION_MAX_TOKENS);
    assert.equal(body.store, false);
    assert.equal(body.tools, undefined);
    const screenshot = body.input[1].content.find(item => item.type === "input_image");
    assert.equal(screenshot.detail, "high");
    assert.equal(screenshot.image_url, "data:image/jpeg;base64," + image.data);
    assert.doesNotMatch(JSON.stringify(body), /fixture-private-reasoning|fixture-(agent|browser)-key/);
  }
});

test("browser planning accepts replies after the former 25-second cutoff, bounds waiting and cancels immediately", async (t) => {
  assert.equal(BROWSER_ACTION_TIMEOUT_MS, 360_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const mode of ["success", "deadline", "cancel"]) {
    let started, release;
    const ready = new Promise((resolve) => { started = resolve; });
    const stop = new AbortController();
    const requests = [];
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", fetch: async (_input, init) => {
      requests.push({ signal: init.signal });
      return new Promise((resolve, reject) => {
        release = () => resolve(Response.json(responseEnvelope()));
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
  assert.equal((await loadBrowserTools(email, agentId, context({ provider: "steel" }), { getSession: async () => session })).length, 0);
  const tools = await loadBrowserTools(email, agentId, context(), { getSession: f.dependencies.getSession, execute: f.execute }); assert.equal(tools.length, 1); assert.equal(tools[0].name, "browser_task"); assert.deepEqual(f.calls.map(([name]) => name), ["session"]);
});

test("known browser availability interruptions remain resumable while ownership failures stay hidden", async (t) => {
  t.mock.method(console, "error", () => {});
  const { BrowserRuntimeError } = loadModule("lib/browser-types.ts");
  for (const status of [402, 429, 409]) {
    const message = status === 429 ? "Steel temporarily limited browser status checks. Wait a minute, then retry."
      : status === 409 ? "The browser status changed during this check. Refresh its status before continuing."
      : "Steel rejected the request because of insufficient credits. Add credits or choose local Playwright.";
    let inspected = 0;
    const f = fixture([], { getSession: async () => { inspected++; throw new BrowserRuntimeError(message, status, status === 409 ? "BROWSER_STATUS_CHANGED" : status === 402 ? "BROWSER_CREDITS_REQUIRED" : "BROWSER_LIMIT_REACHED"); } });
    const tools = await loadBrowserTools(email, agentId, context({ provider: "steel" }), { getSession: f.dependencies.getSession, execute: f.execute });
    assert.equal(tools.length, 1, "A temporary limit must reach the executor instead of becoming a generic unavailable-browser error.");
    const [tool] = tools; tool.setAuthorizedScope("Read the page");
    const result = JSON.parse(await invoke(tool, "Read the page"));
    assert.equal(result.resultType, "blocked"); assert.equal(result.response, message); assert.equal(result.canContinue, true);
    assert.equal(tool.executionState.dispatched, false); assert.equal(inspected, 2); assert.equal(f.calls.length, 0);
  }
  for (const error of [new BrowserRuntimeError("Forbidden", 403, "BROWSER_OWNER_MISMATCH"), new BrowserRuntimeError("Unavailable", 503, "BROWSER_PROVIDER_ERROR"), new BrowserRuntimeError("Stopped", 409, "BROWSER_STOPPED"), new BrowserRuntimeError("Unavailable", 503, "BROWSER_STATUS_CHANGED"), Object.assign(new Error("private rejection"), { status: 429 })]) {
    assert.equal((await loadBrowserTools(email, agentId, context({ provider: "steel" }), { getSession: async () => { throw error; } })).length, 0);
  }
  const stop = new AbortController();
  assert.equal((await loadBrowserTools(email, agentId, context({ provider: "steel", signal: stop.signal }), { getSession: async () => { stop.abort(); throw new BrowserRuntimeError("Limited", 429, "BROWSER_LIMIT_REACHED"); } })).length, 0);
});

test("browser execution requires original scope, rejects background work and binds every dispatch to chosen provider", async () => {
  const missing = fixture(); assert.equal((await missing.execute("Read the page", context({ authorizedScope: "" }))).resultType, "blocked"); assert.deepEqual(missing.calls, []);
  const scheduled = fixture(); assert.equal((await scheduled.execute("Read the page", context({ scheduled: true }))).resultType, "blocked"); assert.deepEqual(scheduled.calls, []);
  for (const provider of ["playwright", "steel"]) {
    const f = fixture(); const result = await f.execute("Read the page", context({ provider })); assert.equal(result.resultType, "completed"); assert.equal(result.provider, provider);
    assert.ok(f.calls.filter(([name]) => ["session", "start"].includes(name)).every(([, , , selected]) => selected === provider)); assert.ok(f.calls.filter(([name]) => name === "act").every(([, , , , selected]) => selected === provider));
  }
});

test("browser availability interruptions report recovery without claiming an uncertain website action", async (t) => {
  t.mock.method(console, "error", () => {});
  const { BrowserRuntimeError } = loadModule("lib/browser-types.ts");
  for (const status of [402, 429, 409]) {
    const message = status === 402 ? "Steel rejected the browser request because of insufficient credits. Add credits or choose local Playwright."
      : status === 409 ? "The browser status changed during this check. Refresh its status before continuing."
      : "Steel temporarily limited browser status checks. Wait a minute, then retry.";
    const f = fixture([], { act: async () => { throw new BrowserRuntimeError(message, status, status === 409 ? "BROWSER_STATUS_CHANGED" : status === 402 ? "BROWSER_CREDITS_REQUIRED" : "BROWSER_LIMIT_REACHED"); } });
    const result = await f.execute("Read the page", context({ provider: "steel" }));
    assert.equal(result.resultType, "blocked"); assert.equal(result.response, message); assert.equal(result.canContinue, true);
    assert.equal(result.actions, 0); assert.equal(controls(f.calls).length, 0);
  }
});

test("cancellation during a browser availability interruption cannot offer automatic continuation", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const [status, code] of [[402, "BROWSER_CREDITS_REQUIRED"], [429, "BROWSER_LIMIT_REACHED"], [409, "BROWSER_STATUS_CHANGED"]]) {
    const stop = new AbortController();
    const f = fixture([], { getSession: async () => {
      stop.abort();
      throw new BrowserRuntimeError("Browser temporarily unavailable", status, code);
    } });
    const result = await f.execute("Read the page", context({ provider: "steel", signal: stop.signal }));
    assert.equal(result.resultType, "blocked"); assert.equal(result.canContinue, false);
    assert.equal(result.actions, 0); assert.equal(f.calls.length, 0);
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
  for (const provider of ["playwright", "steel"]) {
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

test("a premature login request inspects and opens the modal before returning its credential card", async () => {
  for (const provider of ["playwright", "steel"]) {
    let modalOpen = false;
    const challenge = { id: "12345678-1234-4234-8234-123456789abc", provider, origin: "https://example.com", siteLabel: "example.com", captcha: { kind: "image" } };
    const f = fixture([{ type: "needs_login", response: "Sign in to the student portal." }, { type: "click", x: 590, y: 12 }], {
      prepareLogin: async () => {
        if (!modalOpen) throw new BrowserRuntimeError("Login modal is closed", 409, "BROWSER_LOGIN_FORM_REQUIRED");
        return challenge;
      },
    });
    const act = f.dependencies.act;
    f.dependencies.act = async (...args) => {
      if (args[3].type === "click") modalOpen = true;
      return act(...args);
    };
    const result = await f.execute("Open the student portal and check attendance.", context({ provider }));
    assert.deepEqual(result.browserLogin, challenge, "The app must get the real credential card after the opener click.");
    assert.equal(result.needsVerification, undefined);
    assert.equal(result.actions, 1);
    assert.deepEqual(clone(controls(f.calls).map(call => call[1])), [{ type: "click", x: 1180, y: 24 }]);
    const inputs = f.calls.filter(([name]) => name === "model").map(call => call[1]);
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].visual, false);
    assert.equal(inputs[1].visual, true, "The opener click must use a fresh screenshot.");
    assert.match(inputs[1].previousActions.join(" "), /sign-in form.*not visible/i);
  }
});

test("login modal recovery is bounded and never submits or types if no form can be opened", async () => {
  const f = fixture(Array.from({ length: 2 }, () => ({ type: "needs_login", response: "Website sign-in is needed." })), {
    prepareLogin: async () => { throw new BrowserRuntimeError("No form", 409, "BROWSER_LOGIN_FORM_REQUIRED"); },
  });
  const result = await f.execute("Check attendance.", context());
  assert.equal(result.needsLogin, true);
  assert.equal(result.browserLogin, undefined);
  assert.equal(result.actions, 0);
  assert.equal(f.calls.filter(([name]) => name === "model").length, 2);
  assert.equal(controls(f.calls).length, 0);
});

test("a recognized login modal is opened before waiting for model planning on either provider", async () => {
  for (const provider of ["playwright", "steel"]) {
    let opened = false, openerCalls = 0;
    const challenge = { id: "12345678-1234-4234-8234-123456789abc", provider, origin: "https://example.com", siteLabel: "example.com" };
    const f = fixture([], {
      prepareLogin: async () => {
        if (!opened) throw new BrowserRuntimeError("Modal closed", 409, "BROWSER_LOGIN_FORM_REQUIRED");
        return challenge;
      },
      revealLogin: async (owner, id, chosen) => { assert.equal(owner, email); assert.equal(id, agentId); assert.equal(chosen, provider); openerCalls++; opened = true; return true; },
      next: async () => assert.fail("Opening a known login modal must not wait for the model."),
    });
    const result = await f.execute("Check my attendance.", context({ provider }));
    assert.deepEqual(result.browserLogin, challenge);
    assert.equal(result.actions, 1);
    assert.equal(openerCalls, 1);
  }
});

test("search pages without a login modal do not consume portal login discovery", async () => {
  let url = 'https://www.bing.com/search?q=student+portal', opened = false;
  const checked = [];
  const portal = 'https://example.com/portal';
  const challenge = { id: agentId, provider: 'steel', origin: 'https://example.com', siteLabel: 'example.com' };
  const f = fixture([{ type: 'open_url', url: portal }], {
    prepareLogin: async () => { if (opened) return challenge; throw new BrowserRuntimeError('No visible form', 409, 'BROWSER_LOGIN_FORM_REQUIRED'); },
    revealLogin: async () => { checked.push(url); opened = url === portal; return opened; },
  });
  const act = f.dependencies.act;
  f.dependencies.act = async (...args) => {
    if (args[3].type === 'open_url') url = args[3].url;
    return { ...await act(...args), url };
  };
  const result = await f.execute('Find the student portal and check attendance.', context({ provider: 'steel' }));
  assert.deepEqual(result.browserLogin, challenge);
  assert.deepEqual(checked, ['https://www.bing.com/search?q=student+portal', portal]);
  assert.equal(f.calls.filter(([name]) => name === 'model').length, 1);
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
  for (const provider of ["playwright", "steel"]) {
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

test("planner output and provider failures preserve either browser without replaying actions", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  const failures = [
    { category: "provider_output_limit", body: { ...responseEnvelope("fixture-private-cutoff"), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } },
    { category: "provider_incomplete", body: { ...responseEnvelope("fixture-private-filtered"), status: "incomplete", incomplete_details: { reason: "content_filter" } } },
    { category: "provider_incomplete", body: { ...responseEnvelope(), output: [] } },
    { category: "provider_json", body: responseEnvelope("fixture-private-invalid-json") },
    { category: "provider_action", body: responseEnvelope(JSON.stringify({ type: "shell", command: "fixture-private-command" })) },
    { category: "provider_http", status: 401, body: { error: { message: "fixture-private-provider-key" } } },
    { category: "provider_http", status: 413, body: { error: { message: "fixture-private-provider-size" } } },
  ];
  for (const provider of ["playwright", "steel"]) for (const failure of failures) {
    let requests = 0;
    const planner = createBrowserActionPlanner({ getApiKey: () => "fixture-browser-key", fetch: async () => {
      requests++;
      return Response.json(failure.body, { status: failure.status ?? 200, ...(failure.status ? { headers: { "x-should-retry": "false" } } : {}) });
    } });
    const f = fixture([], { next: planner });
    const result = await f.execute("Read the page", context({ provider }));
    assert.equal(result.resultType, "failed");
    assert.equal(result.provider, provider);
    assert.equal(result.canContinue, true);
    assert.match(result.response, /page is preserved/);
    assert.equal(result.actions, 0);
    assert.equal(requests, failure.category === "provider_incomplete" ? 2 : 1);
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
  const second = fixture(); assert.equal((await second.execute("Read another page", context({ provider: "steel", email: ` ${email.toUpperCase()} ` }))).resultType, "blocked"); assert.deepEqual(second.calls, []);
  controller.abort(); finish(complete()); assert.equal((await running).resultType, "blocked"); assert.equal((await second.execute("Read another page", context())).resultType, "completed");
});
