import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("the chat polls its pending Steel card while the selected provider remains local", { timeout: 60_000 }, async t => {
  const root = process.cwd(), origin = "https://login-status.test";
  const challenge = { id: "11111111-1111-4111-8111-111111111111", provider: "steel", sessionId: "owned-session", origin: "https://student.example.test", siteLabel: "student.example.test" };
  const history = { revision: "22222222-2222-4222-8222-222222222222", messages: [{ id: 1, role: "assistant", text: "Sign in to continue.", browserLogin: challenge, example: false, createdAt: "2026-12-08T14:30:00.000Z", source: { type: "routine", runId: "33333333-3333-4333-8333-333333333333", name: "Attendance" } }], pending: false, error: "", retryable: true };
  const common = { viewerUrl: null, startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, capabilities: [] };
  let steel = { ...common, provider: "steel", status: "running", sessionId: "owned-session", message: "Running" };
  const requests = [];
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' },
    plugins: [{ name: "unrelated-tools-context", setup(builder) {
      builder.onResolve({ filter: /use-agent-tools$/ }, () => ({ path: "unrelated-tools-context", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export function useAgentTools(){return {state:{tools:[],configured:false,connectionError:""},loading:false,refreshing:false,busy:null,error:"",authorization:null}}', loader: "js" }));
    } }],
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {useAgentChat} from "./hooks/use-agent-chat";
      import {BrowserProvider,useBrowser} from "./components/custom/agent-space/browser-provider";
      function Fixture(){const chat=useAgentChat("12345678-1234-4234-8234-123456789abc"); const browser=useBrowser(); window.fixture={chat,browser}; return <p role="status">{chat.getBrowserLoginResult("${challenge.id}")?.browserClosed ?? "Awaiting sign-in"}</p>}
      createRoot(document.getElementById("fixture")).render(<BrowserProvider agentId="12345678-1234-4234-8234-123456789abc" agentName="Attendance"><Fixture/></BrowserProvider>);
    ` } });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin, "Only controlled fixture requests are allowed.");
    requests.push({ path: url.pathname, provider: url.searchParams.get("provider"), method: route.request().method() });
    if (url.pathname === "/api/agent/chat/history") return route.fulfill({ json: { history } });
    if (url.pathname === "/api/agent/browser") return route.fulfill({ json: { browser: url.searchParams.get("provider") === "steel" ? steel : { ...common, provider: "playwright", status: "stopped", sessionId: null, message: "Stopped" } } });
    if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
    assert.equal(url.pathname, "/", "A browser status update must never call the model or send credentials.");
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>' });
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.fixture?.chat.conversation.messages.length === 1);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.fixture.browser.provider), "playwright");
  const before = requests.filter(request => request.provider === "steel").length;
  steel = { ...common, provider: "steel", status: "expired", sessionId: null, closedSessionId: "another-session", closeReason: "inactivity", message: "An earlier browser closed." };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.fixture.chat.getBrowserLoginResult("11111111-1111-4111-8111-111111111111")), undefined);
  steel = { ...steel, closedSessionId: "owned-session", message: "The browser closed after 10 minutes without activity." };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("status").filter({ hasText: "closed after 10 minutes" }).waitFor();
  assert.ok(requests.filter(request => request.provider === "steel").length > before);
  assert.equal(await page.evaluate(() => window.fixture.browser.provider), "playwright");
  assert.equal(await page.evaluate(() => window.fixture.chat.continueBrowserLogin("11111111-1111-4111-8111-111111111111")), false);
  assert.equal(requests.some(request => request.method !== "GET"), false);
  assert.deepEqual(errors, []);
});
