import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { BrowserProvider } = loadModule("components/custom/agent-space/browser-provider.tsx");
const { BrowserPreview } = loadModule("components/custom/agent-space/browser-panel.tsx");
const { BrowserLoginCard } = loadModule("components/custom/agent-space/browser-login-card.tsx");
const { ExecutionChoiceCard } = loadModule("components/custom/agent-space/execution-choice-card.tsx");
const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { explicitExecutionMode } = loadModule("lib/agent-execution-intent.ts");
const { parseBrowserSession } = loadModule("lib/browser-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const cardId = "22222222-2222-4222-8222-222222222222";
const revision = "33333333-3333-4333-8333-333333333333";
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const sessionId = "44444444-4444-4444-8444-444444444444";
const viewerUrl = `https://api.steel.dev/v1/sessions/${sessionId}/player/fixture_token-1.verified`;
const choice = (provider = "steel") => ({ id: cardId, summary: "Read the saved portal task.", timezone: "Asia/Kolkata", options: [
    { id: "automatic", label: "Act automatically", description: "Choose suitable tools.", available: true },
    { id: "playwright", label: "Local Playwright", description: "Use the local browser.", available: true },
    { id: provider, label: { steel: "Cloud Steel", firecrawl: "Cloud Firecrawl", browserbase: "Cloud Browserbase" }[provider], description: "Use the cloud browser.", available: true },
  ] });
const login = (provider = "steel") => ({ id: cardId, provider, origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } });
const message = (id, role, text, metadata = {}) => ({ id, role, text, example: false, createdAt: new Date().toISOString(), ...metadata });
const historical = (metadata) => [message(1, "user", "Read portal attendance."), message(2, "assistant", "Saved Browserbase result remains readable.", metadata)];
const chatProps = (messages) => ({ agentId, agent: { agentId, name: "Attendance", description: "", agentImage: "https://example.test/avatar.png", tools: [] }, messages,
  active: true, example: false, pending: false, error: "", dirty: false, capacityReached: false, draft: "",
  onDraft() {}, onSend: () => true, onChooseExecution: () => assert.fail("A saved card cannot select a method."),
  onSubmitBrowserLogin: () => assert.fail("A saved sign-in cannot submit credentials."), onContinueBrowserLogin: () => assert.fail("A saved sign-in cannot resume."),
  onExample() {}, onRetry: () => true, onNewConversation() {} });

test("browser preview offers local Playwright and Cloud Steel", () => {
  const html = render(BrowserProvider, { agentId, agentName: "Attendance", children: React.createElement(BrowserPreview) });
  assert.match(html, /Local Playwright/);
  assert.match(html, /Cloud Steel/);
  assert.doesNotMatch(html, /Firecrawl|Browserbase/);
});

test("current Steel choices and credential cards retain active controls", () => {
  const choiceHtml = render(ExecutionChoiceCard, { choice: choice(), onChoose: () => true });
  assert.match(choiceHtml, /Cloud Steel/);
  assert.doesNotMatch(choiceHtml, /<fieldset[^>]*disabled/);
  const loginHtml = render(BrowserLoginCard, { challenge: login(), onSubmit: async () => ({ ok: true }) });
  assert.match(loginHtml, /Cloud Steel/);
  assert.match(loginHtml, /type="password"/);
  assert.doesNotMatch(loginHtml, /Firecrawl|Browserbase/);
});

test("explicit cloud browser instructions choose Steel without repurposing retired provider names", () => {
  assert.equal(explicitExecutionMode("Use Cloud Steel to read the portal."), "steel");
  assert.equal(explicitExecutionMode("Use the cloud browser to read the portal."), "steel");
  assert.equal(explicitExecutionMode("Use local Playwright to read the portal."), "playwright");
  assert.equal(explicitExecutionMode("Do not use Steel. Use local Playwright."), "playwright");
  assert.equal(explicitExecutionMode("Do not use Cloud Steel to read the portal."), undefined);
  assert.equal(explicitExecutionMode("Use local Playwright rather than Cloud Steel."), "playwright");
  assert.equal(explicitExecutionMode("Use Firecrawl to read the portal."), undefined);
  assert.equal(explicitExecutionMode("Use Browserbase to read the portal."), undefined);
});

test("browser status accepts the official token-bearing Steel player for its own session only", () => {
  const status = { provider: "steel", status: "running", sessionId, viewerUrl,
    startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, message: "Ready", capabilities: ["browser", "live_view"] };
  assert.equal(parseBrowserSession(status)?.viewerUrl, viewerUrl);
  assert.equal(parseBrowserSession({ ...status, viewerUrl: null })?.provider, "steel");
  for (const value of [viewerUrl.replace(sessionId, cardId), viewerUrl.replace("https:", "http:"),
    viewerUrl.replace("api.steel.dev", "api.steel.dev.evil.test"), viewerUrl.replace("api.steel.dev", "user:password@api.steel.dev"),
    viewerUrl.replace("api.steel.dev", "api.steel.dev:444"), `${viewerUrl}?token=other`, `${viewerUrl}#secret`,
    viewerUrl.replace("fixture_token-1.verified", ""), `${viewerUrl}/extra`, viewerUrl.replace("fixture_token-1.verified", "%2Fsecret"),
    "https://hangar.firecrawl.dev/live#historic-token"])
    assert.equal(parseBrowserSession({ ...status, viewerUrl: value }), null, value);
  for (const provider of ["playwright", "firecrawl", "browserbase"])
    assert.equal(parseBrowserSession({ ...status, provider }), null);
});

for (const provider of ["firecrawl", "browserbase"]) {
const providerLabel = { firecrawl: "Cloud Firecrawl", browserbase: "Cloud Browserbase" }[provider];

test(`historical ${provider} method cards lock every option and preserve provenance`, () => {
  const html = render(ExecutionChoiceCard, { choice: choice(provider), onChoose: () => assert.fail("Retired choice dispatched.") });
  assert.ok(html.includes(providerLabel));
  assert.match(html, /<fieldset[^>]*disabled/);
  assert.match(html, /Send your task again.*Cloud Steel/);
  const selected = render(ExecutionChoiceCard, { choice: choice(provider), selectedMode: provider });
  assert.ok(selected.includes(`${providerLabel} selected.`));
  assert.match(selected, /Cloud Steel/);
});

test(`historical ${provider} sign-in exposes no credentials, image request or resume action`, () => {
  const html = render(BrowserProvider, { agentId, agentName: "Attendance", children: React.createElement(BrowserLoginCard,
    { challenge: login(provider), onSubmit: () => assert.fail("Retired login submitted."), onContinue: () => assert.fail("Retired login resumed.") }) });
  assert.ok(html.includes(providerLabel));
  assert.match(html, /Cloud Steel.*fresh sign-in/);
  assert.doesNotMatch(html, /type="password"|\/api\/agent\/browser\/login\/captcha|Continue task|Get new sign-in card/);
});

test(`retired ${provider} input stays readable and leaves the composer ready`, () => {
  for (const metadata of [{ executionChoice: choice(provider) }, { browserLogin: login(provider) }]) {
    const html = render(ChatPanel, chatProps(historical(metadata)));
    assert.match(html, /Saved Browserbase result remains readable/);
    assert.match(html, /Cloud Steel/);
    assert.doesNotMatch(html, /data-agent-input-dock=/);
    assert.match(html, /aria-label="Send message"/);
  }
});

test(`a restored ${provider} card cannot select any option or submit and resume login`, async () => {
  for (const metadata of [{ executionChoice: choice(provider) }, { browserLogin: login(provider) }]) {
    const requests = [];
    const session = createAgentChatSession(agentId, (url, options) => {
      requests.push({ url, options });
      return Promise.resolve(Response.json({ history: { revision, messages: historical(metadata), pending: false, error: "", retryable: true } }));
    }, true);
    assert.equal(await session.loadHistory(), true);
    await setImmediate();
    for (const mode of ["automatic", "playwright", "browserbase", "firecrawl", "steel"]) assert.equal(session.chooseExecution(cardId, mode), false);
    assert.equal(session.continueBrowserLogin(cardId), false);
    let cleared = false;
    const outcome = await session.submitBrowserLogin(login(provider), "fixture-user", "fixture-password", () => { cleared = true; }, "fixture-captcha");
    assert.equal(outcome.ok, false);
    assert.equal(requests.length, 1, "Only the read-only history load is allowed.");
    assert.equal(JSON.stringify(requests).includes("fixture-password"), false);
    assert.equal(cleared, true, "Rejected retired sign-in clears values too.");
  }
});

test(`a failed historical ${provider} task disables retry and requires a fresh method choice`, async () => {
  const messages = historical({ executionTask: { mode: provider, summary: "Read portal attendance." }, executionPreference: provider });
  const html = render(ChatPanel, { ...chatProps(messages), error: "Saved task failed.", retryable: true });
  const retry = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => button).find(button => button.includes("Retry message"));
  assert.ok(retry);
  assert.match(retry.slice(0, retry.indexOf(">") + 1), /\sdisabled(?:=|\s|>)/);
  assert.match(html, /Send your task again.*Cloud Steel/);
  let requests = 0;
  const session = createAgentChatSession(agentId, async () => {
    requests++;
    return Response.json({ history: { revision, messages, pending: false, error: "Saved task failed.", retryable: true } });
  }, true);
  assert.equal(await session.loadHistory(), true);
  assert.equal(session.retry(), false);
  assert.equal(requests, 1);
});

test(`a failed acknowledgement after a ${provider} pause cannot retry the retired task`, async () => {
  for (const continuation of [message(3, "user", "Continue my original task using the selected browser and verify the current page.", { automatic: true }),
    message(3, "user", "I have signed in.")]) {
    const messages = [...historical({ browserLogin: login(provider) }), continuation];
    const html = render(ChatPanel, { ...chatProps(messages), error: "Saved task failed.", retryable: true });
    const retry = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => button).find(button => button.includes("Retry message"));
    assert.ok(retry);
    assert.match(retry.slice(0, retry.indexOf(">") + 1), /\sdisabled(?:=|\s|>)/);
    const requests = [];
    const session = createAgentChatSession(agentId, async (url, options) => {
      requests.push({ url, options });
      return Response.json({ history: { revision, messages, pending: false, error: "Saved task failed.", retryable: true } });
    }, true);
    assert.equal(await session.loadHistory(), true);
    assert.equal(session.retry(), false);
    assert.equal(requests.length, 1);
  }
});

test(`a fresh user task after ${provider} history can still use ordinary safe retry`, async () => {
  const messages = [...historical({ browserLogin: login(provider) }), message(3, "user", "Explain how HTTP works.")];
  let requests = 0;
  const session = createAgentChatSession(agentId, async () => {
    requests++;
    return requests === 1 ? Response.json({ history: { revision, messages, pending: false, error: "Provider busy.", retryable: true } })
      : Response.json({ response: "HTTP sends requests and responses." });
  }, true);
  assert.equal(await session.loadHistory(), true);
  assert.equal(session.retry(), true);
  await setImmediate();
  assert.equal(requests, 2);
});
}
