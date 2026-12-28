import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { explicitRoutinePlanningRequest, isRoutinePlanningAnswer, isRoutineTaskConversionRequest } = loadModule("lib/agent-execution-intent.ts");
const { buildAgentInstructions } = loadModule("lib/agent-behavior.ts");
const { applyRoutineDefaults, asksForLocalZone } = loadModule("lib/agent-routine-planning.ts");

test("timed work becomes a proposal without treating a time in the payload as a start time", () => {
  for (const text of ["Do this at 7pm.", "Please do it at 21:05", "Every weekday at 8 AM send the digest.",
    "Check my attendance every morning", "At noon open the portal.", "Can you email the team at 8 pm?",
    "Please use Cloud Steel to check attendance at 7:30 PM.", "Using Playwright, do it at noon.",
    "Use the Steel browser to open my portal every morning.", "Every weekday at 8 am, summarize my calendar."])
    assert.equal(explicitRoutinePlanningRequest(text), true, text);
  for (const text of ["Book a meeting at 8 pm", "Check my daily report", "Send the message 'see you at 5pm'",
    "Do this now.", "Check the train at 10:22", "Did it run at 09:00?", "Don't check the portal at noon.",
    "Use Steel to book a meeting at 8 am.", "Use Playwright to check my calendar for a meeting at noon.",
    "Use Steel to send the text 'visit me at 9 am'."])
    assert.equal(explicitRoutinePlanningRequest(text), false, text);
  assert.equal(isRoutineTaskConversionRequest("Do this at 19:30"), true);
});

test("a leading time or recurrence can schedule a previously described task", () => {
  for (const text of ["At 7 pm do this", "At 7:30pm, repeat that.", "Every weekday do it", "Each morning, run this.",
    "Tomorrow at 7pm do this", "Today at 19:00, run it.", "Do this at 7pm. Do not execute it now.",
    "Do this at 7pm, don't run it now."])
    assert.equal(isRoutineTaskConversionRequest(text), true, text);
  for (const text of ["At 7pm did you do this?", "Every weekday I do this.", "Do this now and repeat it at 7pm.",
    "Do not run this now or at 7pm.", "Do this at 7pm and start now.", "Don't run this at 7pm."])
    assert.equal(explicitRoutinePlanningRequest(text), false, text);
});

test("scheduled calendar summaries stay separate from calendar search criteria", () => {
  for (const text of ["Summarize my calendar every morning", "Check my calendar every weekday at 8 am",
    "At 7:30pm, summarize my calendar.", "Check my attendance each morning.", "Summarize my calendar tomorrow at 7pm."])
    assert.equal(explicitRoutinePlanningRequest(text), true, text);
  for (const text of ["Check my calendar for a meeting at 7:30pm.", "Check my calendar for meetings every Monday",
    "Check my calendar at 8 am for a booking.", "Book my flight at 7:30pm.", "Check my daily calendar.",
    "Check my calendar for a meeting tomorrow at 7pm."])
    assert.equal(explicitRoutinePlanningRequest(text), false, text);
});

test("short time corrections stay with the current unsaved routine, not an unrelated task", () => {
  const correction = (content, first = "Create a routine to open my portal.") => [
    { role: "user", content: first }, { role: "assistant", content: "What time?" }, { role: "user", content },
  ];
  for (const text of ["Actually, 8 pm", "Make it 19:05 instead", "Change it to 08:30 on weekdays.", "Tomorrow at noon",
    "Every day at 8 am", "7 pm every day", "at 7pm IST", "at 8:30 pm local time", "At 07:00 on Wednesdays",
    "Every weekday at 7:30pm Asia/Kolkata"])
    assert.equal(isRoutinePlanningAnswer(correction(text)), true, text);
  for (const text of ["Change it to 7pm and run it now", "Look up 7 pm flights", "Cancel the routine.",
    "7 pm IST and send it now", "At 7pm every day, cancel this task"])
    assert.equal(isRoutinePlanningAnswer(correction(text)), false, text);
  assert.equal(isRoutinePlanningAnswer(correction("8 pm", "Book my train.")), false);
});

test("local defaults respect midnight, DST gaps, selected weekdays, explicit dates and saved edits", () => {
  const once = { frequency: "once", time: "02:30", days: [], monthDay: null };
  const defaults = { now: new Date("2026-03-08T06:30:00Z"), timezone: "America/New_York", provider: "playwright" };
  const resolve = (fields, changes = {}) => applyRoutineDefaults({ schedule: { ...once, ...fields } }, { ...defaults, ...changes }).schedule;
  assert.equal(resolve({}).startDate, "2026-03-09", "New York skips the spring-forward gap");
  assert.equal(resolve({ time: "03:00" }).startDate, "2026-03-08");
  assert.equal(resolve({ timezone: "Asia/Kolkata", time: "00:05" }, { now: new Date("2026-03-08T18:31:00Z") }).startDate, "2026-03-09");
  assert.equal(resolve({ frequency: "weekly", days: [2], repeatEvery: 3 }).startDate, "2026-03-10");
  assert.equal(resolve({ frequency: "monthly", monthDay: 31, time: "12:00" }, { now: new Date("2026-04-01T10:00:00Z") }).startDate, "2026-05-31");
  assert.equal(resolve({ startDate: "2020-01-01" }).startDate, "2020-01-01", "Never silently move an explicit date");
  assert.equal(resolve({}, { savedStartDate: "2021-02-14" }).startDate, "2021-02-14");
  assert.equal(resolve({ timezone: "Invalid/Zone" }).timezone, "Invalid/Zone", "Malformed explicit zone must still fail validation");
  assert.equal(asksForLocalZone({ prompt: "Which time zone should I use?" }), true);
  assert.equal(asksForLocalZone({ prompt: "Could you confirm your local timezone?" }), true);
  assert.equal(asksForLocalZone({ prompt: "What is your browser's time zone?" }), true);
  assert.equal(asksForLocalZone({ prompt: "What timezone and start time should I use?" }), false);
  assert.equal(asksForLocalZone({ prompt: "Which timezone applies to the recipient?" }), false);
  assert.equal(asksForLocalZone({ prompt: "Which timezone should I use, PST or EST?" }), false);
});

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
