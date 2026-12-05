import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const hooks = loadModule("hooks/use-agent-tools.ts");
const { ToolsTab } = loadModule("components/custom/agent-space/tools-tab.tsx");
const tool = (slug, changes = {}) => ({ slug, name: slug, description: "Integration fixture", category: "General", isActive: true, enabled: true, connected: true, connectionStatus: "ACTIVE", ...changes });
const snapshot = (tools, changes = {}) => ({ state: { tools, configured: true, connectionError: "" }, loading: false, busy: null, error: "", authorization: null, refresh() {}, change() {}, ...changes });
const render = () => renderToStaticMarkup(React.createElement(ToolsTab, { prefix: "fixture", agentId: "owned-agent" }));

test("Tools defaults to verified connected apps and keeps integration management reachable without reconnecting ready accounts", (t) => {
  t.mock.method(hooks, "useAgentTools", () => snapshot([
    tool("GitHub", { slug: "github" }),
    tool("public-data", { connectionStatus: "NO_AUTH" }),
    tool("disabled", { enabled: false }),
    tool("disconnected", { connected: false, connectionStatus: "NOT_CONNECTED" }),
    tool("unknown", { connected: false, connectionStatus: "UNKNOWN" }),
    tool("contradictory", { connected: true, connectionStatus: "UNKNOWN" }),
    tool("retired", { isActive: false }),
  ]));
  const html = render();
  assert.match(html, /aria-label="Connected tools"/);
  assert.match(html, /data-tools-tab-slug="github"/);
  assert.match(html, /data-tools-tab-slug="public-data"/);
  assert.doesNotMatch(html, /data-tools-tab-slug="(?:disabled|disconnected|unknown|contradictory|retired)"/);
  assert.match(html, /aria-expanded="false" aria-controls="fixture-tool-inventory"/);
  assert.match(html, />Manage integrations<\/button>/);
  assert.doesNotMatch(html, />Connect GitHub<\/button>|>Connect public-data<\/button>|Disconnect public-data/);
  assert.match(html, /Ready · No account needed/);
});

test("an unverified connection inventory stays factual and leaves refresh and management available", (t) => {
  t.mock.method(hooks, "useAgentTools", () => snapshot([tool("github", { connected: false, connectionStatus: "UNKNOWN" })]));
  const html = render();
  assert.match(html, /Connected tools could not be verified/);
  assert.match(html, /aria-label="Refresh tool connections"/);
  assert.match(html, />Manage integrations<\/button>/);
  assert.doesNotMatch(html, /No connected tools yet|data-tools-tab-slug="github"/);
});

test("background refresh keeps connected tools visible without checking text or reconnect controls", (t) => {
  t.mock.method(hooks, "useAgentTools", () => snapshot([tool("GitHub", { slug: "github" })], { refreshing: true }));
  const html = render();
  assert.match(html, /data-tools-tab-slug="github"/);
  assert.match(html, />Connected<\/p>/);
  assert.doesNotMatch(html, /Checking|Loading your tools|>Connect GitHub<\/button>/);
});
