import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { applyRoutineSchedulePreset, toggleRoutineWeekday, routineScheduleIssues, routineScheduleUpdateProposal } = loadModule("lib/routine-schedule-editor.ts");
const { routineScheduleSchema, parseRoutineProposal } = loadModule("lib/agent-routine.ts");
const { sameRoutineSchedule, validateUpdateRoutineInput } = loadModule("lib/agent-routines-validation.ts");
const { RoutineWeekdayBoxes, RoutineScheduleEditor } = loadModule("components/custom/agent-space/routine-schedule-editor.tsx");
const plain = (value) => JSON.parse(JSON.stringify(value));
const schedule = { frequency: "daily", startDate: "2030-11-30", time: "09:00", timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null };
const saved = { routineId: "22222222-2222-4222-8222-222222222222", agentId: "11111111-1111-4111-8111-111111111111", name: "Daily brief", goal: "Track progress", instructions: "Read updates and summarize blockers.", tools: [], schedule, version: "100", isActive: true, nextRunAt: "2030-12-01T03:30:00Z", createdAt: "2026-11-30T00:00:00Z" };

test("daily presets select all seven days and alarm-style deselection changes the validated schedule", () => {
  const daily = applyRoutineSchedulePreset({ ...schedule, days: [1] }, "daily");
  assert.deepEqual(plain(daily.days), [0, 1, 2, 3, 4, 5, 6]);
  const withoutTuesday = toggleRoutineWeekday(daily, 2);
  assert.deepEqual(plain(withoutTuesday.days), [0, 1, 3, 4, 5, 6]);
  assert.equal(routineScheduleSchema.safeParse(withoutTuesday).success, true);
  assert.equal(sameRoutineSchedule(daily, withoutTuesday), false);
  assert.deepEqual(plain(toggleRoutineWeekday(withoutTuesday, 2).days), plain(daily.days));
  assert.deepEqual(plain(daily.days), [0, 1, 2, 3, 4, 5, 6], "Editing never mutates the earlier draft.");
});

test("presets normalize weekday and monthly fields without losing the chosen date, time or zone", () => {
  for (const [preset, frequency, days, monthDay] of [["weekdays", "weekly", [1, 2, 3, 4, 5], null], ["weekends", "weekly", [0, 6], null], ["once", "once", [], null], ["monthly", "monthly", [], 30]]) {
    const value = applyRoutineSchedulePreset(schedule, preset);
    assert.equal(value.frequency, frequency); assert.deepEqual(plain(value.days), days); assert.equal(value.monthDay, monthDay);
    assert.equal(value.startDate, schedule.startDate); assert.equal(value.time, schedule.time); assert.equal(value.timezone, schedule.timezone);
    assert.equal(routineScheduleSchema.safeParse(value).success, true);
  }
});

test("invalid empty weekday selections, repeat intervals and date ranges cannot be saved", () => {
  const now = new Date("2026-11-30T00:00:00Z");
  assert.match(routineScheduleIssues({ ...schedule, days: [] }, now)[0], /at least one day/);
  for (const fields of [{ repeatEvery: 0 }, { repeatEvery: 53 }, { repeatEvery: 1.5 }, { endDate: "2030-02-30" }, { endDate: "2030-11-29" }]) {
    assert.equal(routineScheduleSchema.safeParse({ ...schedule, ...fields }).success, false);
  }
  assert.equal(routineScheduleSchema.safeParse({ ...schedule, repeatEvery: 2, endDate: "2030-12-31" }).success, true);
  assert.equal(routineScheduleSchema.safeParse({ ...schedule, frequency: "once", days: [], repeatEvery: 2 }).success, false);
});

test("older schedules keep every-one behavior and optional timing fields survive validation", () => {
  assert.equal(sameRoutineSchedule(schedule, { ...schedule, repeatEvery: 1 }), true);
  assert.equal(sameRoutineSchedule(schedule, { ...schedule, repeatEvery: 2 }), false);
  assert.equal(sameRoutineSchedule(schedule, { ...schedule, endDate: "2030-12-31" }), false);
  const desired = { ...schedule, repeatEvery: 2, endDate: "2030-12-31", days: [1, 3] };
  const proposal = routineScheduleUpdateProposal(saved, desired);
  assert.equal(parseRoutineProposal(proposal).schedule.repeatEvery, 2);
  const parsed = validateUpdateRoutineInput({ agentId: saved.agentId, routineId: saved.routineId, expectedVersion: saved.version, routine: proposal });
  assert.deepEqual(plain(parsed.routine.schedule), desired);
  assert.equal(parsed.expectedVersion, "100"); assert.equal(parsed.routine.instructions, saved.instructions);
});

test("day controls distinguish Tuesday and Thursday accessibly and display all daily selections", () => {
  const html = renderToStaticMarkup(React.createElement(RoutineWeekdayBoxes, { schedule, onChange() {} }));
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 7);
  assert.match(html, /aria-label="Tuesday"/); assert.match(html, /aria-label="Thursday"/);
  const letters = [...html.matchAll(/<button[^>]*>([MTWFS])<\/button>/g)].map((match) => match[1]);
  assert.deepEqual(letters, ["M", "T", "W", "T", "F", "S", "S"]);
  const changed = renderToStaticMarkup(React.createElement(RoutineWeekdayBoxes, { schedule: toggleRoutineWeekday(schedule, 2), onChange() {} }));
  assert.match(changed, /aria-label="Tuesday" aria-pressed="false"/);
  const editor = renderToStaticMarkup(React.createElement(RoutineScheduleEditor, { schedule, onChange() {} }));
  assert.match(editor, /Schedule options/); assert.match(editor, /Repeat interval/); assert.match(editor, /Time zone/); assert.match(editor, /Next run:/);
});
