import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { SessionProvider } from "next-auth/react";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { loadAgentSpace } = loadModule("lib/agent-space.ts");
const { toAgentListEntries } = loadModule("lib/workspace-ui.ts");
const { ChatComposer } = loadModule("components/custom/agent-space/chat-composer.tsx");
const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");

function renderComposer(overrides = {}) {
  return renderToStaticMarkup(React.createElement(ChatComposer, {
    active: true, pending: false, failed: false, dirty: false, capacityReached: false,
    draft: "Check attendance on the student portal.", onDraft() {}, onSend: () => true,
    ...overrides,
  }));
}

function renderedButton(html, label) {
  return [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => button)
    .find((button) => button.includes(`aria-label="${label}"`) || button.replace(/<[^>]*>/g, "").trim() === label);
}

function assertButtonEnabled(html, label, enabled) {
  const button = renderedButton(html, label);
  assert.ok(button, `The ${label} button must be present.`);
  const openingTag = button.slice(0, button.indexOf(">") + 1);
  assert.equal(/\sdisabled(?:=|\s|>)/.test(openingTag), !enabled, `${label} enabled state`);
}

function renderAgentView(View, props) {
  const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch: async () => {} };
  return renderToStaticMarkup(React.createElement(SessionProvider, { session: { user: { email: "owner@example.test" }, expires: "2035-01-01T00:00:00.000Z" } }, React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(View, props))));
}

const agent = {
  id: 7,
  agentId: "2f1c9d3e-8b47-4a51-9f0c-1d2e3f4a5b6c",
  name: "Daily Briefer",
  description: "Summarize my inbox every morning.",
  agentImage: "https://api.dicebear.com/10.x/gaze/svg?tags=animation&seed=daily-briefer",
  createdAt: new Date("2026-11-26T09:00:00.000Z"),
  userEmail: "owner@example.test",
};

test("the agent space loads an owned agent and refuses a missing or anonymous one", async () => {
  const calls = [];
  const find = async (email, agentId) => {
    calls.push({ email, agentId });
    return email === "owner@example.test" && agentId === agent.agentId ? agent : null;
  };

  const ready = await loadAgentSpace({ email: " owner@example.test ", agentId: agent.agentId, find });
  assert.equal(ready.kind, "ready");
  assert.equal(ready.agent.name, "Daily Briefer");
  assert.deepEqual(calls, [{ email: "owner@example.test", agentId: agent.agentId }]);

  const missing = await loadAgentSpace({ email: "owner@example.test", agentId: "missing-agent", find });
  assert.equal(missing.kind, "missing");

  const anonymous = await loadAgentSpace({ email: null, agentId: agent.agentId, find });
  assert.equal(anonymous.kind, "missing");
  assert.equal(calls.length, 1, "An anonymous visitor must never reach the agent lookup.");
});

test("the agent space rejects a malformed agent id before any lookup", async () => {
  let called = 0;
  const find = async () => {
    called += 1;
    return agent;
  };
  for (const agentId of ["", "not-a-uuid", "2f1c9d3e8b474a519f0c1d2e3f4a5b6c"]) {
    const result = await loadAgentSpace({ email: "owner@example.test", agentId, find });
    assert.equal(result.kind, "missing", agentId);
  }
  assert.equal(called, 0, "A malformed id must not query the database.");
});

test("the sidebar entries are serializable, ordered, and owned", () => {
  const entries = toAgentListEntries([
    { ...agent, createdAt: new Date("2026-11-26T09:00:00.000Z") },
    { ...agent, id: 8, agentId: "3a2b9d3e-8b47-4a51-9f0c-1d2e3f4a5b6c", name: "Second", createdAt: new Date("2026-11-25T09:00:00.000Z") },
  ]);

  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "Daily Briefer");
  assert.equal(entries[0].createdAt, "2026-11-26T09:00:00.000Z");
  assert.equal(typeof entries[0].createdAt, "string", "Entries cross the server/client boundary as strings.");
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), ["agentId", "agentImage", "createdAt", "name"]);
    assert.ok(!("userEmail" in entry), "The sidebar must not publish the owner's email.");
  }
});

test("the agent space view shows the saved name, avatar, and instructions", async () => {
  const { AgentSpaceView } = loadModule("components/custom/workspace/agent-space-view.tsx");
  const html = renderAgentView(AgentSpaceView, {
    agent: { ...agent, createdAt: agent.createdAt.toISOString() },
  });

  assert.match(html, /Daily Briefer/);
  assert.match(html, /Summarize my inbox every morning\./);
  assert.match(html, /api\.dicebear\.com\/10\.x\/gaze\/svg/);
  assert.equal((html.match(/<h1(?:\s|>)/g) ?? []).length, 1);
  assert.match(html, /aria-label="Open agent browser"/);
  assert.match(html, /aria-label="Agent browsers"/);
  assert.match(html, /Local Playwright/);
  assert.match(html, /Cloud Steel/);
  assert.doesNotMatch(html, /VM desktop|E2B|Desktop setup/i);
});

test("the agent space starts by loading owned history and explains saved instructions and restoration", async () => {
  const { AgentSpaceView } = loadModule("components/custom/workspace/agent-space-view.tsx");
  const html = renderAgentView(AgentSpaceView, {
    agent: { ...agent, description: null, createdAt: agent.createdAt.toISOString() },
  });

  assert.match(html, /Loading your saved conversation/i);
  assert.match(html, /Replies use your saved instructions/i);
  assert.match(html, /Recent chat restores when you return/i);
  assert.doesNotMatch(html, /Messages are not saved|Chat clears when you leave/i);
  assert.doesNotMatch(html, /Live AI replies are not available yet/i);
  assert.ok(!/undefined/.test(html), "A missing instruction must not render as 'undefined'.");
});

test("the sidebar agent list links to each saved agent and explains an empty list", async () => {
  const { AgentList } = loadModule("components/custom/workspace/agent-list.tsx");
  const populated = renderAgentView(AgentList, {
    agents: [{
      agentId: agent.agentId,
      name: "Daily Briefer",
      agentImage: agent.agentImage,
      createdAt: "2026-11-26T09:00:00.000Z",
    }],
  });
  assert.match(populated, /href="\/workspace\/2f1c9d3e-8b47-4a51-9f0c-1d2e3f4a5b6c"/);
  assert.match(populated, /Daily Briefer/);

  const empty = renderAgentView(AgentList, { agents: [] });
  assert.match(empty, /No agents yet/i);
});

test("the workspace not-found page offers a way back to the workspace", async () => {
  const { default: NotFound } = loadModule("app/workspace/not-found.tsx");
  const html = renderToStaticMarkup(React.createElement(NotFound));
  assert.match(html, /href="\/workspace"/);
  assert.match(html, /find that agent/i);
});

test("a chat error allows a fresh message while preserving composer guards", () => {
  assertButtonEnabled(renderComposer({ failed: true }), "Send message", true);
  for (const blocked of [
    { active: false }, { capacityReached: true }, { historyLoading: true },
    { historyUnavailable: true }, { draft: "   " },
  ]) {
    assertButtonEnabled(renderComposer({ failed: true, ...blocked }), "Send message", false);
  }
});

test("an active ordinary response offers Stop and an enabled correction", () => {
  const html = renderComposer({ pending: true, correctionAllowed: true, onStop() {} });
  assertButtonEnabled(html, "Stop", true);
  assertButtonEnabled(html, "Stop and send", true);
  assert.match(html, /Awaiting reply/);
  assert.doesNotMatch(html, /aria-label="Send message"/);
});

test("stopping locks both response controls until cancellation is confirmed", () => {
  for (const pending of [true, false]) {
    const html = renderComposer({ pending, stopping: true, correctionAllowed: true, onStop() {} });
    assertButtonEnabled(html, "Stop", false);
    assertButtonEnabled(html, pending ? "Stop and send" : "Send message", false);
    assert.match(html, /role="status"[^>]*>[\s\S]*?Stopping…/);
    assert.doesNotMatch(html, /Awaiting reply/);
  }
});

test("credential submission locks ordinary Send and omits generic Stop", () => {
  const html = renderComposer({ pending: true, correctionAllowed: false, onStop() {} });
  assertButtonEnabled(html, "Send message", false);
  assert.equal(renderedButton(html, "Stop"), undefined);
  assert.doesNotMatch(html, /Stop and send/);
});

test("question cards stay locked during errors, execution, and cancellation", () => {
  const interaction = {
    id: "portal-choice",
    questions: [{ id: "website", prompt: "Which portal should I open?", mode: "single", options: [
      { id: "student", label: "Student portal" }, { id: "university", label: "University website" },
    ] }],
  };
  assert.doesNotMatch(renderComposer({ interaction }), /<fieldset\b[^>]*\sdisabled(?:=|\s|>)/);
  for (const blocked of [{ failed: true }, { pending: true, correctionAllowed: true }, { stopping: true }]) {
    assert.match(renderComposer({ interaction, ...blocked }), /<fieldset\b[^>]*\sdisabled(?:=|\s|>)/);
  }
});

test("pending method and credential cards appear once in the composer and survive routine results", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const inputs = [
    { executionChoice: { id, summary: "Read current attendance.", timezone: "Asia/Kolkata", options: [
      { id: "automatic", label: "Act automatically", description: "Choose suitable tools.", available: true },
      { id: "playwright", label: "Local Playwright", description: "Use the local browser.", available: true },
      { id: "steel", label: "Cloud Steel", description: "Use the cloud browser.", available: true },
    ] }, marker: "data-agent-execution-choice-id" },
    { browserLogin: { id, provider: "steel", origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } }, marker: "data-agent-browser-login-id" },
  ];
  for (const { marker, ...input } of inputs) {
    const props = { agentId: agent.agentId, agent, active: true, example: false,
      messages: [{ id: "task", role: "user", text: "Read attendance." }, { id: "input", role: "assistant", text: "Provide your input.", ...input },
        { id: "routine", role: "assistant", text: "A separate routine finished.", source: { runId: "fixture-run", name: "Daily check" } }],
      pending: false, error: "", dirty: false, capacityReached: false, draft: "",
      onDraft() {}, onSend: () => true, onChooseExecution: () => true, onSubmitBrowserLogin: async () => ({ ok: true, continued: true }),
      onExample() {}, onRetry: () => true, onNewConversation() {} };
    const html = renderToStaticMarkup(React.createElement(ChatPanel, props));
    assert.equal((html.match(new RegExp(`${marker}="${id}"`, "g")) ?? []).length, 1);
    const dockIndex = html.indexOf(`data-agent-input-dock="${id}"`);
    assert.ok(dockIndex >= 0, "The pending card belongs to the composer enclosure.");
    assert.ok(html.indexOf(`${marker}="${id}"`) > dockIndex);
    assert.ok(html.indexOf(`${marker}="${id}"`) < html.indexOf('aria-label="Agent conversation"'));
    const superseded = renderToStaticMarkup(React.createElement(ChatPanel, { ...props,
      messages: [...props.messages, { id: "correction", role: "user", text: "Use another portal." }] }));
    assert.doesNotMatch(superseded, /data-agent-input-dock=/, "A later user turn must retire the old dock.");
    const replacedByReply = renderToStaticMarkup(React.createElement(ChatPanel, { ...props,
      messages: [...props.messages, { id: "replacement", role: "assistant", text: "This task has moved on." }] }));
    assert.doesNotMatch(replacedByReply, /data-agent-input-dock=/, "A later task reply must retire method and sign-in docks too.");
  }
});

test("chat error recovery explains how to continue within the same conversation", () => {
  const props = {
    agentId: agent.agentId, agent, active: true, example: false,
    messages: [{ id: "task", role: "user", text: "Fetch my attendance." }],
    pending: false, error: "The model provider took too long.", dirty: false,
    capacityReached: false, draft: "Use this student portal instead.",
    onDraft() {}, onSend: () => true, onExample() {}, onRetry: () => true, onNewConversation() {},
  };
  for (const retryable of [true, false]) {
    const html = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, retryable }));
    assertButtonEnabled(html, "Send message", true);
    assert.match(html, /send a new message or correction/i);
    assert.doesNotMatch(html, /then start a new conversation|Or start a new conversation|in the new conversation/);
    if (!retryable) assert.match(html, /actions that may have completed before repeating/);
  }
  const unavailable = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, retryable: false, errorReason: "execution-choice-unavailable" }));
  assert.match(unavailable, /Resend your full task here/);
  assertButtonEnabled(unavailable, "Send message", true);
});

test("scheduled sign-in uses the existing inline CAPTCHA stepper and only the current challenge stays actionable", () => {
  const challenge = { id: "22222222-2222-4222-8222-222222222222", provider: "steel", origin: "https://portal.example.test", siteLabel: "Student portal", captcha: { kind: "image" } };
  const scheduled = { id: 1, role: "assistant", text: "Sign in before the next scheduled run.", source: { type: "routine", runId: "fixture-run", name: "Attendance" }, browserLogin: challenge };
  const props = { agentId: agent.agentId, agent, active: true, example: false, messages: [scheduled], pending: false, error: "", dirty: false, capacityReached: false, draft: "",
    onDraft() {}, onSend: () => true, onSubmitBrowserLogin: async () => ({ ok: true, verificationRequired: false, continued: false }), onContinueBrowserLogin: () => true,
    onExample() {}, onRetry: () => true, onNewConversation() {} };
  const card = (html, id) => [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(([form]) => form).find(form => form.includes(`data-agent-browser-login-id="${id}"`));
  const html = renderToStaticMarkup(React.createElement(ChatPanel, props));
  assert.ok(card(html, challenge.id), "Scheduled source must render the same secure sign-in form.");
  assert.match(card(html, challenge.id), /aria-label="Sign-in steps"/);
  assert.match(card(html, challenge.id), /CAPTCHA/);
  assert.doesNotMatch(card(html, challenge.id), /This sign-in request has been replaced/);
  const stopped = renderToStaticMarkup(React.createElement(ChatPanel, { ...props,
    error: "Stopped. Check any previously submitted action.", retryable: false }));
  assert.doesNotMatch(card(stopped, challenge.id), /<fieldset\b[^>]*\bdisabled=/,
    "A stopped chat task must not disable a newer routine's secure sign-in card.");
  assert.match(stopped, /Stopped\. Check any previously submitted action\./,
    "The prior task's uncertainty remains visible.");
  for (const lock of [{ pending: true }, { stopping: true }, { active: false }, { historyLoading: true }, { historyError: "Reload history." }]) {
    const locked = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, ...lock }));
    assert.match(card(locked, challenge.id), /<fieldset\b[^>]*\bdisabled=/);
  }
  assert.doesNotMatch(html, /data-agent-input-dock=/, "A scheduled card stays inline, outside the composer dock.");
  assert.ok(html.indexOf(`data-agent-browser-login-id="${challenge.id}"`) < html.indexOf('aria-label="Agent conversation"'));
  const unrelated = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, messages: [scheduled, { id: 2, role: "assistant", text: "Another routine finished.", source: { type: "routine", runId: "other-run", name: "Other routine" } }] }));
  assert.doesNotMatch(card(unrelated, challenge.id), /This sign-in request has been replaced/);
  const replacement = { ...scheduled, id: 2, browserLogin: { ...challenge, id: "33333333-3333-4333-8333-333333333333" } };
  const newer = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, messages: [scheduled, replacement] }));
  assert.match(card(newer, challenge.id), /This sign-in request has been replaced/);
  assert.doesNotMatch(card(newer, replacement.browserLogin.id), /This sign-in request has been replaced/);
  const ordinary = { id: 2, role: "assistant", text: "Sign in for the current chat task.", browserLogin: challenge };
  const scheduledAfterChat = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, messages: [
    { id: 1, role: "user", text: "Check my portal." }, ordinary, { ...replacement, id: 3 },
  ] }));
  assert.match(card(scheduledAfterChat, challenge.id), /This sign-in request has been replaced/);
  assert.doesNotMatch(card(scheduledAfterChat, replacement.browserLogin.id), /This sign-in request has been replaced/);
  assert.doesNotMatch(scheduledAfterChat, /data-agent-input-dock=/, "A newer scheduled challenge replaces the old chat sign-in dock.");
  const userTurn = renderToStaticMarkup(React.createElement(ChatPanel, { ...props, messages: [scheduled, { id: 2, role: "user", text: "Use another website." }] }));
  assert.match(card(userTurn, challenge.id), /This sign-in request has been replaced/);
});
