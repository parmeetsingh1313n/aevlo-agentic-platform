import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const origin = "https://agent-starters.test";
const meaningful = { name: "GLA attendance assistant", description: "Check my attendance in the student portal and help me schedule attendance reports." };
const attendance = [
  { title: "Check my attendance", prompt: "Open my student portal and report the current attendance for each course." },
  { title: "Schedule an attendance report", prompt: "Help me set up an attendance report routine. Ask me when it should run." },
  { title: "Find courses needing attention", prompt: "Review my attendance and help me identify courses that need attention." },
];
const alternative = [
  { title: "Review my study progress", prompt: "Help me review my progress toward my study goals." },
  { title: "Create a study routine", prompt: "Help me create a study routine and ask for my preferred schedule." },
  { title: "Prepare for the next class", prompt: "Help me prepare for my next class using the notes I provide." },
];
const avatar = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#777"/></svg>';

test("dynamic starters preserve creation loading and remain scoped to the empty workspace", { timeout: 120_000 }, async t => {
  const root = process.cwd();
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process={env:{NODE_ENV:'development'}};" },
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import React, {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import {CreateAgentForm} from "./components/custom/workspace/create-agent-form";
      import {ChatPanel} from "./components/custom/agent-space/chat-panel";
      window.fixturePushes=[]; window.fixtureSends=[];
      const router={back(){},forward(){},refresh(){},replace(){},prefetch:async()=>{},push(path){window.fixturePushes.push(path);history.pushState({},"",path);window.fixtureNavigate(path)}};
      function Fixture(){
        const [path,setPath]=useState(location.pathname), [draft,setDraft]=useState("");
        const [description,setDescription]=useState(${JSON.stringify(meaningful.description)});
        const [messages,setMessages]=useState([]);
        window.fixtureNavigate=setPath;
        const generic=path.includes("generic");
        const agent={name:generic?"Agent":${JSON.stringify(meaningful.name)},description:generic?"":description,agentImage:"/avatar.svg",tools:[]};
        const agentId=path.split("/").at(-1)||"${firstId}";
        return path.startsWith("/create")?<CreateAgentForm/>:<>
          <button type="button" onClick={()=>setDescription("Help me plan my studying and prepare for class.")}>Update description</button>
          <ChatPanel agentId={agentId} agent={agent} active={true} messages={messages} example={false} pending={false} error="" dirty={false} capacityReached={false} draft={draft}
            onDraft={setDraft} onSend={text=>{window.fixtureSends.push(text);setMessages([{role:"user",id:1,text}]);return true}} onExample={()=>{}} onRetry={()=>false} onNewConversation={()=>{}}/>
        </>;
      }
      createRoot(document.getElementById("fixture")).render(<React.StrictMode><AppRouterContext.Provider value={router}><Fixture/></AppRouterContext.Provider></React.StrictMode>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  async function fixture(path, options = {}, scope = t) {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    scope.after(() => context.close());
    const page = await context.newPage();
    if (options.blockStorage) await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new Error("Storage disabled"); } });
    });
    if (options.seedLegacy) await page.addInitScript(id => {
      localStorage.setItem(`agent-starters:v1:${id}`, JSON.stringify({
        signature: JSON.stringify(["Agent", ""]), starters: [{ title: "Plan my day", prompt: "Help me turn today's priorities into a practical plan." }],
      }));
    }, firstId);
    const errors = [], creations = [], starterRequests = [];
    let release;
    const released = new Promise(resolve => { release = resolve; });
    let defer = Boolean(options.defer);
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.hostname === "api.dicebear.com") return route.fulfill({ contentType: "image/svg+xml", body: avatar });
      assert.equal(url.origin, origin, "The test must never contact the app, model, portal or provider.");
      if (url.pathname === "/api/agent") {
        assert.equal(route.request().method(), "POST");
        const agent = route.request().postDataJSON();
        creations.push(agent);
        if (defer) { await page.evaluate(() => { window.fixtureStarterPending = true; }); await released; defer = false; }
        if (options.failStarters && creations.length === 1) return route.fulfill({ status: 503, json: { error: "Unable to create agent due to a problem with Aevlo AI. Please try again." } });
        return route.fulfill({ status: 201, json: { message: "Agent saved.", starters: attendance, agent: { ...agent, id: 1, description: agent.description || null, createdAt: "2026-12-09T00:00:00.000Z", userEmail: "owner@example.test", version: "1" } } });
      }
      if (url.pathname === "/api/agent/starters") {
        assert.equal(route.request().method(), "POST");
        const body = route.request().postDataJSON();
        assert.deepEqual(Object.keys(body), ["agentId"], "Starter generation uses the saved agent, without sending draft instructions separately.");
        starterRequests.push(body);
        if (defer) { await page.evaluate(() => { window.fixtureStarterPending = true; }); await released; defer = false; }
        if (options.failStarters && starterRequests.length === 1) return route.fulfill({ status: 503, json: { error: "Model unavailable." } });
        const changed = options.changedAfterFirst && starterRequests.length > 1;
        return route.fulfill({ json: { starters: body.agentId === secondId || changed ? alternative : attendance, source: "model" } });
      }
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: css });
      if (url.pathname === "/avatar.svg") return route.fulfill({ contentType: "image/svg+xml", body: avatar });
      assert.ok(url.pathname.startsWith("/create") || url.pathname.startsWith("/workspace/") || url.pathname.startsWith("/generic/"), `Unexpected request ${url.pathname}`);
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>' });
    });
    await page.goto(origin + path);
    return { page, errors, creations, starterRequests, release };
  }

  await t.test("creation stays busy until starter generation settles and reload reuses its cache", async sub => {
    const f = await fixture("/create", { defer: true }, sub);
    sub.after(f.release);
    await f.page.getByRole("textbox", { name: "Agent name", exact: true }).fill(meaningful.name);
    await f.page.getByRole("textbox", { name: "Instructions / Description", exact: true }).fill(meaningful.description);
    await f.page.getByRole("button", { name: "Create agent", exact: true }).click();
    await f.page.waitForFunction(() => window.fixtureStarterPending || window.fixturePushes.length > 0);
    assert.deepEqual(await f.page.evaluate(() => window.fixturePushes), [], "Agent creation must not navigate before the model starters finish.");
    assert.equal(f.starterRequests.length, 0);
    const form = f.page.getByRole("form", { name: "New agent details" });
    assert.equal(await form.getAttribute("aria-busy"), "true");
    assert.equal(await f.page.getByRole("button", { name: /Creating/ }).isDisabled(), true);
    assert.equal(await f.page.getByRole("textbox", { name: "Agent name", exact: true }).isDisabled(), true);
    await form.evaluate(element => element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    assert.equal(f.creations.length, 1, "A second submit must not create another agent while starters are pending.");
    f.release();
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    const createdId = f.creations[0].agentId;
    assert.deepEqual(await f.page.evaluate(() => window.fixturePushes), [`/workspace/${createdId}`]);
    assert.ok(await f.page.evaluate(id => localStorage.getItem(`agent-starters:v2:${id}`), createdId), "Generated starters are stored in this workspace's browser cache.");
    await f.page.reload();
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    assert.equal(f.starterRequests.length, 0, "Reload must reuse cached starters rather than request the model again.");
    assert.equal(f.creations.length, 1);
    assert.deepEqual(f.errors, []);
  });

  await t.test("existing agents show loading, purge old generic prompts and retry without a generic flash", async sub => {
    const f = await fixture(`/generic/${firstId}`, { seedLegacy: true, defer: true, failStarters: true }, sub);
    sub.after(f.release);
    const conversation = f.page.getByLabel("Conversation messages", { exact: true });
    await conversation.getByRole("status").waitFor();
    assert.equal(await conversation.getByRole("button").count(), 0);
    await f.page.waitForFunction(() => window.fixtureStarterPending);
    assert.equal(await f.page.evaluate(id => localStorage.getItem(`agent-starters:v1:${id}`), firstId), null);
    f.release();
    await conversation.getByRole("alert").waitFor();
    assert.match(await conversation.getByRole("alert").innerText(), /Aevlo AI/);
    assert.equal(await conversation.getByRole("button", { name: "Plan my day" }).count(), 0);
    await conversation.getByRole("button", { name: "Retry starters" }).click();
    await conversation.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    assert.equal(await conversation.getByRole("button").count(), 3, "The empty chat should offer exactly three starters without an example-conversation action.");
    assert.equal(await f.page.getByRole("button", { name: "View an example conversation", exact: true }).count(), 0);
    assert.equal(f.starterRequests.length, 2);
    assert.deepEqual(f.errors, []);
  });

  await t.test("blocked browser storage still hands the new suggestions to the workspace without a second provider batch", async sub => {
    const f = await fixture("/create", { blockStorage: true }, sub);
    await f.page.getByRole("textbox", { name: "Agent name", exact: true }).fill(meaningful.name);
    await f.page.getByRole("textbox", { name: "Instructions / Description", exact: true }).fill(meaningful.description);
    await f.page.getByRole("button", { name: "Create agent", exact: true }).click();
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    assert.equal(f.starterRequests.length, 0);
    assert.deepEqual(f.errors, []);
  });

  await t.test("existing workspaces generate relevant starters independently and a custom starter only fills the composer", async sub => {
    const f = await fixture(`/workspace/${firstId}`, {}, sub);
    await f.page.getByRole("button", { name: attendance[1].title, exact: true }).waitFor();
    await f.page.getByRole("button", { name: attendance[1].title, exact: true }).click();
    assert.equal(await f.page.getByRole("textbox", { name: "Message your agent", exact: true }).inputValue(), attendance[1].prompt);
    assert.deepEqual(await f.page.evaluate(() => window.fixtureSends), []);
    assert.equal(f.starterRequests.length, 1);
    await f.page.goto(`${origin}/workspace/${secondId}`);
    await f.page.getByRole("button", { name: alternative[0].title, exact: true }).waitFor();
    assert.equal(await f.page.getByRole("button", { name: attendance[0].title, exact: true }).count(), 0, "Another workspace must not receive the first workspace's cached suggestions.");
    assert.deepEqual(f.starterRequests.map(request => request.agentId), [firstId, secondId]);
    await f.page.goto(`${origin}/workspace/${firstId}`);
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    assert.equal(f.starterRequests.length, 2);
    await f.page.getByRole("button", { name: attendance[1].title, exact: true }).click();
    assert.ok(await f.page.evaluate(id => localStorage.getItem(`agent-starters:v2:${id}`), firstId));
    await f.page.getByRole("textbox", { name: "Message your agent", exact: true }).press("Enter");
    await f.page.waitForFunction(id => !localStorage.getItem(`agent-starters:v2:${id}`), firstId);
    assert.deepEqual(await f.page.evaluate(() => window.fixtureSends), [attendance[1].prompt]);
    assert.ok(await f.page.evaluate(id => localStorage.getItem(`agent-starters:v2:${id}`), secondId));
    assert.deepEqual(f.errors, []);
  });

  await t.test("editing the agent description refreshes stale cached suggestions", async sub => {
    const f = await fixture(`/workspace/${firstId}`, { changedAfterFirst: true }, sub);
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    await f.page.getByRole("button", { name: "Update description", exact: true }).click();
    await f.page.getByRole("button", { name: alternative[0].title, exact: true }).waitFor();
    assert.equal(await f.page.getByRole("button", { name: attendance[0].title, exact: true }).count(), 0);
    assert.deepEqual(f.starterRequests.map(request => request.agentId), [firstId, firstId]);
    assert.deepEqual(f.errors, []);
  });

  await t.test("a failed creation retains the form and reuses the creation ID on retry", async sub => {
    const f = await fixture("/create", { failStarters: true }, sub);
    await f.page.getByRole("textbox", { name: "Agent name", exact: true }).fill(meaningful.name);
    await f.page.getByRole("textbox", { name: "Instructions / Description", exact: true }).fill(meaningful.description);
    await f.page.getByRole("button", { name: "Create agent", exact: true }).click();
    await f.page.getByRole("alert").waitFor();
    assert.equal(await f.page.getByRole("alert").innerText(), "Unable to create agent due to a problem with Aevlo AI. Please try again.");
    assert.equal(f.creations.length, 1);
    assert.equal(await f.page.getByRole("textbox", { name: "Instructions / Description", exact: true }).inputValue(), meaningful.description);
    assert.deepEqual(await f.page.evaluate(() => window.fixturePushes), []);
    await f.page.getByRole("button", { name: "Create agent", exact: true }).click();
    await f.page.getByRole("button", { name: attendance[0].title, exact: true }).waitFor();
    assert.equal(f.creations.length, 2);
    assert.deepEqual(f.creations[0], f.creations[1]);
    assert.equal(f.starterRequests.length, 0);
    assert.deepEqual(await f.page.evaluate(() => window.fixturePushes), [`/workspace/${f.creations[0].agentId}`]);
    assert.equal(await f.page.getByRole("form", { name: "New agent details" }).count(), 0);
    assert.deepEqual(f.errors, []);
  });
});
