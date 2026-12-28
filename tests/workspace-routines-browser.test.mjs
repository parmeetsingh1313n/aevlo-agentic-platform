import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";

test("workspace routines filter, fit their viewport and present loading and recovery states", { timeout: 120_000 }, async t => {
  const root = process.cwd(), origin = "https://workspace-routines.test";
  const evidence = resolve(root, "output/playwright/workspace-routines-redesign");
  await mkdir(evidence, { recursive: true });
  const entries = Array.from({ length: 4 }, (_, index) => ({
    routineId: `routine-${index}`, agentId: index % 2 ? "research-agent" : "attendance-agent",
    name: ["Morning attendance check", "Weekly research report", "Attendance and mentor email", "Monthly research digest"][index],
    goal: index % 2 ? "Review new research and prepare a useful report." : "Fetch current attendance and report changes in the student portal.",
    agentName: index % 2 ? "Research assistant" : "GLA attendance", agentImage: "/avatar.svg",
    schedule: { frequency: "weekly", startDate: "2026-12-09", time: "09:00", timezone: "Asia/Kolkata", days: [1, 5], monthDay: null },
    isActive: index < 2, nextRunAt: index < 2 ? "2026-12-11T03:30:00.000Z" : null,
    browserProvider: index % 2 ? null : "steel", toolCount: index % 2 ? 2 : 1,
  }));
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "workspace-routines-fixture.tsx", contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { WorkspaceRoutines, WorkspaceRoutinesSkeleton, WorkspaceRoutineLoadError } from "./components/custom/workspace/workspace-routines";
      window.refreshes = 0;
      const router = {back(){},forward(){},refresh(){window.refreshes++;},push(){},replace(){},prefetch:async()=>{}};
      function Fixture() {
        const [loading,setLoading] = useState(location.pathname === "/loading");
        const routines = location.pathname === "/empty" ? [] : ${JSON.stringify(entries)};
        return <main className="px-5 py-7 sm:px-9 lg:px-14"><h1 className="font-heading text-3xl font-semibold">Your workspace</h1>
          <p className="mt-3 text-sm text-muted-foreground">2 agents, with all your scheduled work in one place.</p>
          {location.pathname === "/error" ? <WorkspaceRoutineLoadError /> : loading ? <><WorkspaceRoutinesSkeleton /><button type="button" onClick={()=>setLoading(false)}>Finish loading</button></> : <WorkspaceRoutines routines={routines} />}
        </main>;
      }
      createRoot(document.getElementById("fixture")).render(<AppRouterContext.Provider value={router}><Fixture /></AppRouterContext.Provider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const componentCss = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const globals = (await postcss([tailwind({ base: root })]).process(await readFile(resolve(root, "app/globals.css"), "utf8"), { from: resolve(root, "app/globals.css") })).css;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const captures = [];
  async function open(path, width = 1280, dark = false, scope = t) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce", colorScheme: dark ? "dark" : "light" });
    scope.after(() => page.close());
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "The fixture must never call the real app, model, portal or database.");
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: globals + componentCss });
      if (url.pathname === "/font.ttf") return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve(root, "fonts/Manrope.ttf")) });
      if (url.pathname === "/avatar.svg") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#b45737"/></svg>' });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:Manrope;src:url('/font.ttf')}body{margin:0;font-family:Manrope,sans-serif;background:var(--background);color:var(--foreground)}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin + path);
    return { page, errors };
  }
  async function capture(page, name) {
    await page.evaluate(() => document.fonts.ready);
    const file = resolve(evidence, name + ".png");
    await page.screenshot({ path: file });
    captures.push({ file, capturedAt: new Date().toISOString() });
  }

  await t.test("all agents appear and status filtering stays local", async sub => {
    const { page, errors } = await open("/workspace", 1280, false, sub);
    const list = page.getByRole("list", { name: "Workspace routines", exact: true });
    await list.waitFor();
    const nextRun = page.getByRole("link", { name: /Open Morning attendance check in GLA attendance/ });
    assert.equal(await nextRun.getAttribute("href"), "/workspace/attendance-agent#routines");
    assert.match(await nextRun.innerText(), /11 Dec 2026, 09:00/);
    assert.equal(await list.getByRole("listitem").count(), 4);
    assert.equal(await list.getByText("GLA attendance", { exact: true }).count(), 2);
    assert.equal(await list.getByText("Research assistant", { exact: true }).count(), 2);
    assert.equal(await list.locator("a").first().getAttribute("href"), "/workspace/attendance-agent#routines");
    await capture(page, "desktop-light");
    await page.getByRole("button", { name: /^Active 2$/ }).click();
    assert.equal(await list.getByRole("listitem").count(), 2);
    await page.getByRole("button", { name: /^Inactive 2$/ }).click();
    assert.equal(await list.getByRole("listitem").count(), 2);
    assert.match(await list.innerText(), /Not scheduled/);
    await page.getByRole("button", { name: /^All 4$/ }).click();
    assert.equal(await list.getByRole("listitem").count(), 4);
    assert.deepEqual(errors, []);
  });
  await t.test("search matches routine, agent and goal text and composes with status filters", async sub => {
    const { page, errors } = await open("/workspace", 1280, false, sub);
    const list = page.getByRole("list", { name: "Workspace routines", exact: true });
    const search = page.getByRole("searchbox", { name: "Search routines" });
    await search.fill("GLA attendance");
    assert.equal(await list.getByRole("listitem").count(), 2, "Agent names are searchable.");
    await search.fill("current attendance");
    assert.equal(await list.getByRole("listitem").count(), 2, "Routine goals are searchable.");
    await page.getByRole("button", { name: /^Inactive 2$/ }).click();
    assert.equal(await list.getByRole("listitem").count(), 1, "Search and status filters apply together.");
    assert.match(await list.innerText(), /Attendance and mentor email/);
    await search.fill("not in this workspace");
    await page.getByRole("heading", { name: "No matching routines" }).waitFor();
    assert.equal(await list.count(), 0);
    await search.fill("");
    await page.getByRole("button", { name: /^All 4$/ }).click();
    assert.equal(await list.getByRole("listitem").count(), 4);
    assert.deepEqual(errors, []);
  });
  await t.test("cards remain usable in mobile and dark tablet layouts", async sub => {
    for (const [width, dark, columns] of [[390, false, 1], [900, true, 2]]) {
      const { page, errors } = await open("/workspace", width, dark, sub);
      const list = page.getByRole("list", { name: "Workspace routines", exact: true });
      await list.waitFor();
      assert.equal(await list.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length), columns);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "The page fits the viewport without horizontal scrolling.");
      const first = list.getByRole("link").first();
      await first.focus();
      assert.equal(await first.evaluate(element => element === document.activeElement), true);
      await capture(page, dark ? "tablet-dark" : "mobile-light");
      assert.deepEqual(errors, []);
    }
  });
  await t.test("skeletons are replaced after loading and empty and error states remain separate", async sub => {
    const { page, errors } = await open("/loading", 1280, false, sub);
    const loading = page.getByRole("status", { name: "Loading routines", exact: true });
    await loading.waitFor();
    assert.equal(await loading.locator('[data-routine-skeleton="true"]').count(), 6);
    await page.getByRole("button", { name: "Finish loading", exact: true }).click();
    await loading.waitFor({ state: "hidden" });
    await page.getByRole("list", { name: "Workspace routines", exact: true }).waitFor();
    assert.deepEqual(errors, []);
    const empty = await open("/empty", 390, false, sub);
    await empty.page.getByRole("heading", { name: "No routines yet", exact: true }).waitFor();
    assert.equal(await empty.page.getByRole("list", { name: "Workspace routines", exact: true }).count(), 0);
    const error = await open("/error", 390, false, sub);
    await error.page.getByRole("alert").waitFor();
    await error.page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal(await error.page.evaluate(() => window.refreshes), 1);
    assert.equal(await error.page.getByRole("heading", { name: "No routines yet", exact: true }).count(), 0);
    assert.deepEqual(empty.errors, []); assert.deepEqual(error.errors, []);
  });
  await writeFile(resolve(evidence, "observations.json"), JSON.stringify({ captures, fixture: "Isolated routine display fixtures; no real user data.", observations: [
    "Desktop light: next scheduled work is promoted above the routine list, with a direct link to its agent schedule.",
    "Routine search matches saved routine names, agent names and goals, and composes with active status filters.",
    "Mobile light: next scheduled work stacks into one column and the routine list remains usable without horizontal overflow.",
    "Tablet dark: two routine columns preserve the app's existing dark tokens.",
  ] }, null, 2));
});
