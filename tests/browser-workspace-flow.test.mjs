import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import sharp from "sharp";

test("workspace opens a live browser, sends commands, minimizes and folds the ended session into a saved summary", {
  timeout: 120000, skip: process.env.AEVLO_BROWSER_PANEL_TEST !== "1",
}, async t => {
  const root = process.cwd();
  const agentId = randomUUID();
  let sessionId = "local-" + randomUUID();
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife",
    loader: { ".css": "local-css" }, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: "var process = {env:{NODE_ENV:'production'}};" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "workspace-fixture.tsx", contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {SessionProvider} from "next-auth/react";
      import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import {PathnameContext} from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
      import {WorkspaceShell} from "./components/custom/workspace/workspace-shell";
      import {AgentSpace} from "./components/custom/agent-space/agent-space";
      const router = { back(){}, forward(){}, push(){}, refresh(){}, replace(){}, prefetch:async()=>{} };
      const agent = {agentId:"${agentId}",name:"Research assistant",description:"Find reliable sources and help me compare options.",agentImage:"/avatar.svg",createdAt:new Date().toISOString()};
      createRoot(document.getElementById("root")).render(
        <AppRouterContext.Provider value={router}><PathnameContext.Provider value={location.pathname}>
          <SessionProvider session={{user:{name:"Mina",email:"mina@example.test"},expires:"2099-01-01"}} refetchOnWindowFocus={false}>
            <WorkspaceShell agents={[agent]}><AgentSpace agent={agent} /></WorkspaceShell>
          </SessionProvider>
        </PathnameContext.Provider></AppRouterContext.Provider>);
    ` } });
  const globalPath = resolve(root, "app/globals.css");
  const global = await postcss([tailwind()]).process(await readFile(globalPath, "utf8"), { from: globalPath });
  const css = global.css + bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const screenshot = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="#f6f4ef"/><text x="120" y="190" font-size="54">Market report</text><text x="120" y="280" font-size="32">January 2026</text></svg>')).jpeg().toBuffer();
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, timezoneId: "Australia/Sydney" });
  const history = { messages: [], revision: randomUUID(), error: "", pending: false, retryable: true };
  const errors = [], summaries = [], commands = [];
  const answer = "## Market report 📈\n\n**January** had the largest increase. I found two sources.\n\n| Month | Growth |\n| --- | ---: |\n| January | 8% |\n| February | 6% |\n\n> [!TIP]\n> Compare the same period last year before drawing a conclusion.";
  let active = false, frames = 0, startedAt = null, summaryReads = 0, cancellations = 0;
  let resumeTask, conflict = true;
  const appendix = Array.from({length: 18}, (_, index) =>
    `**Observation ${index + 1}.** The same month was compared across the two reports.`).join("\n\n");
  const now = () => new Date().toISOString();
  const capture = async name => {
    if (process.env.AEVLO_WORKSPACE_REVIEW !== "1") return;
    const dir = resolve(root, ".impeccable/live-workspace-1227");
    await mkdir(dir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(650);
    await page.screenshot({ path: resolve(dir, name + ".png") });
  };
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    assert.equal(url.origin, "https://workspace.test");
    if (path === "/fixture.css") return route.fulfill({contentType:"text/css",body:css});
    if (path === "/fixture.js") return route.fulfill({contentType:"text/javascript",body:js});
    if (path === "/avatar.svg") return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60"><circle cx="30" cy="30" r="27" fill="#f9a279"/><path d="M18 27v6m24-6v6" stroke="#232126" stroke-width="4" stroke-linecap="round"/></svg>'});
    if (["/Manrope.ttf","/BricolageGrotesque.ttf","/IBMPlexMono-Regular.ttf"].includes(path))
      return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve(root, "fonts", path.slice(1))) });
    if (path.startsWith("/workspace/")) return route.fulfill({contentType:"text/html",body:`<!doctype html><html><head>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/fixture.css"><style>
      @font-face{font-family:Manrope;src:url(/Manrope.ttf);font-weight:200 800}
      @font-face{font-family:Bricolage;src:url(/BricolageGrotesque.ttf);font-weight:200 800}
      @font-face{font-family:Plex;src:url(/IBMPlexMono-Regular.ttf)}
      :root{--font-manrope:Manrope;--font-bricolage:Bricolage;--font-ibm-plex-mono:Plex}
      </style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`});
    const body = request.method() === "GET" ? null : request.postDataJSON();
    if (path === "/api/agent/browser/summaries") {
      // A local window can close before its last task has released the lease.
      if (summaries.length && ++summaryReads === 1) return route.fulfill({json:{summaries:[]}});
      return route.fulfill({json:{summaries}});
    }
    if (path === "/api/agent/browser/preview") {
      frames++;
      return route.fulfill({contentType:"image/jpeg",body:screenshot});
    }
    if (path === "/api/agent/browser") {
      const provider = body?.provider ?? url.searchParams.get("provider");
      if (request.method() === "PATCH") {
        assert.deepEqual(body,{agentId, provider:"playwright", action:"close", expectedSessionId:sessionId});
        active = false;
        summaries.push({id:randomUUID(),provider,sessionId,browserName:"Local Playwright",startedAt,closedAt:now(),
          closeReason:"closed",summary:"Reviewed the market report and confirmed January grew 8% and February grew 6%."});
      }
      const running = active && provider === "playwright";
      return route.fulfill({ json:{browser:{provider, status:running?"running":"stopped", sessionId:running?sessionId:null, viewerUrl:null,
        startedAt, lastActivityAt:startedAt, idleTimeoutSeconds:600, capabilities:["browser"], message:running?"Local browser running.":"Browser stopped.",
        ...(!running && summaries.length && provider === "playwright" ? {closedSessionId:sessionId,closeReason:"closed"} : {})}}});
    }
    if (path === "/api/agent/chat/history") return route.fulfill({json:{history}});
    if (path === "/api/agent/chat") {
      if (body.cancelRequestId) {
        cancellations++;
        assert.equal(body.cancelRequestId, commands.at(-1).requestId);
        history.error = "Stopped.";
        history.retryable = false;
        history.revision = randomUUID();
        resumeTask();
        return route.fulfill({json:{cancelled:true, stopped:true, history}});
      }
      const instruction = body.messages.at(-1).content;
      if (instruction === "Compare January and February" && conflict) {
        conflict = false;
        history.revision = randomUUID();
        return route.fulfill({status:409,json:{code:"CHAT_HISTORY_CONFLICT",history}});
      }
      commands.push(body);
      history.error = "";
      history.retryable = true;
      const id = history.messages.length + 1;
      history.messages.push({id,role:"user",text:body.messages.at(-1).content,example:false,createdAt:now(),browserTarget:body.browserTarget});
      if (instruction === "Review all available months") {
        await new Promise(resolveTask => { resumeTask = resolveTask; });
        return route.abort().catch(() => {});
      }
      if (commands.length === 1) {
        active = true;
        startedAt = now();
        await new Promise(done => setTimeout(done, 3250));
      }
      if (instruction === "Write a poem about a lake") await new Promise(resolveTask => { resumeTask = resolveTask; });
      const response = commands.length === 1 ? "I opened the report. What do you want to compare?"
        : instruction === "Write a poem about a lake" ? "The dawn reflected in the lake."
        : instruction === "Show the full analysis" ? appendix : answer;
      history.messages.push({id:id+1,role:"assistant",text:response,example:false,createdAt:now()});
      history.revision = randomUUID();
      return route.fulfill({json:{history,response}});
    }
    return route.fulfill({json:{tools:[], routines:[], configured:true}});
  });
  await page.goto("https://workspace.test/workspace/" + agentId);
  const main = page.locator("#agent-message");
  await main.waitFor();
  await capture("start");
  const reviewSchedule = async (text, expectedZone, expectedTask) => {
    await main.fill(text);
    await page.getByRole("button", { name: "Schedule routine", exact: true }).click();
    const draft = page.getByRole("dialog", { name: "Schedule routine" });
    await draft.waitFor();
    const instructions = draft.getByRole("textbox", {name:"Instructions", exact:true});
    assert.equal(await instructions.inputValue(), expectedTask);
    assert.equal(await draft.getByLabel("Time", { exact:true }).inputValue(), "19:00");
    assert.equal(await draft.getByLabel("Time zone", { exact:true }).inputValue(), expectedZone);
    await draft.getByRole("button", { name: "Close", exact: true }).click();
    await draft.waitFor({state:"hidden"});
    assert.equal(await main.inputValue(), text);
  };
  const request = "Check the market report at 7pm";
  await reviewSchedule(request, "Australia/Sydney", request);
  assert.equal(commands.length, 0);
  await main.fill("Open the market report in Playwright");
  await main.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByText(/I opened the report/).waitFor();
  const chat = dialog.locator("#browser-agent-message");
  await chat.fill("Review all available months");
  await chat.press("Enter");
  await dialog.getByLabel("Stop and send").waitFor();
  await chat.fill("Compare January and February");
  await chat.press("Enter");
  await dialog.getByText(/Your message was not sent/).waitFor();
  assert.equal(cancellations, 1);
  assert.equal(await chat.inputValue(), "Compare January and February");
  assert.equal(await main.inputValue(), "");
  await dialog.getByLabel("Minimize browser").click();
  await reviewSchedule("Do this at 7pm America/New_York", "America/New_York", "Review all available months");
  await main.fill("Separate draft");
  await page.getByLabel("Open agent browser").click();
  await chat.waitFor();
  assert.equal(await chat.inputValue(), "Compare January and February");
  await chat.press("Enter");
  await dialog.getByRole("heading", {name:/Market report/}).waitFor();
  await dialog.locator('[data-revealing="complete"]').last().waitFor();
  assert.equal(commands.length,3);
  for (const command of commands.slice(1)) {
    assert.deepEqual(command.browserTarget, {provider:"playwright",sessionId});
    assert.equal(command.timezone, "Australia/Sydney");
  }
  assert.equal(await main.inputValue(), "Separate draft");
  await capture("live");
  await dialog.getByLabel("Minimize browser").click();
  assert.equal(active,true);
  await page.getByLabel("Open agent browser").click();
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.documentElement.classList.add("dark"));
  await dialog.getByRole("button",{name:"Browser chat",exact:true}).click();
  await chat.waitFor();
  await capture("mobile");
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  const mobileSend = await dialog.getByLabel("Send message").boundingBox();
  assert.ok(mobileSend.width >= 44 && mobileSend.height >= 44, JSON.stringify(mobileSend));
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(frames >= 2, "live preview refreshes without requiring another status check");
  await chat.fill("Show the full analysis");
  await chat.press("Enter");
  await dialog.getByText("Observation 18.").waitFor();
  const region = dialog.getByLabel("Browser messages", {exact:true});
  await page.waitForFunction(el => el.scrollHeight > el.clientHeight * 2 &&
    el.scrollHeight - el.clientHeight - el.scrollTop < 3, await region.elementHandle());
  await region.evaluate(el => { el.scrollTop = 0; });
  await dialog.getByLabel("Jump to latest message").click();
  await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop < 3, await region.elementHandle());
  await dialog.getByLabel("Minimize browser").click();
  await main.fill("Write a poem about a lake");
  await main.press("Enter");
  await page.getByLabel("Stop and send").waitFor();
  await page.getByLabel("Open agent browser").click();
  await dialog.getByRole("button",{name:"Browser chat",exact:true}).click();
  await dialog.getByText(/Another task is running/).waitFor();
  assert.equal(await dialog.getByText("Write a poem about a lake").count(),0);
  await dialog.getByLabel("End browser session and save summary").click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(cancellations, 1, "closing a browser must not stop the unrelated main conversation");
  resumeTask();
  await page.getByText(/The dawn reflected/).waitFor();
  const summary = page.locator("[data-browser-summary]");
  await summary.waitFor();
  assert.ok(summaryReads >= 2);
  assert.equal(await summary.count(), 1);
  await summary.getByText("View browser chat").click();
  await page.getByRole("dialog").getByText("Compare January and February").waitFor();
  await page.reload();
  await summary.waitFor();
  await capture("summary");
  assert.equal(await summary.count(),1);
  assert.equal(await page.locator('[data-revealing="true"]').count(),0,"history should not replay animations");

  // Another tab ends A and starts B between two status checks. There is no
  // "stopped" response for this tab, but the closed session still has a card.
  await page.setViewportSize({ width:1440, height:920 });
  await page.getByLabel("Open agent browser").click();
  const refreshBrowser = dialog.locator("footer").getByText("Refresh status");
  await dialog.getByText("Browser stopped.", { exact:true }).waitFor();
  active = true;
  sessionId = "local-" + randomUUID();
  startedAt = now();
  await refreshBrowser.click();
  const address = dialog.getByLabel("Website", {exact:true});
  await address.fill("https://example.test/old-report");
  await chat.fill("Draft for the old page");
  await dialog.locator("footer").getByText("Reset profile").click();
  await dialog.getByText("Keep profile").waitFor();
  summaries.unshift({id:randomUUID(),provider:"playwright",sessionId,browserName:"Local Playwright",startedAt,closedAt:now(),
    closeReason:"closed",summary:"Finished the second report in another tab."});
  sessionId = "local-" + randomUUID();
  startedAt = now();
  await refreshBrowser.click();
  await page.waitForFunction(() => document.querySelector("#browser-agent-message")?.value === "");
  await summary.getByText("Finished the second report in another tab.").waitFor({state:"attached",timeout:4000});
  assert.equal(await summary.count(),2);
  assert.equal(await address.inputValue(), "", "another browser must not inherit the old address");
  assert.equal(await dialog.getByText("Keep profile").count(),0, "a previous reset confirmation must not transfer");
  assert.equal(await dialog.getByText(/The dawn reflected/).count(),0, "another tab's browser must not inherit the last main chat turn");
  assert.deepEqual(errors,[]);
});
