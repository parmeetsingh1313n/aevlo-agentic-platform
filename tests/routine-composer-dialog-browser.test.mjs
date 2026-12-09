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
  const tool = { slug: "gmail", name: "Gmail", description: "Deliver the reviewed report.", category: "Communication", isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE" };
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "routine-dialog-fixture.tsx", contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { SessionProvider } from "next-auth/react";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { BrowserProvider } from "./components/custom/agent-space/browser-provider";
      import { ChatHeader } from "./components/custom/agent-space/chat-header";
      import { AgentRoutineComposerDialog } from "./components/custom/agent-space/agent-routine-composer-dialog";
      import { createManualRoutineDraft } from "./lib/routine-draft";
      const router = {back(){},forward(){},refresh(){},push(){},replace(){},prefetch:async()=>{}};
      const session = {user:{email:"owner@example.test"},expires:"2035-01-01T00:00:00.000Z"};
      function Fixture() {
        const [draft, setDraft] = useState(null);
        const [active, setActive] = useState(location.pathname !== "/paused");
        const open = () => setDraft(createManualRoutineDraft({
          text: location.pathname === "/empty" ? "" : "Check the student portal and deliver the verified attendance report.",
          provider: location.pathname === "/tools" ? undefined : location.pathname === "/playwright" ? "playwright" : "steel",
          timezone: "Asia/Kolkata", now: new Date("2034-01-01T00:00:00.000Z"), id: "11111111-1111-4111-8111-111111111111",
        }));
        window.routineFixture = {draft,active};
        return <><ChatHeader agent={{name:"Attendance assistant",description:"",agentImage:"/fixture-avatar.svg",tools:[]}} dirty={false} active={active}
          onToggle={()=>setActive(!active)} onSchedule={open} onClear={()=>{}} onConfigure={()=>{}} />
          <AgentRoutineComposerDialog agentId="${agentId}" draft={draft} onDraftChange={setDraft} onOpenChange={value=>{if(!value)setDraft(null)}} />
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
    const errors = [], mutations = [], browserRequests = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      assert.equal(url.origin, origin, "Fixture never calls a portal, provider or model.");
      if (url.pathname === "/api/agent/tools") return route.fulfill({ json: { tools: [tool], configured: true, connectionError: "" } });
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
    await page.getByRole("button", { name: "Schedule routine", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule routine", exact: true });
    await dialog.waitFor();
    await dialog.getByRole("checkbox", { name: /Gmail/ }).waitFor();
    return { page, dialog, errors, mutations, browserRequests };
  }
  async function capture(fixture, width, theme) {
    await fixture.page.evaluate(() => document.fonts.ready);
    const file = resolve(evidence, `routine-dialog-${width}-${theme}.png`);
    await fixture.page.screenshot({ path: file });
    captures.push({ file, capturedAt: new Date().toISOString(), width, theme });
  }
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
    checks: ["Immediate editable draft and close without mutation", "Required field validation", "Explicit Steel/Playwright choice", "Schedule/provider/limits/tool retention across workflow changes", "Explicit inactive save", "Tools-only save omits browser", "Paused chat recovery", "No page errors", "Mobile viewport fit"], captures,
  }, null, 2) + "\n");
});
