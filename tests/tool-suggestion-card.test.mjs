import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const hooks = loadModule("hooks/use-agent-tools.ts");
const { ToolSuggestionCard } = loadModule("components/custom/agent-space/tool-suggestion-card.tsx");

test("a suggestion replaces its old authorization guidance after verified connection without replaying the request", (t) => {
  const staleReason = "GitHub is enabled for this agent and currently needs account authorization.";
  const tool = { slug: "github", name: "GitHub", description: "Repository access", reason: staleReason };
  let changes = 0;
  let snapshot = { state: { tools: [{ ...tool, category: "Developer", isActive: true, enabled: true, connected: false, connectionStatus: "NOT_CONNECTED" }], configured: true, connectionError: "" },
    loading: false, busy: null, error: "", authorization: null, refresh() {}, change() { changes++; } };
  t.mock.method(hooks, "useAgentTools", () => snapshot);
  const render = () => renderToStaticMarkup(React.createElement(ToolSuggestionCard, { agentId: "owned-agent", tool }));

  const before = render();
  assert.ok(before.includes(staleReason));
  assert.match(before, />Connect GitHub<\/button>/);

  snapshot = { ...snapshot, state: { ...snapshot.state, tools: [{ ...snapshot.state.tools[0], connected: true, connectionStatus: "ACTIVE" }] } };
  const after = render();
  assert.match(after, /GitHub is connected and ready for this agent\./);
  assert.doesNotMatch(after, /currently needs account authorization|>Connect GitHub<\/button>|Authorize GitHub/);
  assert.match(after, /Disconnect GitHub/);
  assert.equal(changes, 0, "A readiness update must never initiate consent or execute the original task.");
});

test("a ready tool without account authorization does not offer an account disconnect", (t) => {
  const tool = { slug: "public-data", name: "Public data", description: "Public sources", reason: "Connect your account to continue." };
  t.mock.method(hooks, "useAgentTools", () => ({
    state: { tools: [{ ...tool, category: "Research", isActive: true, enabled: true, connected: true, connectionStatus: "NO_AUTH" }], configured: true, connectionError: "" },
    loading: false, busy: null, error: "", authorization: null, refresh() {}, change() {},
  }));
  const html = renderToStaticMarkup(React.createElement(ToolSuggestionCard, { agentId: "owned-agent", tool }));
  assert.match(html, /Public data is ready for this agent\. No account connection is needed\./);
  assert.match(html, /Ready · No account needed/);
  assert.doesNotMatch(html, /Connect your account|Connect Public data|Disconnect Public data/);
});

test("revalidating a connected suggestion preserves its status and does not show checking feedback", (t) => {
  const tool = { slug: "notion", name: "Notion", description: "Pages", reason: "Connect Notion to continue." };
  t.mock.method(hooks, "useAgentTools", () => ({
    state: { tools: [{ ...tool, category: "Knowledge", isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE" }], configured: true, connectionError: "" },
    loading: false, refreshing: true, busy: null, error: "", authorization: null, refresh() {}, change() {},
  }));
  const html = renderToStaticMarkup(React.createElement(ToolSuggestionCard, { agentId: "owned-agent", tool }));
  assert.match(html, /Notion is connected and ready/);
  assert.match(html, /Enabled · Connected/);
  assert.match(html, /src="\/integrations\/notion.svg"/);
  assert.doesNotMatch(html, /Checking|Loading connection|Connect Notion to continue|>Connect Notion<\/button>/);
});
