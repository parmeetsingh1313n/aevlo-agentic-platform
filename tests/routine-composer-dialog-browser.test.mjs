import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";

test("the routine header opens an editable review dialog with explicit inactive saving", { timeout: 120_000 }, async t => {
  const root = process.cwd(), origin = "https://routine-composer.test";
  const evidence = resolve(root, "output/playwright/routine-composer-review");
  await mkdir(evidence, { recursive: true });
  const captures = [];
  const agentId = "12345678-1234-4234-8234-123456789abc";
  const captureId = "55555555-5555-4555-8555-555555555555", revision = "66666666-6666-4666-8666-666666666666";
  const verifiedCapture = { id: captureId, provider: "steel", timezone: "Asia/Kolkata", instructions: "Read the current report on https://portal.example.com/.",
    websiteUrl: "https://portal.example.com/", evidence: [{ url: "https://portal.example.com/", detail: "The current report was displayed." }] };
  const tool = { slug: "gmail", name: "Gmail", description: "Deliver the reviewed report.", category: "Communication", isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE" };
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "routine-dialog-fixture.tsx", contents: `
      import React, { useEffect, useState, useSyncExternalStore } from "react";
      import { createRoot } from "react-dom/client";
      import { SessionProvider } from "next-auth/react";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { BrowserProvider } from "./components/custom/agent-space/browser-provider";
      import { ChatHeader } from "./components/custom/agent-space/chat-header";
      import { AgentRoutineComposerDialog } from "./components/custom/agent-space/agent-routine-composer-dialog";
      import { AgentResponseView } from "./components/custom/agent-space/agent-response-view";
      import { createAgentChatSession } from "./hooks/use-agent-chat";
      import { createManualRoutineDraft } from "./lib/routine-draft";
      const router = {back(){},forward(){},refresh(){},push(){},replace(){},prefetch:async()=>{}};
      const session = {user:{email:"owner@example.test"},expires:"2035-01-01T00:00:00.000Z"};
      function Fixture() {
        const [draft, setDraft] = useState(null);
        const [active, setActive] = useState(location.pathname !== "/paused");
        const [chat] = useState(()=>createAgentChatSession("${agentId}", undefined, true));
        const conversation = useSyncExternalStore(chat.subscribe, chat.getSnapshot, chat.getSnapshot);
        useEffect(()=>{if(location.pathname === "/capture") void chat.loadHistory()},[chat]);
        const source = conversation.messages.find(message=>message.id === 2);
        const open = () => {
          const proposal = createManualRoutineDraft({
          text: location.pathname === "/empty" ? "" : "Check the student portal and deliver the verified attendance report.",
          provider: location.pathname === "/tools" ? undefined : location.pathname === "/playwright" ? "playwright" : "steel",
          timezone: "Asia/Kolkata", now: new Date("2034-01-01T00:00:00.000Z"), id: "11111111-1111-4111-8111-111111111111",
          });
          if (location.pathname === "/bound") proposal.browser = { ...proposal.browser, timeoutSeconds: 180, binding: {
            websiteUrl: "https://portal.example.com/attendance", allowedOrigins: ["https://reports.example.com"],
            scope: "Read attendance and submit the reviewed report.", inputs: [{name:"report_date",source:"scheduled_date"}],
            confirmation: {text:"Report submitted",url:"https://portal.example.com/attendance/done"},
          }};
          setDraft(proposal);
        };
        window.routineFixture = {draft,active};
        return <><ChatHeader agent={{name:"Attendance assistant",description:"",agentImage:"/fixture-avatar.svg",tools:[]}} dirty={false} active={active}
          onToggle={()=>setActive(!active)} onSchedule={open} onClear={()=>{}} onConfigure={()=>{}} />
          {location.pathname === "/capture" && source && <AgentResponseView agentId="${agentId}" response={{response:source.text,routineCapture:source.routineCapture}}
            onSubmit={()=>false} onCaptureRoutine={()=>{void chat.captureRoutine(2).then(setDraft)}} />}
          <AgentRoutineComposerDialog agentId="${agentId}" draft={draft} capture={location.pathname === "/capture" ? source?.routineCapture : null} onDraftChange={setDraft} onOpenChange={value=>{if(!value)setDraft(null)}} />
        </>;
      }
      createRoot(document.getElementById("fixture")).render(<SessionProvider session={session} refetchOnWindowFocus={false}><AppRouterContext.Provider value={router}><BrowserProvider agentId="${agentId}" agentName="Attendance assistant"><Fixture /></BrowserProvider></AppRouterContext.Provider></SessionProvider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const componentCss = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const globalCss = (await postcss([tailwind({ base: root })]).process(await readFile("app/globals.css", "utf8"), { from: resolve("app/globals.css") })).css;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  async function open(path = "/steel", width = 1280, dark = false) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
    t.after(() => page.close());
    page.setDefaultTimeout(10_000);
    const errors = [], mutations = [], browserRequests = [], captureRequests = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      assert.equal(url.origin, origin, "Fixture never calls a portal, provider or model.");
      if (url.pathname === "/api/agent/tools") return route.fulfill({ json: { tools: [tool], configured: true, connectionError: "" } });
      if (url.pathname === "/api/agent/chat/history") return route.fulfill({ json: { history: { revision, messages: [
        { id: 1, role: "user", text: "Read the current report", example: false, createdAt: "2026-12-12T08:00:00.000Z" },
        { id: 2, role: "assistant", text: "The current report is visible.", example: false, createdAt: "2026-12-12T08:00:10.000Z", routineCapture: verifiedCapture },
      ], pending: false, error: "", retryable: true } } });
      if (url.pathname === "/api/agent/routines/capture") { captureRequests.push(route.request().postDataJSON()); return route.fulfill({ json: { capture: verifiedCapture, sourceMessageId: 2, revision } }); }
      if (url.pathname === "/api/agent/routines") {
        if (method === "GET") return route.fulfill({ json: { routines: [] } });
        const body = route.request().postDataJSON(); mutations.push({ method, body });
        assert.equal(method, "POST", "Creating a draft never activates or runs a routine.");
        const { id, ...draft } = body.routine;
        return route.fulfill({ json: { routine: { ...draft, routineId: id, agentId, version: "1", isActive: false, nextRunAt: null, createdAt: "2026-12-08T00:00:00.000Z" } } });
      }
      if (url.pathname.startsWith("/api/agent/browser")) { browserRequests.push({ method, url: url.href }); return route.fulfill({ json: { browser: null } }); }
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: globalCss + componentCss });
      if (url.pathname === "/fonts/Manrope.ttf") return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve(root, "fonts/Manrope.ttf")) });
      if (url.pathname === "/fixture-avatar.svg") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" rx="20" fill="#9b4d35"/><text x="20" y="26" text-anchor="middle" font-family="sans-serif" font-size="20" fill="white">A</text></svg>' });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:Manrope;src:url('/fonts/Manrope.ttf')}body{margin:0;background:var(--background);color:var(--foreground);font-family:Manrope,sans-serif}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin + path, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: path === "/capture" ? "Make this a routine" : "Schedule routine", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule routine", exact: true });
    await dialog.waitFor();
    await dialog.getByRole("checkbox", { name: /Gmail/ }).waitFor();
    return { page, dialog, errors, mutations, browserRequests, captureRequests };
  }
  async function capture(fixture, width, theme) {
    await fixture.page.evaluate(() => document.fonts.ready);
    const file = resolve(evidence, `routine-dialog-${width}-${theme}.png`);
    await fixture.page.screenshot({ path: file });
    captures.push({ file, capturedAt: new Date().toISOString(), width, theme });
  }
  await t.test("verified result captures reopen the same reviewed inactive draft without executing the website", async () => {
    const f = await open("/capture", 390);
    const create = f.dialog.getByRole("button", { name: "Create routine", exact: true });
    assert.equal(await create.isDisabled(), true);
    assert.match(await f.dialog.innerText(), /Review this verified browser task/);
    assert.equal(await f.dialog.getByRole("textbox", { name: "Required confirmation text", exact: true }).inputValue(), "");
    assert.equal(await f.dialog.getByRole("textbox", { name: "Target website", exact: true }).inputValue(), verifiedCapture.websiteUrl);
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).inputValue(), "steel");
    assert.equal(await f.page.evaluate(() => window.routineFixture.draft.id), captureId);
    assert.deepEqual(f.captureRequests, [{ agentId, sourceMessageId: 2, expectedRevision: revision }]);
    assert.deepEqual(f.mutations, []);
    await capture(f, 390, "capture-light");
    await f.dialog.getByRole("button", { name: "Close", exact: true }).click();
    await f.dialog.waitFor({ state: "hidden" });
    await f.page.getByRole("button", { name: "Make this a routine", exact: true }).click();
    await f.dialog.waitFor();
    assert.equal(await f.page.evaluate(() => window.routineFixture.draft.id), captureId);
    assert.equal(f.captureRequests.length, 2);
    await f.dialog.getByRole("textbox", { name: "Required confirmation text", exact: true }).fill("Current report ready");
    assert.equal(await create.isEnabled(), true);
    await create.click();
    await f.dialog.getByRole("status").filter({ hasText: "Routine saved" }).waitFor();
    assert.equal(f.mutations.length, 1); assert.equal(f.mutations[0].body.routine.id, captureId);
    assert.equal(f.mutations[0].body.routine.schedule.frequency, "once");
    assert.equal(f.mutations[0].body.routine.schedule.timezone, "Asia/Kolkata");
    assert.match(await f.dialog.innerText(), /Saved and inactive/);
    assert.deepEqual(f.browserRequests.filter(request => request.method !== "GET"), []); assert.deepEqual(f.errors, []);
  });
  await t.test("opening and closing is immediate review with no save or browser action", async () => {
    const f = await open("/steel", 390);
    assert.equal(await f.dialog.getByRole("textbox", { name: "Routine name", exact: true }).inputValue(), "New website routine");
    assert.match(await f.dialog.getByRole("textbox", { name: "Instructions", exact: true }).inputValue(), /verified attendance/);
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).inputValue(), "steel");
    assert.match(await f.dialog.innerText(), /inactive routine/);
    assert.equal(await f.page.getByRole("switch").count(), 0);
    assert.ok(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "The mobile dialog fits the viewport.");
    await capture(f, 390, "light");
    await f.dialog.getByRole("button", { name: "Close", exact: true }).click();
    await f.dialog.waitFor({ state: "hidden" });
    assert.deepEqual(f.mutations, []); assert.deepEqual(f.browserRequests.filter(request => request.method !== "GET"), []); assert.deepEqual(f.errors, []);
  });
  await t.test("required text is editable and blocks incomplete creation", async () => {
    const f = await open("/empty");
    const create = f.dialog.getByRole("button", { name: "Create routine", exact: true });
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("textbox", { name: "Goal", exact: true }).fill("Verify attendance.");
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("textbox", { name: "Instructions", exact: true }).fill("Open the portal and verify the attendance figures.");
    assert.equal(await create.isEnabled(), true);
    await f.dialog.getByRole("textbox", { name: "Routine name", exact: true }).fill(" ");
    assert.equal(await create.isDisabled(), true);
    assert.deepEqual(f.mutations, []); assert.deepEqual(f.errors, []);
  });
  await t.test("website binding fields create a reviewed inactive definition and survive other edits", async () => {
    const f = await open("/steel", 390);
    const create = f.dialog.getByRole("button", { name: "Create routine", exact: true });
    const binding = f.dialog.getByRole("checkbox", { name: "Bind to a website", exact: true });
    assert.equal(await binding.isChecked(), false);
    assert.equal(await f.dialog.getByRole("spinbutton", { name: "Time limit (seconds)", exact: true }).inputValue(), "300");
    await binding.check();
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("textbox", { name: "Target website", exact: true }).fill("https://portal.example.com/attendance");
    await f.dialog.getByRole("textbox", { name: "Authorized operation scope", exact: true }).fill("Read attendance and submit the reviewed report.");
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("textbox", { name: "Required confirmation text", exact: true }).fill("Report submitted");
    await f.dialog.getByRole("textbox", { name: "Exact confirmation URL (optional)", exact: true }).fill("https://portal.example.com/attendance/done");
    assert.equal(await create.isEnabled(), true);
    await f.dialog.getByRole("button", { name: "Add input", exact: true }).click();
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("textbox", { name: "Input 1 name", exact: true }).fill("report_date");
    await f.dialog.getByRole("combobox", { name: "Input 1 source", exact: true }).selectOption("scheduled_date");
    assert.equal(await f.dialog.getByRole("textbox", { name: "Input 1 fixed value", exact: true }).count(), 0);
    await f.dialog.getByRole("button", { name: "Add input", exact: true }).click();
    await f.dialog.getByRole("textbox", { name: "Input 2 name", exact: true }).fill("department");
    await f.dialog.getByRole("textbox", { name: "Input 2 fixed value", exact: true }).fill("Science");
    const expected = {
      websiteUrl: "https://portal.example.com/attendance", scope: "Read attendance and submit the reviewed report.",
      confirmation: { text: "Report submitted", url: "https://portal.example.com/attendance/done" },
      inputs: [{ name: "report_date", source: "scheduled_date" }, { name: "department", source: "fixed", value: "Science" }],
    };
    assert.deepEqual(await f.page.evaluate(() => window.routineFixture.draft.browser.binding), expected);
    await f.dialog.getByRole("textbox", { name: "Authorized operation scope", exact: true }).scrollIntoViewIfNeeded();
    await capture(f, 390, "binding-light");
    await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).selectOption("playwright");
    await f.dialog.getByRole("spinbutton", { name: "Time limit (seconds)", exact: true }).fill("900");
    await f.dialog.getByText("Schedule options", { exact: true }).click();
    await f.dialog.getByRole("combobox", { name: "Repeat", exact: true }).selectOption("daily");
    const workflow = f.dialog.getByRole("combobox", { name: "Workflow", exact: true });
    await workflow.selectOption("tools"); await workflow.selectOption("browser");
    assert.deepEqual(await f.page.evaluate(() => window.routineFixture.draft.browser.binding), expected);
    assert.equal(await create.isEnabled(), true);
    assert.ok(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Binding fields fit the mobile viewport.");
    assert.deepEqual(f.mutations, []);
    await create.click();
    await f.dialog.getByRole("status").filter({ hasText: "Routine saved" }).waitFor();
    assert.deepEqual(f.mutations[0].body.routine.browser, { provider: "playwright", maxActions: 28, timeoutSeconds: 900, binding: expected });
    assert.match(await f.dialog.innerText(), /Saved and inactive/);
    assert.match(await f.dialog.innerText(), /Report submitted/);
    assert.match(await f.dialog.innerText(), /https:\/\/portal.example.com\/attendance/);
    assert.deepEqual(f.browserRequests.filter(request => request.method !== "GET"), []); assert.deepEqual(f.errors, []);
  });
  await t.test("invalid or incomplete bindings block saving and opting out preserves legacy browser work", async () => {
    const f = await open("/bound");
    const create = f.dialog.getByRole("button", { name: "Create routine", exact: true });
    const original = await f.page.evaluate(() => window.routineFixture.draft.browser.binding);
    assert.equal(await create.isEnabled(), true);
    await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).selectOption("playwright");
    assert.deepEqual(await f.page.evaluate(() => window.routineFixture.draft.browser.binding), original);
    assert.equal(await f.dialog.getByRole("spinbutton", { name: "Time limit (seconds)", exact: true }).inputValue(), "180");
    const target = f.dialog.getByRole("textbox", { name: "Target website", exact: true });
    await target.fill("https://user:secret@portal.example.com");
    assert.equal(await create.isDisabled(), true);
    assert.match(await f.dialog.getByRole("alert").innerText(), /Target website/);
    await target.fill(original.websiteUrl);
    const confirmation = f.dialog.getByRole("textbox", { name: "Required confirmation text", exact: true });
    await confirmation.fill(" "); assert.equal(await create.isDisabled(), true);
    await confirmation.fill("Report submitted");
    await f.dialog.getByRole("button", { name: "Add input", exact: true }).click();
    await f.dialog.getByRole("textbox", { name: "Input 2 name", exact: true }).fill("report_date");
    await f.dialog.getByRole("textbox", { name: "Input 2 fixed value", exact: true }).fill("2026-12-11");
    assert.equal(await create.isDisabled(), true, "Duplicate input names cannot be saved.");
    await f.dialog.getByRole("textbox", { name: "Input 2 name", exact: true }).fill("department");
    await f.dialog.getByRole("textbox", { name: "Input 2 fixed value", exact: true }).fill("");
    assert.equal(await create.isDisabled(), true, "Fixed inputs require a value.");
    await f.dialog.getByRole("button", { name: "Remove input 2", exact: true }).click();
    assert.equal(await create.isEnabled(), true);
    for (let index = 1; index < 16; index++) await f.dialog.getByRole("button", { name: "Add input", exact: true }).click();
    assert.equal(await f.dialog.getByRole("button", { name: "Add input", exact: true }).isDisabled(), true);
    assert.equal((await f.page.evaluate(() => window.routineFixture.draft.browser.binding.inputs)).length, 16);
    assert.equal(await create.isDisabled(), true);
    await f.dialog.getByRole("checkbox", { name: "Bind to a website", exact: true }).uncheck();
    assert.equal(await f.dialog.getByRole("textbox", { name: "Target website", exact: true }).count(), 0);
    assert.equal(await create.isEnabled(), true);
    assert.deepEqual(f.mutations, []);
    await create.click();
    await f.dialog.getByRole("status").filter({ hasText: "Routine saved" }).waitFor();
    assert.deepEqual(f.mutations[0].body.routine.browser, { provider: "playwright", maxActions: 28, timeoutSeconds: 180 });
    assert.deepEqual(f.errors, []);
  });
  await t.test("browser method, schedule and optional connected tools survive workflow changes and explicit saving", async () => {
    const f = await open("/playwright", 1100, true);
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).inputValue(), "playwright");
    await capture(f, 1100, "dark");
    await f.dialog.getByRole("textbox", { name: "Routine name", exact: true }).fill("Attendance and email");
    await f.dialog.getByRole("textbox", { name: "Goal", exact: true }).fill("Verify attendance and deliver the current report.");
    await f.dialog.getByRole("textbox", { name: "Instructions", exact: true }).fill("Open the portal, verify attendance and send the report with Gmail.");
    await f.dialog.getByRole("checkbox", { name: /Gmail/ }).check();
    await f.dialog.getByText("Schedule options", { exact: true }).click();
    await f.dialog.getByRole("combobox", { name: "Repeat", exact: true }).selectOption("daily");
    await f.dialog.locator('input[type="time"]').fill("11:35");
    await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).selectOption("steel");
    await f.dialog.getByRole("spinbutton", { name: "Maximum planning/actions", exact: true }).fill("40");
    await f.dialog.getByRole("spinbutton", { name: "Time limit (seconds)", exact: true }).fill("300");
    const workflow = f.dialog.getByRole("combobox", { name: "Workflow", exact: true });
    await workflow.selectOption("tools");
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).count(), 0);
    assert.match(await f.dialog.innerText(), /Daily/);
    assert.match(await f.dialog.innerText(), /11:35/);
    await workflow.selectOption("browser");
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).inputValue(), "steel");
    assert.equal(await f.dialog.getByRole("spinbutton", { name: "Maximum planning/actions", exact: true }).inputValue(), "40");
    assert.equal(await f.dialog.getByRole("spinbutton", { name: "Time limit (seconds)", exact: true }).inputValue(), "300");
    assert.equal(await f.dialog.getByRole("checkbox", { name: /Gmail/ }).isChecked(), true);
    assert.deepEqual(f.mutations, []);
    await f.dialog.getByRole("button", { name: "Create routine", exact: true }).click();
    await f.dialog.getByRole("status").filter({ hasText: "Routine saved" }).waitFor();
    assert.equal(f.mutations.length, 1);
    assert.equal(f.mutations[0].body.agentId, agentId);
    const saved = f.mutations[0].body.routine;
    assert.equal(saved.name, "Attendance and email");
    assert.equal(saved.goal, "Verify attendance and deliver the current report.");
    assert.equal(saved.instructions, "Open the portal, verify attendance and send the report with Gmail.");
    assert.deepEqual(saved.browser, { provider: "steel", maxActions: 40, timeoutSeconds: 300 });
    assert.equal(saved.schedule.frequency, "daily"); assert.equal(saved.schedule.time, "11:35");
    assert.equal(saved.tools[0].slug, "gmail"); assert.match(await f.dialog.innerText(), /Saved and inactive/);
    assert.equal(await f.dialog.getByRole("textbox", { name: "Routine name", exact: true }).isDisabled(), true);
    assert.deepEqual(f.browserRequests.filter(request => request.method !== "GET"), []); assert.deepEqual(f.errors, []);
  });
  await t.test("tools-only drafts save without a browser and paused conversations can resume", async () => {
    const f = await open("/tools");
    assert.equal(await f.dialog.getByRole("combobox", { name: "Workflow", exact: true }).inputValue(), "tools");
    assert.equal(await f.dialog.getByRole("combobox", { name: "Browser method", exact: true }).count(), 0);
    await f.dialog.getByRole("checkbox", { name: /Gmail/ }).check();
    await f.dialog.getByRole("button", { name: "Create routine", exact: true }).click();
    await f.dialog.getByRole("status").filter({ hasText: "Routine saved" }).waitFor();
    assert.equal(f.mutations.length, 1); assert.equal(Object.hasOwn(f.mutations[0].body.routine, "browser"), false);
    assert.deepEqual(f.browserRequests.filter(request => request.method !== "GET"), []); assert.deepEqual(f.errors, []);
    const paused = await open("/paused");
    await paused.dialog.getByRole("button", { name: "Close", exact: true }).click();
    await paused.page.getByRole("button", { name: "Resume chat", exact: true }).click();
    assert.equal(await paused.page.getByRole("button", { name: "Resume chat", exact: true }).count(), 0);
    assert.equal(await paused.page.evaluate(() => window.routineFixture.active), true);
    assert.deepEqual(paused.mutations, []); assert.deepEqual(paused.errors, []);
  });
  await writeFile(resolve(evidence, "report.json"), JSON.stringify({
    scope: "Actual ChatHeader and AgentRoutineComposerDialog with current CSS, real hooks/controllers and controlled local API responses. No live portal, model, browser session creation, routine activation or execution.",
    checks: ["Verified result capture restores through saved chat history", "Capture reads only owned source/revision", "Repeated capture keeps proposal ID", "Blank confirmation blocks captured draft save", "Immediate editable draft and close without mutation", "Required field validation", "Explicit Steel/Playwright choice", "Reviewed website/scope/confirmation/inputs", "Incomplete and invalid bindings block save", "Duplicate names and missing fixed values block save", "Bounded input rows", "Binding retention across provider/schedule/workflow edits", "Schedule/provider/limits/tool retention across workflow changes", "Explicit inactive save", "Legacy browser save omits binding", "Tools-only save omits browser", "Paused chat recovery", "No page errors", "Mobile viewport fit"], captures,
  }, null, 2) + "\n");
});
