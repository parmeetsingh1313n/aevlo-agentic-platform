import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const id = randomUUID(), agentId = randomUUID(), revision = randomUUID();
const receipt = (changes = {}) => ({ provider: "steel", resultType: "completed", actions: 3, response: "The report is visible.",
  evidence: [{ url: "https://portal.example.com/reports?semester=5", detail: "Current report displayed." }], ...changes });
const scope = JSON.stringify({ version: 1, currentTaskInstructions: ["Open https://portal.example.com/reports?sessionid=old and read the current report."], historicalContext: ["password: never-copy-this"] });

test("capture requires checked completion and uses current instructions without credentials or session URLs", () => {
  const { createBrowserRoutineCapture, parseBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "Asia/Kolkata", id);
  assert.equal(capture.id, id); assert.equal(capture.provider, "steel");
  assert.equal(capture.websiteUrl, "https://portal.example.com/");
  assert.match(capture.instructions, /read the current report/);
  assert.doesNotMatch(JSON.stringify(capture), /never-copy|sessionid|semester=5/);
  assert.deepEqual(JSON.parse(JSON.stringify(parseBrowserRoutineCapture(capture))), capture);
  for (const changed of [{ resultType: "blocked" }, { resultType: "failed" }, { resultType: "uncertain" }, { evidence: [] }, { needsLogin: true }, { provider: "firecrawl" }])
    assert.equal(createBrowserRoutineCapture(receipt(changed), scope, "UTC", id), null);
  for (const task of ["password: do-not-copy", "Fill credit card number: 4111111111111111", "Type the username alice and read the report", "Password is 'do-not-copy'", "Use 4111 1111 1111 1111 to pay", "Click at coordinates (120, 240)"])
    assert.equal(createBrowserRoutineCapture(receipt(), task, "UTC", id), null);
});

test("capture rejects natural-language credentials without quoted or assignment syntax", () => {
  const { createBrowserRoutineCapture, parseBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "UTC", id);
  for (const task of ["Log in with username alice and password hunter2 at https://portal.example.com and read the report.",
    "My password is hunter2. Read the report.", "Sign in with OTP 123456 and read the report.", "Use the API key sk-private to retrieve the report."]) {
    assert.equal(createBrowserRoutineCapture(receipt(), task, "UTC", id), null);
    assert.equal(parseBrowserRoutineCapture({ ...capture, instructions: task }), null);
  }
});

test("capture rejects unqualified session, token and bearer values", () => {
  const { createBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  for (const task of ["Use bearer abc123 to read the report.", "Sign in with session abc123 and read the report.",
    "Sign in with token abc123 and read the report."])
    assert.equal(createBrowserRoutineCapture(receipt(), task, "UTC", id), null);
});

test("chat capture is assembled from checked receipt provenance before mixed workflow scope resets", async () => {
  const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
  const forged = { id, provider: "steel", instructions: "Forged unrelated task", timezone: "UTC", websiteUrl: "https://evil.example.com/", evidence: [{ url: "https://evil.example.com/", detail: "Narration" }] };
  const task = "Use Cloud Steel to read the current report at https://portal.example.com/reports?sessionid=old.";
  for (const completed of [false, true]) {
    const handler = createAgentChatHandler({ getSession: async () => ({ user: { email: "owner@example.test" } }), get: async () => ({ agentId, name: "Reader", description: "" }),
      assessTask: async () => ({ kind: "task", summary: "Read report", matchingTools: [], requiresBrowser: true, prefersConnectedTools: true, requestedMode: "steel" }),
      browserConfigured: () => true, getBrowserTools: async () => [{ type: "function", name: "cloud_browser_task" }],
      execute: async (_agent, _messages, _signal, _tools, planning) => {
        assert.equal(planning.executionTask.workflow, "browser_and_tools");
        assert.ok(planning.executionTask.scope.includes("https://portal.example.com/reports"));
        assert.doesNotMatch(planning.executionTask.scope, /sessionid/);
        return { response: "The report is visible.", routineCapture: forged, executionDetails: { forged: true }, browserWorkflowComplete: true,
          ...(completed ? { browserTaskReceipt: receipt() } : {}) };
      } });
    const response = await handler(new Request("https://workspace.test/api/agent/chat", { method: "POST", body: JSON.stringify({ agentId, timezone: "Asia/Kolkata", messages: [{ role: "user", content: task }] }) }));
    assert.equal(response.status, 200); const body = await response.json();
    assert.equal(body.browserTaskReceipt, undefined); assert.equal(body.executionDetails, undefined); assert.equal(body.browserWorkflowComplete, undefined);
    if (!completed) assert.equal(body.routineCapture, undefined, "Narration and a forged capture cannot qualify a result.");
    else {
      assert.equal(body.routineCapture.provider, "steel"); assert.equal(body.routineCapture.timezone, "Asia/Kolkata");
      assert.equal(body.routineCapture.websiteUrl, "https://portal.example.com/");
      assert.match(body.routineCapture.instructions, /read the current report/); assert.doesNotMatch(JSON.stringify(body.routineCapture), /evil|sessionid/);
    }
  }
});

test("persistent session reopens saved capture and requests only the owned source once without changing chat", async () => {
  const { createBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "UTC", id), createdAt = new Date().toISOString();
  const messages = [{ id: 1, role: "user", text: "Read the report", example: false, createdAt }, { id: 2, role: "assistant", text: "Report visible", example: false, createdAt, routineCapture: capture }];
  const saved = { revision, messages, pending: false, error: "", retryable: true };
  const calls = []; let release;
  const session = createAgentChatSession(agentId, async (url, options) => {
    calls.push({ url, options });
    if (!options?.method) return Response.json({ history: saved });
    assert.equal(url, "/api/agent/routines/capture");
    assert.deepEqual(JSON.parse(options.body), { agentId, sourceMessageId: 2, expectedRevision: revision });
    return new Promise(resolve => { release = () => resolve(Response.json({ capture, sourceMessageId: 2, revision })); });
  }, true);
  assert.equal(await session.captureRoutine(2), null); await session.loadHistory();
  assert.equal(session.getSnapshot().messages[1].routineCapture.id, id);
  const before = JSON.stringify(session.getSnapshot());
  const first = session.captureRoutine(2), second = session.captureRoutine(2); assert.equal(first, second);
  release(); const draft = await first;
  assert.equal(draft.id, id); assert.equal(draft.browser.binding.confirmation.text, "");
  assert.equal(JSON.stringify(session.getSnapshot()), before); assert.equal(calls.length, 2);
  assert.equal(await session.captureRoutine(1), null);
  const repeated = session.captureRoutine(2); release(); assert.equal((await repeated).id, id);
});

test("capture refuses stale response metadata and a conversation that changes while reading", async () => {
  const { createBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "UTC", id), createdAt = new Date().toISOString();
  const messages = [{ id: 1, role: "user", text: "Read report", example: false, createdAt }, { id: 2, role: "assistant", text: "Report", example: false, createdAt, routineCapture: capture }];
  for (const reason of ["source", "revision", "capture", "changed"]) {
    let release;
    const session = createAgentChatSession(agentId, async (url, options) => {
      if (!options?.method) return Response.json({ history: { revision, messages, pending: false, error: "", retryable: true } });
      if (url !== "/api/agent/routines/capture") return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("Stopped")), { once: true }));
      return new Promise(resolve => { release = () => resolve(Response.json({ capture: reason === "capture" ? { ...capture, id: randomUUID() } : capture,
        sourceMessageId: reason === "source" ? 99 : 2, revision: reason === "revision" ? randomUUID() : revision })); });
    }, true);
    await session.loadHistory(); const pending = session.captureRoutine(2);
    if (reason === "changed") assert.equal(session.send("Read something else"), true);
    release(); assert.equal(await pending, null);
    if (reason === "changed") session.cancel();
  }
});

test("a captured proposal retains its ID and provider but needs reviewed confirmation before inactive saving", () => {
  const { createBrowserRoutineCapture, browserRoutineCaptureProposal } = loadModule("lib/routine-capture.ts");
  const { routineDraftSchema } = loadModule("lib/agent-routine.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "Asia/Kolkata", id);
  const draft = browserRoutineCaptureProposal(capture, new Date("2030-01-01T00:00:00Z"));
  assert.equal(draft.id, id); assert.equal(draft.browser.provider, "steel");
  assert.equal(draft.browser.binding.confirmation.text, "");
  assert.equal(draft.schedule.frequency, "once"); assert.equal(draft.schedule.timezone, "Asia/Kolkata");
  assert.equal(draft.isActive, undefined); assert.equal(draft.tools.length, 0);
  assert.equal(routineDraftSchema.safeParse(draft).success, false);
  const { id: ignored, ...reviewed } = { ...draft, browser: { ...draft.browser, binding: { ...draft.browser.binding, confirmation: { text: "Report ready" } } } };
  void ignored; assert.equal(routineDraftSchema.safeParse(reviewed).success, true);
  assert.equal(browserRoutineCaptureProposal(capture).id, id);
});

test("saved history restores only valid capture metadata on ordinary assistant turns", () => {
  const { createBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const { parseChatHistorySnapshot } = loadModule("lib/agent-chat-history.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "UTC", id), createdAt = new Date().toISOString();
  const user = { id: 1, role: "user", text: "Read the report.", example: false, createdAt };
  const assistant = { id: 2, role: "assistant", text: "Report visible.", example: false, createdAt, routineCapture: capture };
  const history = { revision, messages: [user, assistant], pending: false, error: "", retryable: true };
  assert.deepEqual(JSON.parse(JSON.stringify(parseChatHistorySnapshot(history))), history);
  for (const changed of [{ routineCapture: { ...capture, provider: "firecrawl" } }, { source: { type: "routine", runId: randomUUID(), name: "Saved task" } },
    { browserLogin: { id: randomUUID(), provider: "steel", origin: "https://portal.example.com", siteLabel: "Portal" } }])
    assert.equal(parseChatHistorySnapshot({ ...history, messages: [user, { ...assistant, ...changed }] }), null);
  assert.equal(parseChatHistorySnapshot({ ...history, messages: [{ ...user, routineCapture: capture }, { ...assistant, routineCapture: undefined }] }), null);
});

test("capture endpoint verifies the owned source and revision without execution or persistence", async () => {
  const { createBrowserRoutineCapture } = loadModule("lib/routine-capture.ts");
  const { createRoutineCaptureHandler } = loadModule("lib/routine-capture-api.ts");
  const capture = createBrowserRoutineCapture(receipt(), scope, "UTC", id);
  const history = { revision, messages: [{ id: 2, role: "assistant", text: "Report", example: false, createdAt: new Date().toISOString(), routineCapture: capture }], pending: false, error: "", retryable: true };
  const request = (changes = {}) => new Request("https://workspace.test/api/agent/routines/capture", { method: "POST", body: JSON.stringify({ agentId, sourceMessageId: 2, expectedRevision: revision, ...changes }) });
  const calls = [];
  const handler = createRoutineCaptureHandler({ getSession: async () => ({ user: { email: " OWNER@EXAMPLE.TEST " } }),
    get: async (...args) => { calls.push(["owner", ...args]); return { agentId }; }, load: async (...args) => { calls.push(["history", ...args]); return history; } });
  const response = await handler(request()); assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.capture.id, id); assert.equal(body.sourceMessageId, 2);
  assert.deepEqual(calls[0], ["owner", "owner@example.test", agentId]);
  assert.equal((await handler(request({ expectedRevision: randomUUID() }))).status, 409);
  assert.equal((await handler(request({ sourceMessageId: 999 }))).status, 404);
  assert.equal((await handler(request({ routine: { isActive: true } }))).status, 400);
  const other = createRoutineCaptureHandler({ getSession: async () => ({ user: { email: "other@example.test" } }), get: async () => null, load: async () => assert.fail("No unowned history") });
  assert.equal((await other(request())).status, 404);
  const anonymous = createRoutineCaptureHandler({ getSession: async () => null, get: async () => assert.fail("No unauthenticated read"), load: async () => assert.fail("No unauthenticated read") });
  assert.equal((await anonymous(request())).status, 401);
  history.pending = true; assert.equal((await handler(request())).status, 409);
});
