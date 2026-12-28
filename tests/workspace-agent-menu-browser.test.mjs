import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const origin = "https://workspace-agent-menu.test";
const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const saved = { id: 1, agentId: firstId, name: "GLA attendance", description: "Fetch attendance and send a verified report.",
  agentImage: "https://api.dicebear.com/10.x/gaze/svg?tags=animation&seed=attendance", createdAt: "2026-12-09T00:00:00.000Z", userEmail: "owner@example.test", version: "12" };
const agents = [saved, { ...saved, id: 2, agentId: secondId, name: "Inbox assistant", agentImage: "https://api.dicebear.com/10.x/gaze/svg?tags=animation&seed=inbox" }];
const avatar = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#777"/></svg>';

test("workspace sidebar agent menus rename and delete safely in a real browser", { timeout: 120_000 }, async t => {
  const root = process.cwd();
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process={env:{NODE_ENV:'development'}};" },
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import {PathnameContext} from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
      import {AgentList} from "./components/custom/workspace/agent-list";
      window.fixturePushes=[];window.fixtureReplaces=[];window.fixtureRefreshes=0;window.fixtureNavigations=0;
      const router={back(){},forward(){},refresh(){window.fixtureRefreshes++},replace(path){window.fixtureReplaces.push(path)},prefetch:async()=>{},push(path){window.fixturePushes.push(path)}};
      const active=location.pathname.includes("active")?"${firstId}":undefined;
      createRoot(document.getElementById("fixture")).render(<AppRouterContext.Provider value={router}><PathnameContext.Provider value={active?"/workspace/${firstId}":"/workspace"}>
        <aside aria-label="Workspace navigation" style={{width:280}}><AgentList agents={${JSON.stringify(agents)}} activeAgentId={active} onNavigate={()=>window.fixtureNavigations++}/></aside>
      </PathnameContext.Provider></AppRouterContext.Provider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const globalCss = (await postcss([tailwind({ base: root })]).process(await readFile("app/globals.css", "utf8"), { from: resolve("app/globals.css") })).css;
  const css = globalCss + (bundle.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  async function fixture(options = {}, scope = t) {
    const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
    scope.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [], reads = [], mutations = [];
    page.on("pageerror", error => errors.push(error.message));
    let releaseRead, releaseWrite;
    const readReleased = new Promise(resolve => { releaseRead = resolve; });
    const writeReleased = new Promise(resolve => { releaseWrite = resolve; });
    scope.after(() => { releaseRead(); releaseWrite(); });
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.hostname === "api.dicebear.com") return route.fulfill({ contentType: "image/svg+xml", body: avatar });
      assert.equal(url.origin, origin, "Fixture must never contact the app, model or provider.");
      if (url.pathname === "/api/agent") {
        if (method === "GET") {
          reads.push(url.searchParams.get("agentId"));
          assert.equal(url.searchParams.get("agentId"), firstId);
          if (options.deferRead) await readReleased;
          return route.fulfill({ json: saved });
        }
        const body = route.request().postDataJSON();
        mutations.push({ method, body });
        assert.ok(["PUT", "DELETE"].includes(method), `Unexpected mutation ${method}`);
        if (options.deferWrite) await writeReleased;
        if (options.failWrite) return route.fulfill({ status: 409, json: { error: options.failWrite } });
        return method === "PUT"
          ? route.fulfill({ json: { agent: { ...saved, name: body.name, version: "13" } } })
          : route.fulfill({ json: { deleted: true, agentId: body.agentId } });
      }
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: css });
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>' });
    });
    await page.goto(origin + (options.active ? "/active" : "/workspace"));
    await page.getByRole("button", { name: `Actions for ${saved.name}`, exact: true }).waitFor();
    return { page, errors, reads, mutations, releaseRead, releaseWrite };
  }

  async function openAction(page, label) {
    await page.getByRole("button", { name: `Actions for ${saved.name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  }

  await t.test("opening menu and cancelling either action never navigates or mutates", async sub => {
    const f = await fixture({}, sub);
    await f.page.getByRole("button", { name: `Actions for ${saved.name}`, exact: true }).press("Enter");
    await f.page.getByRole("menuitem", { name: "Rename agent", exact: true }).press("Enter");
    await f.page.getByRole("textbox", { name: "Agent name", exact: true }).waitFor();
    await f.page.getByRole("button", { name: "Cancel", exact: true }).click();
    await openAction(f.page, "Delete agent");
    await f.page.getByRole("alertdialog").waitFor();
    assert.match(await f.page.getByRole("alertdialog").innerText(), /routines.*(?:removed|delete)|(?:removed|delete).*routines/i);
    await f.page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.deepEqual(f.mutations, []);
    assert.deepEqual(await f.page.evaluate(() => [window.fixturePushes, window.fixtureReplaces, window.fixtureNavigations]), [[], [], 0]);
    assert.deepEqual(f.errors, []);
  });

  await t.test("rename waits for saved details and permits cancelling the read", async sub => {
    const f = await fixture({ deferRead: true }, sub);
    await openAction(f.page, "Rename agent");
    const input = f.page.getByRole("textbox", { name: "Agent name", exact: true });
    assert.equal(await input.isDisabled(), true);
    assert.equal(await f.page.getByRole("button", { name: "Save name", exact: true }).isDisabled(), true);
    await f.page.getByRole("button", { name: "Cancel", exact: true }).click();
    f.releaseRead();
    await f.page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.deepEqual(f.mutations, []);
    assert.deepEqual(f.errors, []);
  });

  await t.test("blank name validation preserves the agent without a request", async sub => {
    const f = await fixture({}, sub);
    await openAction(f.page, "Rename agent");
    const input = f.page.getByRole("textbox", { name: "Agent name", exact: true });
    await input.fill("   ");
    const save = f.page.getByRole("button", { name: "Save name", exact: true });
    if (!(await save.isDisabled())) await save.click();
    assert.deepEqual(f.mutations, []);
    assert.equal(await input.inputValue(), "   ");
    assert.equal(await f.page.getByRole("link", { name: saved.name, exact: true, includeHidden: true }).count(), 1);
    assert.deepEqual(f.errors, []);
  });

  await t.test("rename blocks duplicate submissions, preserves the profile and updates sidebar immediately", async sub => {
    const f = await fixture({ deferWrite: true }, sub);
    await openAction(f.page, "Rename agent");
    const input = f.page.getByRole("textbox", { name: "Agent name", exact: true });
    await input.fill("  GLA reports  ");
    await f.page.getByRole("button", { name: "Save name", exact: true }).evaluate(element => { element.click(); element.click(); });
    await f.page.getByRole("button", { name: /Saving/ }).waitFor();
    assert.equal(await input.isDisabled(), true);
    assert.equal(f.mutations.length, 1);
    assert.deepEqual(f.mutations[0], { method: "PUT", body: { agentId: firstId, name: "GLA reports", description: saved.description,
      agentImage: saved.agentImage, expectedVersion: "12", expected: { name: saved.name, description: saved.description, agentImage: saved.agentImage } } });
    f.releaseWrite();
    await f.page.getByRole("link", { name: "GLA reports", exact: true }).waitFor();
    assert.equal(await f.page.getByRole("link", { name: "Inbox assistant", exact: true }).count(), 1);
    assert.equal(await f.page.evaluate(() => window.fixtureRefreshes), 1);
    assert.deepEqual(await f.page.evaluate(() => [window.fixturePushes, window.fixtureReplaces]), [[], []]);
    assert.deepEqual(f.errors, []);
  });

  await t.test("a stale rename keeps the typed name and allows reloading the baseline", async sub => {
    const f = await fixture({ failWrite: "This agent changed in another session. Reload its saved details before saving again." }, sub);
    await openAction(f.page, "Rename agent");
    const input = f.page.getByRole("textbox", { name: "Agent name", exact: true });
    await input.fill("GLA new name");
    await f.page.getByRole("button", { name: "Save name", exact: true }).click();
    await f.page.getByRole("alert").waitFor();
    assert.match(await f.page.getByRole("alert").innerText(), /changed in another session/);
    assert.equal(await input.inputValue(), "GLA new name");
    await f.page.getByRole("button", { name: "Reload saved details", exact: true }).click();
    await input.waitFor();
    await f.page.waitForFunction(() => !document.getElementById("sidebar-agent-name")?.disabled);
    assert.equal(await input.inputValue(), "GLA new name");
    assert.equal(f.reads.length, 2);
    assert.equal(await f.page.getByRole("link", { name: saved.name, exact: true, includeHidden: true }).count(), 1);
    assert.equal(await f.page.evaluate(() => window.fixtureRefreshes), 0);
    assert.deepEqual(f.errors, []);
  });

  await t.test("confirmed active-agent deletion removes its row and returns to workspace", async sub => {
    const f = await fixture({ active: true, deferWrite: true }, sub);
    await openAction(f.page, "Delete agent");
    await f.page.getByRole("button", { name: "Delete agent", exact: true }).evaluate(element => { element.click(); element.click(); });
    await f.page.getByRole("button", { name: /Deleting/ }).waitFor();
    assert.equal(f.mutations.length, 1);
    assert.deepEqual(f.mutations[0], { method: "DELETE", body: { agentId: firstId } });
    // The open alert dialog hides the entire sidebar from role queries.
    // Confirm the row exists until the server acknowledges the deletion.
    const activeLink = f.page.locator(`a[href="/workspace/${firstId}"]`);
    assert.equal(await activeLink.count(), 1);
    f.releaseWrite();
    await activeLink.waitFor({ state: "detached" });
    await f.page.getByRole("link", { name: "Inbox assistant", exact: true }).waitFor();
    assert.equal(await f.page.getByRole("link", { name: "Inbox assistant", exact: true }).count(), 1);
    assert.deepEqual(await f.page.evaluate(() => window.fixtureReplaces), ["/workspace"]);
    assert.equal(await f.page.evaluate(() => window.fixtureRefreshes), 1);
    assert.deepEqual(f.errors, []);
  });

  await t.test("failed deletion retains the row and its recovery message", async sub => {
    const f = await fixture({ failWrite: "Stop this browser task before deleting the agent." }, sub);
    await openAction(f.page, "Delete agent");
    await f.page.getByRole("button", { name: "Delete agent", exact: true }).click();
    await f.page.getByRole("alert").waitFor();
    assert.match(await f.page.getByRole("alert").innerText(), /Stop this browser task/);
    assert.equal(await f.page.getByRole("link", { name: saved.name, exact: true, includeHidden: true }).count(), 1);
    assert.deepEqual(await f.page.evaluate(() => [window.fixturePushes, window.fixtureReplaces, window.fixtureRefreshes]), [[], [], 0]);
    assert.deepEqual(f.errors, []);
  });
});

test("routine links select Schedule while ordinary configuration tab changes remain usable", { timeout: 120_000 }, async t => {
  const root = process.cwd();
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process={env:{NODE_ENV:'development'}};" },
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import {SessionProvider} from "next-auth/react";
      import {AgentConfigProvider} from "./context/agent-config-context";
      import {ConfigurationTabs} from "./components/custom/agent-space/configuration-tabs";
      const router={back(){},forward(){},refresh(){},replace(){},prefetch:async()=>{},push(){}};
      const session={user:{email:"owner@example.test"},expires:"2035-01-01T00:00:00.000Z"};
      createRoot(document.getElementById("fixture")).render(<AppRouterContext.Provider value={router}><SessionProvider session={session} refetchOnWindowFocus={false}>
        <AgentConfigProvider agent={${JSON.stringify(saved)}}><ConfigurationTabs prefix="fixture" active={true} onToggle={()=>{}}/></AgentConfigProvider>
      </SessionProvider></AppRouterContext.Provider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const globalCss = (await postcss([tailwind({ base: root })]).process(await readFile("app/globals.css", "utf8"), { from: resolve("app/globals.css") })).css;
  const css = globalCss + (bundle.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const initialHash of ["#routines", ""]) {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 800, height: 900 } });
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    const errors = [], apiRequests = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "Routine tab fixture must not contact real services.");
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: css });
      if (url.pathname.startsWith("/api/")) { apiRequests.push(url.pathname); return route.fulfill({ json: { error: "Unexpected fixture API request" }, status: 500 }); }
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="fixture" style="max-width:390px;padding:20px"></div><script src="/fixture.js"></script></body></html>' });
    });
    await page.goto(origin + "/tabs" + initialHash);
    const schedule = page.getByRole("tab", { name: "Schedule", exact: true });
    const general = page.getByRole("tab", { name: "General", exact: true });
    if (initialHash) {
      await page.getByRole("heading", { name: "Recurring work", exact: true }).waitFor();
      assert.equal(await schedule.getAttribute("aria-selected"), "true");
    } else {
      await page.getByRole("textbox", { name: "Instructions / Description", exact: true }).waitFor();
      assert.equal(await general.getAttribute("aria-selected"), "true");
      await page.evaluate(() => { location.hash = "routines"; });
      await page.getByRole("heading", { name: "Recurring work", exact: true }).waitFor();
      assert.equal(await schedule.getAttribute("aria-selected"), "true");
    }
    await general.click();
    await page.getByRole("textbox", { name: "Instructions / Description", exact: true }).waitFor();
    assert.equal(await general.getAttribute("aria-selected"), "true");
    await schedule.click();
    await page.getByRole("heading", { name: "Recurring work", exact: true }).waitFor();
    assert.equal(await schedule.getAttribute("aria-selected"), "true");
    assert.deepEqual(apiRequests, [], "No-agent fixture must not dispatch routines or require integrations.");
    assert.deepEqual(errors, []);
  }
});
