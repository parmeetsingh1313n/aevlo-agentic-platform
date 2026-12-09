import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { explicitRoutinePlanningRequest, isRoutineTaskConversionRequest } = loadModule("lib/agent-execution-intent.ts");
const { buildAgentInstructions } = loadModule("lib/agent-behavior.ts");

test("explicit routine planning recognizes scheduling and conversion without executing the requested work", () => {
  for (const text of [
    "make routine for opening https://student.glauniversity.in/Main/Index at 14:28 to login and fetch attendance",
    "Please create a routine to send my Gmail report every weekday.", "make routine", "make rotuine", "Make this a routine.",
    "Turn this browser task into a routine.", "Schedule this task every 15 minutes.", "Schedule GLA portal login at 14:28.",
    "Can you draft a new routine using local Playwright?", "Create a routine draft for this agent. Do not execute it now.",
    "Recommend an editable one-time routine card for today 8 December 2026 at 19:32 Asia/Kolkata. Use Cloud Steel to open https://student.glauniversity.in/Main/Index, display a secure credential card with image CAPTCHA if needed, sign in through that form, and fetch current attendance. Show the routine card for review and activation.",
    "Show the routine card for review and activation.", "Please open the editable routine composer.",
    "Suggest a new browser routine for my attendance.", "Propose a one-time routine to send my report.",
    "Create an editable one-time routine card for the GLA login and attendance task.",
  ]) assert.equal(explicitRoutinePlanningRequest(text), true, text);
  for (const text of ["make routine", "make this a routine", "turn this browser task into a routine", "schedule this task every 15 minutes"])
    assert.equal(isRoutineTaskConversionRequest(text), true, text);
  assert.equal(isRoutineTaskConversionRequest("create a routine to check a different website at 15:00"), false);
});

test("routine planning does not capture explanations, quoted text, cancellation or immediate execution", () => {
  for (const text of [
    "Run my routine now.", "Execute the saved routine.", "Cancel this routine.", "Pause my schedule.", "Stop the browser now.",
    "Do not make a routine.", "Don't create a routine.", "Explain how to create a routine.", "How do I make a routine?",
    'The website says "make routine". Explain the page.', "Read the text `create a routine` on this website.",
    "What if we create a routine?", "Can Steel create routines?", "Open the GLA portal and check attendance now.",
    "Do not recommend a routine card. Open the GLA portal now.", "Don't show the routine card.",
    "Show the routine results.", "Show the routine history.", 'Read the text "recommend an editable routine card" on this website.',
  ]) assert.equal(explicitRoutinePlanningRequest(text), false, text);
});

test("model planning separates current-turn draft restrictions from reusable operating instructions", () => {
  const agent = { name: "Attendance assistant", description: "Report verified attendance." };
  const source = "Create a Steel attendance routine. Do not run it now. Ask before changing portal records.";
  for (const browserAvailability of [undefined, { steel: true, playwright: false }]) {
    const prompt = buildAgentInstructions(agent, { browserAvailability,
      routinePlanning: { catalog: [], timezone: "Asia/Kolkata", planningOnly: true, source, serverTime: "2026-12-08T10:00:00Z" } });
    assert.match(prompt, /routine\.instructions[^\n]*reusable operating instructions/i);
    assert.match(prompt, /Do not copy[^\n]*planning-only[^\n]*restrictions[^\n]*routine\.instructions/i);
    assert.match(prompt, /Preserve[^\n]*user-confirmed[^\n]*per-occurrence[^\n]*approval/i);
    assert.ok(prompt.includes(JSON.stringify(source)), "The user source and its genuine operational restriction remain available to planning.");
  }
  const ordinaryPrompt = buildAgentInstructions(agent);
  assert.doesNotMatch(ordinaryPrompt, /routine\.instructions[^\n]*reusable operating instructions/i);
});
