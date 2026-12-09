import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { ChatHeader } = loadModule("components/custom/agent-space/chat-header.tsx");
const props = { agent: { name: "Attendance", description: "", agentImage: "/fixture-avatar.svg" }, dirty: false,
  active: true, onToggle() {}, onClear() {}, onConfigure() {}, onSchedule() {} };

test("chat header provides direct routine creation instead of the active-chat switch", () => {
  const html = renderToStaticMarkup(React.createElement(ChatHeader, props));
  assert.match(html, /Schedule routine/);
  assert.doesNotMatch(html, /role="switch"|Chat active|Activate conversation/);
});

test("paused conversation can still be resumed after replacing its header switch", () => {
  const html = renderToStaticMarkup(React.createElement(ChatHeader, { ...props, active: false }));
  assert.match(html, /Resume chat/);
  assert.match(html, /Schedule routine/);
});
