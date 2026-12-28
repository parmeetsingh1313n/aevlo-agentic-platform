import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("agent composer recalls submitted prompts with keyboard history", { timeout: 120_000 }, async t => {
  const root = process.cwd(), origin = "https://prompt-history.test";
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic",
    loader: { ".css": "local-css" }, define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "prompt-history-fixture.tsx", contents: `
      import React, {useState} from "react"; import {createRoot} from "react-dom/client";
      import {SessionProvider} from "next-auth/react";
      import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import {ChatPanel} from "./components/custom/agent-space/chat-panel";
      const router={back(){},forward(){},refresh(){},push(){},replace(){},prefetch:async()=>{}};
      const fixture=window.promptFixture={sends:[],accept:true};
      const initial=[{id:1,role:"user",text:"Check my attendance."},{id:2,role:"assistant",text:"Attendance checked."},
        {id:3,role:"user",text:"Summarize my inbox."},{id:4,role:"user",text:"Automatic continuation",automatic:true},
        {id:5,role:"user",text:"Example prompt",example:true},
        {id:6,role:"assistant",text:"Scheduled result",source:{type:"routine",runId:"scheduled",name:"Report"}},
        {id:7,role:"user",text:"   "},{id:8,role:"assistant",text:"Inbox summarized."}];
      function Fixture(){
        const [messages,setMessages]=useState(initial),[draft,setDraft]=useState(""),[agentId,setAgentId]=useState("first-agent");
        const [active,setActive]=useState(true),[historyLoading,setHistoryLoading]=useState(false);
        Object.assign(fixture,{setMessages,setDraft,setAgentId,setActive,setHistoryLoading});
        return <ChatPanel agentId={agentId} agent={{name:"Agent",description:"",agentImage:"/avatar.svg",tools:[]}}
          active={active} messages={messages} draft={draft} example={false} pending={false} error="" dirty={false} capacityReached={false}
          historyLoading={historyLoading} onDraft={setDraft} onSend={text=>{if(!fixture.accept)return false;
            fixture.sends.push(text);setMessages(current=>[...current,{id:Date.now(),role:"user",text}]);return true;}}
          onExample={()=>{}} onRetry={()=>false} onNewConversation={()=>setMessages([])} />;
      }
      createRoot(document.getElementById("fixture")).render(<AppRouterContext.Provider value={router}>
        <SessionProvider session={{user:{email:"owner@example.test"},expires:"2099-01-01"}} refetchOnWindowFocus={false}>
          <Fixture /></SessionProvider></AppRouterContext.Provider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  async function open(sub) {
    const page = await browser.newPage(); sub.after(() => page.close()); page.setDefaultTimeout(5000);
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()); assert.equal(url.origin, origin, "Keyboard tests must not contact real services.");
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/avatar.svg") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
      assert.equal(url.pathname, "/");
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>' });
    });
    await page.goto(origin);
    const input = page.getByRole("textbox", { name: "Message your agent", exact: true }); await input.waitFor();
    return { page, input, errors };
  }
  await t.test("Up recalls only real user prompts, Down restores the draft, and recall never sends", async sub => {
    const { page, input, errors } = await open(sub);
    await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "Summarize my inbox.");
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Check my attendance.");
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Check my attendance.");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Summarize my inbox.");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "");
    await input.fill("Unsent draft"); await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Summarize my inbox.");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Unsent draft");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []);
    await input.press("Enter"); assert.equal(await input.inputValue(), "");
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Unsent draft");
    await input.pressSequentially(" revised");
    assert.equal(await input.inputValue(), "Unsent draft revised");
    await input.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), ["Unsent draft", "Unsent draft revised"]);
    assert.deepEqual(errors, []);
  });
  await t.test("multiline movement, selections, modifiers and IME retain normal editing", async sub => {
    const { page, input, errors } = await open(sub);
    await input.fill("First line\nSecond line"); await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "First line\nSecond line");
    await input.evaluate(element => element.setSelectionRange(0, 0)); await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "Summarize my inbox.");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "First line\nSecond line");
    await input.fill("Selected draft"); await input.selectText(); await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "Selected draft");
    await input.fill(""); await input.press("Shift+ArrowUp"); await input.press("Control+ArrowUp");
    assert.equal(await input.inputValue(), "");
    await input.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, isComposing: true })));
    assert.equal(await input.inputValue(), "");
    await input.fill("New text"); await input.press("Shift+Enter"); assert.equal(await input.inputValue(), "New text\n");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []); assert.deepEqual(errors, []);
  });
  await t.test("cleared history, another agent and loading history cannot restore stale prompts or drafts", async sub => {
    const { page, input, errors } = await open(sub);
    await input.fill("Private draft"); await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "Summarize my inbox.");
    await page.evaluate(() => { window.promptFixture.setDraft(""); window.promptFixture.setMessages([]); });
    // React may commit this external update after the next keyboard event.
    // Exercise navigation in the cleared conversation once it is on screen.
    await page.locator("ol").waitFor({ state: "detached" });
    assert.equal(await input.inputValue(), "");
    await input.press("ArrowDown"); await input.press("ArrowUp"); assert.equal(await input.inputValue(), "");
    await page.evaluate(() => { window.promptFixture.setMessages([{id:20,role:"user",text:"Another agent's task"}]); window.promptFixture.setAgentId("second-agent"); });
    await page.locator("ol").getByText("Another agent's task", { exact: true }).waitFor();
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "");
    const loading = page.locator('[data-brand-loader="screen"]');
    await page.evaluate(() => window.promptFixture.setHistoryLoading(true));
    await loading.waitFor({ state: "attached" });
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "");
    await page.evaluate(() => window.promptFixture.setHistoryLoading(false));
    await loading.waitFor({ state: "detached" });
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Another agent's task");
    // Let the recalled prompt place its caret before replacing the selection.
    await input.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    await input.fill("Edited current draft"); await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Edited current draft");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []); assert.deepEqual(errors, []);
  });
  await t.test("duplicate multiline prompts remain separate and rejected sends preserve navigation", async sub => {
    const { page, input, errors } = await open(sub);
    const multiline = "Review these notes:\nFirst item\nSecond item\nThird item\nFourth item\nFifth item";
    await page.evaluate(text => window.promptFixture.setMessages([
      { id: 30, role: "user", text: "Older task" }, { id: 31, role: "user", text }, { id: 32, role: "user", text },
    ]), multiline);
    await page.locator("ol").getByText("Older task", { exact: true }).waitFor();
    const initialHeight = await input.evaluate(element => element.clientHeight);
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), multiline);
    await page.waitForFunction(height => document.getElementById("agent-message").clientHeight > height, initialHeight);
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), multiline);
    await input.press("ArrowUp"); assert.equal(await input.inputValue(), "Older task");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), multiline);
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), multiline);
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "");
    await input.fill("Keep my draft"); await input.press("ArrowUp");
    await page.evaluate(() => { window.promptFixture.accept = false; });
    await input.press("Enter"); assert.equal(await input.inputValue(), multiline);
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Keep my draft");
    await input.press("ArrowUp"); await input.pressSequentially(" edited");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), multiline + " edited");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []); assert.deepEqual(errors, []);
  });
  await t.test("history refreshes preserve the unsent draft while adding or removing prompts", async sub => {
    const { page, input, errors } = await open(sub);
    await input.fill("My unsent draft"); await input.press("ArrowUp");
    await page.evaluate(() => window.promptFixture.setMessages([
      { id: 1, role: "user", text: "Check my attendance." }, { id: 3, role: "user", text: "Summarize my inbox." },
      { id: 40, role: "user", text: "A task from another tab" },
    ]));
    await page.locator("ol").getByText("A task from another tab", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-brand-loader]").count(), 0, "a quiet refresh must not cover the editor");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "A task from another tab");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "My unsent draft");
    await input.press("ArrowUp");
    await page.evaluate(() => window.promptFixture.setMessages([]));
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "My unsent draft");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []); assert.deepEqual(errors, []);
  });
  await t.test("history pruning retains the exact occurrence of a repeated prompt", async sub => {
    const { page, input, errors } = await open(sub);
    await page.evaluate(() => window.promptFixture.setMessages([
      { id: 50, role: "user", text: "Older task" }, { id: 51, role: "user", text: "Repeated task" }, { id: 52, role: "user", text: "Repeated task" },
    ]));
    await input.fill("Preserve this draft"); await input.press("ArrowUp"); await input.press("ArrowUp");
    await page.evaluate(() => window.promptFixture.setMessages([
      { id: 51, role: "user", text: "Repeated task" }, { id: 52, role: "user", text: "Repeated task" },
    ]));
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Repeated task");
    await input.press("ArrowDown"); assert.equal(await input.inputValue(), "Preserve this draft");
    assert.deepEqual(await page.evaluate(() => window.promptFixture.sends), []); assert.deepEqual(errors, []);
  });
});
