import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentRoutinesController, parseRoutineSummary } = loadModule("lib/agent-routines-client.ts");
const { routineSeed, createManualRoutineDraft } = loadModule("lib/routine-draft.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const login = { origin: "https://student.example.com", username: "fixture-user", password: "fixture-password", rememberLogin: true };
const draft = { id, name: "Check attendance", goal: "Review attendance.", instructions: "Open the portal and read the current attendance.",
  schedule: { frequency: "daily", startDate: "2035-01-01", time: "09:30", timezone: "Asia/Kolkata", days: [1], monthDay: null },
  browser: { provider: "steel", maxActions: 28, timeoutSeconds: 300 }, tools: [] };

function saved({ id: proposalId, ...routine }, hasPrivateLogin = false, version = "10") {
  return { ...routine, routineId: proposalId, agentId, hasPrivateLogin, version, createdAt: "2027-01-01T10:00:00.000Z", isActive: false, nextRunAt: null };
}

test("Schedule keeps the unsent task and timing while excluding inline credentials from reusable fields", () => {
  const task = "Read attendance every day at 9am on https://student.example.com";
  const source = task + " Username: fixture-user Password: fixture-password";
  const seed = routineSeed([], source);
  assert.equal(seed.text, task);
  assert.doesNotMatch(JSON.stringify(seed), /fixture-user|fixture-password/);
  const manual = createManualRoutineDraft({ text: source, id, provider: "steel" });
  assert.equal(manual.instructions, task);
  assert.equal(manual.schedule.time, "09:00");
  assert.equal(manual.schedule.frequency, "daily");
  assert.equal(createManualRoutineDraft({ text: "My password is fixture-password", id }).instructions, "");
});

test("a routine login stays outside the proposal, controller, responses and edit diagnostics", async () => {
  assert.equal(parseRoutineSummary({ ...saved(draft), hasPrivateLogin: "true" }), null);
  const events = [], requests = [];
  const controller = createAgentRoutinesController(agentId, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) return Response.json({ routine: { ...saved(draft, true), privateLogin: login } });
    return Response.json({ error: "Check " + login.password, code: "INVALID_PRIVATE_LOGIN" }, { status: 400 });
  });
  controller.subscribe(snapshot => events.push(snapshot));
  assert.equal(await controller.save(draft, login), true);
  assert.deepEqual(requests[0], { agentId, routine: draft, privateLogin: login });
  assert.equal(controller.getSnapshot().routines[0].hasPrivateLogin, true);
  const edit = { ...draft, id: "33333333-3333-4333-8333-333333333333", edit: { routineId: id, expectedVersion: "10" } };
  assert.equal(await controller.save(edit, login), false);
  assert.deepEqual(requests[1].privateLogin, login);
  assert.equal(controller.getSnapshot().editFeedback, undefined);
  assert.doesNotMatch(JSON.stringify(events), /fixture-user|fixture-password|student\.example\.com/);
});

test("routine cards require opt-in, scope private login to HTTPS and support removal in Schedule", { timeout: 60_000 }, async t => {
  const bundle = await build({ bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic",
    loader: { ".css": "local-css" }, define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: "var process = { env: { NODE_ENV: 'production' } };" },
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { useRef, useState } from "react";
      import { SessionProvider } from "next-auth/react";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { AgentResponseView } from "./components/custom/agent-space/agent-response-view";
      import { AgentRoutineComposerDialog } from "./components/custom/agent-space/agent-routine-composer-dialog";
      import { ChatComposer } from "./components/custom/agent-space/chat-composer";
      import { routineSeed } from "./lib/routine-draft";
      import { RoutineList } from "./components/custom/agent-space/schedule-tab";
      import { useAgentRoutines } from "./hooks/use-agent-routines";
      function Unsent() {
        const take = useRef(null);
        const [message, setMessage] = useState("");
        const [draft, setDraft] = useState(null);
        const [login, setLogin] = useState();
        return <>
          <ChatComposer agentId="${agentId}" active draft={message} onDraft={setMessage} takeRoutineLoginRef={take}
            onSend={()=>{throw new Error("Scheduling should never call chat");}} />
          <button onClick={()=>{
            const seed = routineSeed([], message);
            setLogin(take.current());
            setDraft({... ${JSON.stringify(draft)}, instructions: seed.text});
          }}>Schedule this</button>
          <AgentRoutineComposerDialog agentId="${agentId}" draft={draft} onOpenChange={open=>{if(!open)setDraft(null);}}
            initialPrivateLogin={login} onClearLogin={()=>setLogin(undefined)} onDraftChange={setDraft} />
        </>;
      }
      function Fixture() {
        const records = useAgentRoutines("${agentId}");
        return <><AgentResponseView agentId="${agentId}" response={{ response: "", routine: ${JSON.stringify(draft)} }}
            initialPrivateLogin={${JSON.stringify(login)}} onSubmit={() => false} />
          <RoutineList routines={records.routines} disabled={false} onScheduleSave={records.updateSchedule} onEdit={()=>{}} onConfirm={()=>{}} />
        </>;
      }
      createRoot(document.body).render(<SessionProvider session={{user:{email:"owner@example.test"},expires:"2035-01-01T00:00:00.000Z"}} refetchOnWindowFocus={false}>
        <AppRouterContext.Provider value={{}}>{location.search ? <Unsent /> : <Fixture />}</AppRouterContext.Provider>
      </SessionProvider>);
    ` } });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [], writes = [];
  page.on("pageerror", error => errors.push(error.message));
  const origin = "https://fixture.example.com";
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
    if (url.pathname === "/api/agent/tools") return route.fulfill({ json: { tools: [], configured: true, connectionError: "" } });
    if (url.pathname === "/api/agent/routines") {
      if (request.method() === "GET") return route.fulfill({ json: { routines: [] } });
      const body = request.postDataJSON();
      writes.push({ method: request.method(), ...body });
      return route.fulfill({ json: { routine: saved(body.routine, Boolean(body.privateLogin), String(writes.length + 10)) } });
    }
    return route.abort();
  });
  await page.goto(origin);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const card = page.locator("[data-agent-routine-id]");
  const create = card.getByRole("button", { name: "Create routine" });
  await create.waitFor();
  await page.waitForFunction(() => !document.querySelector("[data-agent-routine-id]").innerText.includes("Checking saved"));
  assert.equal(await create.isEnabled(), true);
  const note = card.getByLabel("Sign-in note", { exact: false });
  await note.fill("password: fixture-password");
  assert.equal(await create.isEnabled(), false);
  await note.fill("");
  await note.pressSequentially("Choose the student profile.");
  await card.locator("summary").filter({ hasText: "Private login" }).click();
  const password = card.locator('input[type="password"]');
  assert.equal(await password.inputValue(), "");
  await card.getByRole("checkbox", { name: /Save the login from this chat/ }).check();
  assert.equal(await password.inputValue(), login.password);
  const remember = card.getByRole("checkbox", { name: /Remember sign-in/ });
  assert.equal(await remember.isChecked(), true);
  await remember.click();
  await card.getByLabel("Sign-in website").fill("http://student.example.com");
  assert.equal(await create.isEnabled(), false);
  await card.getByLabel("Sign-in website").fill(login.origin + "/login");
  assert.equal(await create.isEnabled(), true);
  assert.deepEqual(writes, []);
  await create.click();
  const row = page.locator("[data-saved-routine-id]");
  await row.waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, "POST");
  assert.deepEqual(writes[0].privateLogin, { ...login, rememberLogin: false });
  assert.doesNotMatch(JSON.stringify(writes[0].routine), /fixture-password|fixture-user/);
  assert.match(writes[0].routine.instructions, /Choose the student profile\.$/);
  assert.equal(await password.inputValue(), "");
  await row.locator("summary").filter({ hasText: "Private login (saved)" }).click();
  await row.getByRole("checkbox", { name: "Remove saved login" }).check();
  await row.getByRole("button", { name: "Save changes" }).click();
  await row.locator("summary").filter({ hasText: "Private login (optional)" }).waitFor();
  assert.equal(writes[1].method, "PATCH");
  assert.equal(writes[1].privateLogin, null);
  assert.equal(writes[1].expectedVersion, "11");
  await page.goto(origin + "/?unsent");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const message = page.getByLabel("Message your agent");
  await message.fill("Read attendance. Username: fixture-user Password: fixture-password");
  await page.getByLabel("Sign-in website").fill(login.origin);
  await page.getByRole("checkbox", { name: /Remember sign-in/ }).click();
  await page.getByRole("button", { name: "Schedule this" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert.equal(await dialog.getByRole("textbox", { name: "Instructions", exact: true }).inputValue(), "Read attendance.");
  assert.equal(await message.inputValue(), "Read attendance.");
  await dialog.locator("summary").filter({ hasText: "Private login" }).press("Enter");
  await dialog.getByRole("checkbox", { name: /Save the login from this chat/ }).press("Space");
  assert.equal(await dialog.getByLabel("Sign-in website").inputValue(), login.origin);
  assert.equal(await dialog.locator('input[type="password"]').inputValue(), login.password);
  assert.equal(await dialog.getByRole("checkbox", { name: /Remember sign-in/ }).isChecked(), false);
  assert.equal(writes.length, 2);
  assert.deepEqual(errors, []);
});
