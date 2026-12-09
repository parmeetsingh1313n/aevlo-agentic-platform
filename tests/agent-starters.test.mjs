import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const suggestions = [
  { title: "Check my attendance", prompt: "Open my GLA portal and show my attendance by subject." },
  { title: "Schedule attendance checks", prompt: "Help me set up a routine to check my GLA attendance." },
  { title: "Find subjects needing attention", prompt: "Compare my attendance by subject and ask which target to use." },
];

test("only agents without useful name or description skip model personalization", () => {
  const { hasAgentStarterContext } = loadModule("lib/agent-starters.ts");
  for (const details of [
    { name: "Agent", description: "" },
    { name: " Agent 2 ", description: "   " },
    { name: "New agent", description: "" },
  ]) assert.equal(hasAgentStarterContext(details), false);
  for (const details of [
    { name: "GLA Attendance", description: "" },
    { name: "Agent", description: "Track GLA attendance by subject." },
    { name: "GLA Attendance", description: "Track attendance." },
  ]) assert.equal(hasAgentStarterContext(details), true);
});

test("model suggestions must contain exactly three distinct usable title and prompt pairs", () => {
  const { parseAgentStarters } = loadModule("lib/agent-starters.ts");
  assert.deepEqual(plain(parseAgentStarters(suggestions)), suggestions);
  for (const malformed of [null, {}, [], suggestions.slice(0, 2), [...suggestions, suggestions[0]],
    [{ ...suggestions[0], title: " " }, ...suggestions.slice(1)],
    [suggestions[0], { ...suggestions[1], title: "check MY attendance" }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], prompt: suggestions[0].prompt.toUpperCase() }, suggestions[2]],
    [{ ...suggestions[0], title: "x".repeat(1000) }, ...suggestions.slice(1)],
    [{ ...suggestions[0], prompt: 42 }, ...suggestions.slice(1)],
  ]) assert.equal(parseAgentStarters(malformed), null);
});

test("defaults remain usable composer prompts and cache signatures invalidate changed agent details", () => {
  const { DEFAULT_AGENT_STARTERS, agentStarterSignature } = loadModule("lib/agent-starters.ts");
  assert.deepEqual(plain(DEFAULT_AGENT_STARTERS).map((item) => item.title), ["Plan my day", "Make a clear brief", "Explore an idea"]);
  assert.ok(DEFAULT_AGENT_STARTERS.every((item) => item.prompt.length > item.title.length));
  assert.equal(agentStarterSignature({ name: " GLA ", description: " Attendance " }), agentStarterSignature({ name: "GLA", description: "Attendance" }));
  assert.notEqual(agentStarterSignature({ name: "GLA", description: "Attendance" }), agentStarterSignature({ name: "GLA", description: "Results" }));
});
