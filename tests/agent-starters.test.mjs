import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const suggestions = [
  { title: "Check my attendance", prompt: "Open my GLA portal and show my attendance by subject." },
  { title: "Schedule attendance checks", prompt: "Help me set up a routine to check my GLA attendance." },
  { title: "Find subjects needing attention", prompt: "Compare my attendance by subject and ask which target to use." },
];

test("model suggestions must contain exactly three distinct usable title and prompt pairs", () => {
  const { parseAgentStarters } = loadModule("lib/agent-starters.ts");
  assert.deepEqual(plain(parseAgentStarters(suggestions)), suggestions);
  for (const malformed of [null, {}, [], suggestions.slice(0, 2), [...suggestions, suggestions[0]],
    [{ ...suggestions[0], title: " " }, ...suggestions.slice(1)],
    [suggestions[0], { ...suggestions[1], title: "check MY attendance" }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], title: "Check my attendance!" }, suggestions[2]],
    [{ ...suggestions[0], title: "Plan My Balcony Herb Garden" }, { ...suggestions[1], title: "Plan a balcony herb garden" }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], title: "Plan my day" }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], prompt: "Check this." }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], secret: "not for display" }, suggestions[2]],
    [suggestions[0], { ...suggestions[1], prompt: suggestions[0].prompt.toUpperCase() }, suggestions[2]],
    [{ ...suggestions[0], title: "x".repeat(1000) }, ...suggestions.slice(1)],
    [{ ...suggestions[0], prompt: 42 }, ...suggestions.slice(1)],
  ]) assert.equal(parseAgentStarters(malformed), null);
});

test("cache signatures invalidate changed agent details", () => {
  const { agentStarterSignature } = loadModule("lib/agent-starters.ts");
  assert.equal(agentStarterSignature({ name: " GLA ", description: " Attendance " }), agentStarterSignature({ name: "GLA", description: "Attendance" }));
  assert.notEqual(agentStarterSignature({ name: "GLA", description: "Attendance" }), agentStarterSignature({ name: "GLA", description: "Results" }));
});
