import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { nextRoutineRun } = loadModule("lib/routine-schedule.ts");
const base = { frequency: "daily", startDate: "2026-11-30", time: "08:00", timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null };
const next = (schedule, now) => nextRoutineRun({ ...base, ...schedule }, new Date(now))?.toISOString() ?? null;

test("next run honors local time, start date, and allowed weekdays", () => {
  assert.equal(next({}, "2026-11-29T00:00:00Z"), "2026-11-30T02:30:00.000Z");
  assert.equal(next({}, "2026-11-30T02:30:00Z"), "2026-12-01T02:30:00.000Z");
  assert.equal(next({ frequency: "weekly", days: [1, 3, 5] }, "2026-12-04T03:00:00Z"), "2026-12-07T02:30:00.000Z");
});

test("once requires a future real local minute and monthly dates skip missing days", () => {
  assert.equal(next({ frequency: "once", days: [] }, "2026-11-30T02:30:00Z"), null);
  assert.equal(next({ frequency: "once", days: [] }, "2026-11-29T00:00:00Z"), "2026-11-30T02:30:00.000Z");
  assert.equal(next({ frequency: "monthly", startDate: "2027-01-01", days: [], monthDay: 31 }, "2027-01-31T03:00:00Z"), "2027-03-31T02:30:00.000Z");
});

test("DST spring gap skips a nonexistent local minute instead of changing the time", () => {
  const schedule = { timezone: "America/New_York", startDate: "2027-03-14", time: "02:30" };
  assert.equal(next(schedule, "2027-03-14T00:00:00Z"), "2027-03-15T06:30:00.000Z");
  assert.equal(next({ ...schedule, frequency: "once", days: [] }, "2027-03-14T00:00:00Z"), null);
});

test("DST overlap picks the earliest future matching instant", () => {
  const schedule = { timezone: "America/New_York", startDate: "2027-11-07", time: "01:30" };
  assert.equal(next(schedule, "2027-11-07T05:00:00Z"), "2027-11-07T05:30:00.000Z");
  assert.equal(next(schedule, "2027-11-07T05:45:00Z"), "2027-11-07T06:30:00.000Z");
});
