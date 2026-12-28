import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createManualRoutineDraft, routineSeed } = loadModule("lib/routine-draft.ts");
const now = new Date("2026-12-08T08:53:00.000Z");
const base = { now, timezone: "Asia/Kolkata", id: "11111111-1111-4111-8111-111111111111" };

test("Schedule carries the real task through picker replies and a separate timing request", () => {
  const original = "Check the student portal for attendance";
  const messages = [
    { role: "user", text: original },
    { role: "assistant", text: "Select a browser", executionChoice: {} },
    { role: "user", text: "Should I use Playwright or Steel?" },
    { role: "assistant", text: "Here are the options", executionChoice: {} },
    { role: "user", text: "Steel" },
    { role: "assistant", text: "Opened the portal.", executionPreference: "steel" },
  ];
  const draft = (composer) => createManualRoutineDraft({ ...base, ...routineSeed(messages, composer) });
  assert.equal(draft("").instructions, original);
  const followup = draft("Do this at 7pm America/New_York");
  assert.equal(followup.goal, original);
  assert.equal(followup.browser.provider, "steel");
  assert.equal(followup.schedule.time, "19:00");
  assert.equal(followup.schedule.timezone, "America/New_York");
  const next = "Check this other report at noon";
  assert.equal(draft(next).instructions, next);
  messages.push({ role: "user", text: "Do this at 7pm" });
  assert.equal(draft("").instructions, original);
  assert.equal(draft("").schedule.time, "19:00");
  assert.equal(routineSeed([{ role: "user", text: "Steel" }], "").text, "Steel");
});

test("manual browser drafts prefill requested time and provider without scheduling or execution authority", () => {
  const text = "make routine for opening https://student.glauniversity.in/Main/Index at 14:28 to login into it and fetch attendance data";
  const draft = createManualRoutineDraft({ ...base, text, provider: "steel" });
  assert.equal(draft.goal, text);
  assert.equal(draft.instructions, text);
  assert.equal(draft.schedule.time, "14:28");
  assert.equal(draft.schedule.startDate, "2026-12-08");
  assert.equal(draft.schedule.frequency, "once");
  assert.equal(draft.schedule.timezone, "Asia/Kolkata");
  assert.equal(draft.browser.provider, "steel");
  assert.equal(draft.browser.timeoutSeconds, 300);
  assert.equal(Object.hasOwn(draft.browser, "binding"), false);
  assert.equal(draft.tools.length, 0);
  assert.equal(draft.isActive, undefined);
  assert.equal(draft.executionTask, undefined);
});

test("the Schedule button recognizes spoken clock times, local dates and weekday recurrence", () => {
  const schedule = (text, options = {}) => createManualRoutineDraft({ ...base, text, ...options }).schedule;
  assert.equal(schedule("Do this at 7pm").time, "19:00");
  assert.equal(schedule("Check the report at 12 am").time, "00:00");
  assert.equal(schedule("Check the portal at noon").time, "12:00");
  assert.equal(schedule("Check the portal tomorrow at 7:30pm").startDate, "2026-12-09");
  assert.equal(schedule("Send the update today at midnight").startDate, "2026-12-08");
  const weekday = schedule("Check attendance every weekday at 8 am", { now: new Date("2026-12-11T08:53:00Z") });
  assert.equal(weekday.startDate, "2026-12-14");
  assert.equal(weekday.frequency, "weekly");
  assert.deepEqual([...weekday.days], [1, 2, 3, 4, 5]);
  assert.equal(schedule("Do it every day at 8:00").frequency, "daily");
  assert.equal(schedule("Read my daily report").frequency, "once");
  assert.equal(schedule("Send the text 'Meet me at 7pm'").time, "14:33");
  const dst = schedule("Run this at 2:30am", { timezone: "America/New_York", now: new Date("2026-03-08T06:30:00Z") });
  assert.equal(dst.startDate, "2026-03-09");
});

test("an explicit time zone controls the local date while message contents never override the browser", () => {
  const schedule = (text, options = {}) => createManualRoutineDraft({ ...base, text, ...options }).schedule;
  const zoned = schedule("Check the report at 7am America/New_York");
  assert.equal(zoned.timezone, "America/New_York");
  assert.equal(zoned.startDate, "2026-12-08");
  assert.equal(zoned.time, "07:00");
  assert.equal(schedule("Send this tomorrow at 9am America/New_York", { now: new Date("2026-12-08T02:00:00Z") }).startDate, "2026-12-08");
  assert.equal(schedule("Do this at 8pm UTC.").timezone, "UTC");
  assert.equal(schedule("Run at 7pm America/Argentina/Buenos_Aires").timezone, "America/Argentina/Buenos_Aires");
  for (const text of ["Send the text '7pm America/New_York'", "Send “7pm America/New_York”",
    "Read https://example.org/America/New_York at 9am", "Check the report at 7am Invalid/Zone"])
    assert.equal(schedule(text).timezone, "Asia/Kolkata", text);
});

test("manual defaults cross the local midnight and keep connected-tool drafts separate", () => {
  const draft = createManualRoutineDraft({ ...base, text: "Send the report", now: new Date("2026-12-08T18:25:00.000Z") });
  assert.equal(draft.schedule.startDate, "2026-12-09");
  assert.equal(draft.schedule.time, "00:05");
  assert.equal(draft.browser, undefined);
  const local = createManualRoutineDraft({ ...base, text: "Read attendance at 14:20", provider: "playwright" });
  assert.equal(local.browser.provider, "playwright");
  assert.equal(local.schedule.startDate, "2026-12-09");
  assert.equal(local.schedule.time, "14:20");
});

test("explicit past dates remain editable, and empty or credential-only drafts cannot invent a task", () => {
  const draft = createManualRoutineDraft({ ...base, text: "Read attendance on 2026-12-07 at 14:28", provider: "steel" });
  assert.equal(draft.schedule.startDate, "2026-12-07");
  assert.equal(createManualRoutineDraft({ ...base, text: "" }).goal, "");
  const secret = createManualRoutineDraft({ ...base, text: "username: account-test password: private-fixture-secret", provider: "steel" });
  assert.equal(secret.goal, "");
  assert.equal(secret.instructions, "");
});
