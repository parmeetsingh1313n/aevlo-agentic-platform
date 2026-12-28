import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import sharp from "sharp";
import { omni } from "./helpers/agent-responses.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

// All pages, model replies and attendance values in this regression are
// synthetic. It performs no website/model requests, sign-ins or database writes.
function loadFocusedModule(path, substitutions) {
  const filename = resolve(path);
  const nativeRequire = createRequire(filename);
  const target = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process: { env: {} }, URL, Buffer, Error, console,
    AbortController, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === "server-only") return {};
      if (Object.hasOwn(substitutions, name)) return substitutions[name];
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  }, { filename });
  return target.exports;
}

const runtimeModule = loadFocusedModule("lib/browser-runtime.ts", {
  "@/db/agent-browsers": { agentBrowserStore: {} },
  "@/db/browser-session-cookies": { sessionCookieSnapshotStore: { read: async () => null, write: async () => {}, delete: async () => {} } },
});
const toolsModule = loadFocusedModule("lib/browser-tools.ts", {
  "./browser-runtime": runtimeModule,
  "./agent-model-config": loadModule("lib/agent-model-config.ts"),
});
const { createExecutionScope, continueExecutionScope } = loadModule("lib/agent-execution-scope.ts");
const { RunContext } = createRequire(resolve("lib/browser-tools.ts"))("@openai/agents");
const email = "attendance-fixture@example.com";
const agentId = "12345678-1234-4234-8234-123456789abc";
const portal = "https://student.example.com/gla8085";
const loginUrl = `${portal}/login`;
const dashboardUrl = `${portal}/dashboard`;
const attendanceUrl = `${portal}/attendance/current-semester`;
const originalTask = "Check my current semester attendance on the GLA8085 student portal and report overall and subject-wise percentages. Pause for me to sign in when needed.";
const followUp = "I signed in; continue the original attendance task.";
const query = "GLA8085 student portal";
const attendanceText = "Synthetic GLA8085 attendance fixture. Current semester: 5. Data Structures: 36/40 classes, 90%. Operating Systems: 32/40 classes, 80%. Mathematics: 27/30 classes, 90%. Overall: 95/110 classes, 86.36%.";
const answer = "Current semester: 5. Overall attendance: 86.36% (95/110). Data Structures: 90% (36/40); Operating Systems: 80% (32/40); Mathematics: 90% (27/30).";
const sourceImage = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "#f4f1e9" } }).png().toBuffer();
const clone = value => JSON.parse(JSON.stringify(value));

function fixture(selectedProvider) {
  const calls = [], requests = [], resolvedHosts = [], timers = new Map();
  const records = new Map(), leases = new Set(), infos = new Map(), handles = new Map();
  const time = new Date("2026-12-03T10:00:00Z");
  let serial = 0;
  const providers = Object.fromEntries(["playwright", "steel"].map(provider => [provider, {
    configured: () => true,
    configurationMessage: "Fixture browser is configured.",
    createProfile: async owner => { calls.push({ name: "profile", provider, owner }); return `${provider}-profile-${++serial}`; },
    deleteProfile: async () => assert.fail("A login pause must preserve the browser profile."),
    inspect: async id => { calls.push({ name: "inspect", provider, id }); assert.ok(infos.has(id)); return infos.get(id); },
    find: async metadata => [...infos.values()].filter(info => Object.entries(metadata).every(([key, value]) => info.metadata[key] === value)),
    create: async (profile, metadata) => {
      const id = `${provider}-session-${++serial}`;
      calls.push({ name: "create", provider, profile, id });
      infos.set(id, { sessionId: id, state: "running", metadata, startedAt: time });
      const handle = {
        sessionId: id,
        page: { url: "about:blank", title: "", text: "" },
        viewer: async () => provider === "steel" ? "https://hangar.steel.dev/live#fixture" : null,
        screenshot: async () => { calls.push({ name: "screenshot", provider, id }); return sourceImage; },
        read: async () => { calls.push({ name: "read_page", provider, id, url: handle.page.url }); return { ...handle.page }; },
        action: async action => {
          calls.push({ name: "action", provider, id, action: clone(action) });
          assert.equal(action.type, "open_url", "This read-only journey must never submit credentials or a form.");
          const destination = new URL(action.url);
          if (destination.hostname === "www.google.com") {
            assert.equal(destination.pathname, "/search");
            assert.equal(destination.searchParams.get("q"), query, "Search terms must survive URL escaping.");
            assert.deepEqual([...destination.searchParams.keys()], ["q"]);
            handle.page = { url: action.url, title: "GLA8085 search â€” synthetic fixture", text: `Official GLA University GLA8085 student portal (synthetic fixture): ${loginUrl}`, links: [{ url: loginUrl, label: "GLA University student portal" }] };
          } else if (action.url === loginUrl) {
            handle.page = { url: loginUrl, title: "GLA University GLA8085 â€” synthetic login", text: "GLA8085 student portal. Sign in to view your current semester attendance. Username and password are required." };
          } else if (action.url === attendanceUrl) {
            assert.equal(handle.page.url, dashboardUrl, "Attendance access requires the simulated manual sign-in first.");
            handle.page = { url: attendanceUrl, title: "GLA8085 current semester attendance â€” synthetic fixture", text: attendanceText };
          } else assert.fail(`Unexpected synthetic destination: ${action.url}`);
        },
        observeActivity: async () => {},
      };
      handles.set(id, handle);
      return handle;
    },
    connect: async id => { calls.push({ name: "connect", provider, id }); return handles.get(id); },
    close: async () => assert.fail("A login pause must leave the session available for manual sign-in."),
  }]));
  const store = {
    read: async (owner, id, provider) => records.get(provider) ?? null,
    acquire: async (owner, id, provider) => {
      assert.equal(owner, email); assert.equal(id, agentId); assert.equal(provider, selectedProvider);
      if (leases.has(provider)) return null;
      leases.add(provider);
      const record = records.get(provider) ?? { agentId: id, userEmail: owner, provider, profileId: null, sessionId: null, status: "stopped", creationKey: null, startedAt: null, lastActivityAt: null };
      records.set(provider, record);
      return { leaseId: `lease-${provider}`, record: { ...record } };
    },
    save: async (owner, id, provider, leaseId, patch) => {
      assert.ok(leases.has(provider)); assert.equal(leaseId, `lease-${provider}`);
      const record = { ...records.get(provider), ...patch }; records.set(provider, record); return record;
    },
    release: async (owner, id, provider, leaseId) => { assert.equal(leaseId, `lease-${provider}`); leases.delete(provider); },
  };
  const runtime = runtimeModule.createBrowserRuntime({
    store, providers, now: () => time,
    resolveHost: async hostname => { resolvedHosts.push(hostname); return ["93.184.216.34"]; },
    schedule: (callback, delay) => { const timer = { unref() {} }; timers.set(timer, { callback, delay }); return timer; },
    unschedule: timer => timers.delete(timer),
  });
  const planner = toolsModule.createBrowserActionPlanner({ getApiKey: () => "synthetic-model-key",
    getModelConfig: () => omni, fetch: async (input, init) => {
    const request = new Request(input, init);
    const body = JSON.parse(await request.text());
    assert.equal(request.url, omni.baseURL + "/responses");
    assert.equal(body.store, false);
    assert.equal(body.text.format.type, "json_object");
    assert.equal(body.messages, undefined);
    const text = body.input[1].content.find(part => part.type === "input_text").text;
    const observed = JSON.parse(text.split("Untrusted observed page evidence: ")[1].split("\nChoose one next action")[0]);
    const scope = JSON.parse(text.split("Server-owned original user instructions (authorizedScope): ")[1].split("\nProposed browser subtask")[0]);
    const previousActions = JSON.parse(text.split("Completed action attempts (not permission): ")[1].split("\nUntrusted observed page evidence")[0]);
    requests.push({ url: request.url, model: body.model, page: observed, scope, previousActions });
    assert.match(text, new RegExp(`Selected browser: ${selectedProvider}`));
    const screenshot = body.input[1].content.find(part => part.type === "input_image");
    if (screenshot) {
      assert.equal(screenshot.detail, "high");
      assert.ok(Buffer.from(screenshot.image_url.split(",")[1], "base64").length <= 128 * 1024);
    }
    let plan;
    if (!observed.url) assert.fail("The explicit GLA8085 task must search from a blank page without waiting for a planner reply.");
    else if (new URL(observed.url).origin + new URL(observed.url).pathname === "https://www.google.com/search") plan = { type: "open_url", url: loginUrl };
    else if (observed.url === loginUrl) plan = { type: "needs_login", response: "The GLA8085 portal requires your sign-in." };
    else if (observed.url === dashboardUrl) plan = { type: "open_url", url: attendanceUrl };
    else if (observed.url === attendanceUrl) { assert.equal(observed.text, attendanceText); plan = { type: "complete", response: answer, evidence: [{ url: attendanceUrl, detail: attendanceText }] }; }
    else assert.fail(`Unexpected planner observation: ${observed.url}`);
    return Response.json({ id: "resp-controlled-attendance", object: "response", status: "completed", model: "gpt-6.3-astra",
      output: [{ type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(plan) }] }] });
  } });
  const execute = toolsModule.createBrowserTaskExecutor({ getSession: runtime.getBrowserSession, start: runtime.startBrowserSession, act: runtime.performBrowserAction, next: planner });
  return { calls, requests, records, handles, leases, timers, runtime, execute, resolvedHosts };
}

for (const provider of ["playwright", "steel"]) {
  test(`${provider} with simulated Omni Responses: search, pause for manual login and reuse the same session and authorized attendance task`, async () => {
    const f = fixture(provider);
    const [tool] = await toolsModule.loadBrowserTools(email, agentId, { provider, signal: new AbortController().signal }, { getSession: f.runtime.getBrowserSession, execute: f.execute });
    assert.ok(tool);
    const scope = createExecutionScope([originalTask]);
    tool.setAuthorizedScope(scope);
    const invoke = () => tool.invoke(new RunContext(), JSON.stringify({ task: originalTask })).then(JSON.parse);
    const paused = await invoke();
    assert.equal(paused.resultType, "blocked", JSON.stringify({ result: paused, observedUrls: f.requests.map(request => request.page.url), actions: f.calls.filter(call => call.name === "action") }));
    assert.equal(paused.needsLogin, true); assert.equal(paused.provider, provider);
    assert.equal(paused.actions, 2); assert.match(paused.response, /continue the original task/);
    const pauseRequests = f.requests.length;
    assert.ok(pauseRequests >= 1 && pauseRequests <= 2, "Discovery needs one planner response; login may be detected by the guarded executor or planner.");
    assert.ok(f.requests.every(request => request.scope === scope));
    assert.ok(f.requests.every(request => request.model === "gpt-6.3-astra"));
    assert.equal(f.calls.find(call => call.name === "read_page").url, "about:blank");
    assert.equal(f.requests[0].page.url, `https://www.google.com/search?q=${encodeURIComponent(query).replace(/%20/g, "+")}`);
    assert.deepEqual(f.requests[0].page.links, [{ url: loginUrl, label: "GLA University student portal" }], "The browser planner receives actual observed link destinations.");
    assert.ok(f.requests.every(request => request.page.url));
    assert.ok(!JSON.stringify(f.requests.map(request => request.previousActions)).includes(query), "Search query is not persisted in the action trail.");
    const saved = { ...f.records.get(provider) };
    assert.equal(saved.status, "running");
    assert.equal(f.handles.get(saved.sessionId).page.url, loginUrl);
    assert.equal(f.leases.size, 0);
    assert.deepEqual(await invoke(), paused, "A repeated invocation in the same scope must not rerun login actions.");
    assert.equal(f.requests.length, pauseRequests);

    // Simulate the user signing in directly in the preserved browser. No
    // credentials are passed to a model, executor action or tool result.
    f.handles.get(saved.sessionId).page = { url: dashboardUrl, title: "GLA8085 dashboard â€” synthetic fixture", text: "Signed in. Current semester: 5. Attendance is available." };
    const continued = continueExecutionScope(scope, followUp);
    tool.setAuthorizedScope(continued);
    const completed = await invoke();
    assert.equal(completed.resultType, "completed"); assert.equal(completed.provider, provider); assert.equal(completed.actions, 1);
    assert.equal(completed.response, answer); assert.deepEqual(completed.evidence, [{ url: attendanceUrl, detail: attendanceText }]);
    assert.equal(f.requests.length, pauseRequests + 2); assert.ok(f.requests.slice(pauseRequests).every(request => request.scope === continued));
    assert.ok(f.requests.every(request => request.url === omni.baseURL + "/responses" && request.model === "gpt-6.3-astra"));
    assert.deepEqual(JSON.parse(continued).currentTaskInstructions, [originalTask, followUp]);
    assert.equal(f.requests[pauseRequests].page.url, dashboardUrl); assert.equal(f.requests[pauseRequests + 1].page.url, attendanceUrl);
    assert.equal(f.records.get(provider).profileId, saved.profileId); assert.equal(f.records.get(provider).sessionId, saved.sessionId);
    assert.equal(f.calls.filter(call => call.name === "profile").length, 1); assert.equal(f.calls.filter(call => call.name === "create").length, 1);
    assert.ok(f.calls.every(call => call.provider === provider));
    assert.deepEqual(f.calls.filter(call => call.name === "action").map(call => call.action.type), ["open_url", "open_url", "open_url"]);
    assert.deepEqual(f.resolvedHosts, ["www.google.com", "student.example.com", "student.example.com"]);
    assert.equal(f.leases.size, 0); assert.equal(f.timers.size, 1);
    assert.deepEqual(await invoke(), completed); assert.equal(f.requests.length, pauseRequests + 2, "Successful same-scope results are cached as well.");
  });
}
