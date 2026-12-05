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

test("DST overlap runs once at the first local instant and never repeats that local occurrence", () => {
  const schedule = { timezone: "America/New_York", startDate: "2027-11-07", time: "01:30" };
  assert.equal(next(schedule, "2027-11-07T05:00:00Z"), "2027-11-07T05:30:00.000Z");
  assert.equal(next(schedule, "2027-11-07T05:45:00Z"), "2027-11-08T06:30:00.000Z");
  assert.equal(next({ ...schedule, frequency: "once", days: [] }, "2027-11-07T05:45:00Z"), null);
});

test("repeat intervals stay anchored to the start date and Monday-based calendar weeks", () => {
  assert.equal(next({ repeatEvery: 3 }, "2026-11-30T03:00:00Z"), "2026-12-03T02:30:00.000Z");
  assert.equal(next({ frequency: "weekly", startDate: "2026-12-02", days: [1, 5], repeatEvery: 2 }, "2026-12-04T03:00:00Z"), "2026-12-14T02:30:00.000Z");
  assert.equal(next({ frequency: "monthly", startDate: "2027-01-01", days: [], monthDay: 31, repeatEvery: 2 }, "2027-01-31T03:00:00Z"), "2027-03-31T02:30:00.000Z");
});

test("long monthly intervals still find a real date while selected weekdays constrain daily intervals", () => {
  assert.equal(next({ frequency: "monthly", startDate: "2027-01-01", days: [], monthDay: 31, repeatEvery: 24 }, "2027-01-31T03:00:00Z"), "2029-01-31T02:30:00.000Z");
  assert.equal(next({ frequency: "daily", repeatEvery: 2, days: [1] }, "2026-11-30T03:00:00Z"), "2026-12-14T02:30:00.000Z");
});

test("end date is inclusive in the saved local zone and prevents future occurrences", () => {
  assert.equal(next({ endDate: "2026-12-01" }, "2026-11-30T03:00:00Z"), "2026-12-01T02:30:00.000Z");
  assert.equal(next({ endDate: "2026-12-01" }, "2026-12-01T02:30:00Z"), null);
  assert.equal(next({ frequency: "weekly", days: [5], endDate: "2026-12-03" }, "2026-11-30T03:00:00Z"), null);
  assert.equal(next({ timezone: "Invalid/Zone" }, "2026-11-30T03:00:00Z"), null);
});

test("maximum intervals honor selected days and a weekly interval never runs before its start date", () => {
  assert.equal(next({ repeatEvery: 52, days: [1] }, "2026-11-30T03:00:00Z"), "2027-11-29T02:30:00.000Z");
  assert.equal(next({ frequency: "weekly", repeatEvery: 52, days: [1] }, "2026-11-30T03:00:00Z"), "2027-11-29T02:30:00.000Z");
  assert.equal(next({ frequency: "monthly", startDate: "2027-01-01", days: [], monthDay: 31, repeatEvery: 52 }, "2027-01-31T03:00:00Z"), "2031-05-31T02:30:00.000Z");
  assert.equal(next({ frequency: "weekly", startDate: "2026-12-02", days: [1], repeatEvery: 2 }, "2026-11-30T00:00:00Z"), "2026-12-14T02:30:00.000Z");
  assert.equal(next({ startDate: "2026-12-01", repeatEvery: 7, days: [1] }, "2026-11-30T00:00:00Z"), null);
});

test("end dates use the local calendar even when the run falls on another UTC date", () => {
  const east = { timezone: "Pacific/Kiritimati", startDate: "2026-12-01", endDate: "2026-12-01", time: "00:15" };
  assert.equal(next(east, "2026-11-30T09:00:00Z"), "2026-11-30T10:15:00.000Z");
  assert.equal(next(east, "2026-11-30T10:15:00Z"), null);
  const west = { timezone: "America/Los_Angeles", startDate: "2026-11-30", endDate: "2026-11-30", time: "23:45" };
  assert.equal(next(west, "2026-12-01T07:00:00Z"), "2026-12-01T07:45:00.000Z");
  assert.equal(next(west, "2026-12-01T07:45:00Z"), null);
});

test("half-hour DST changes and skipped calendar dates follow the same single-occurrence policy", () => {
  const overlap = { timezone: "Australia/Lord_Howe", startDate: "2027-04-04", time: "01:45" };
  assert.equal(next(overlap, "2027-04-03T14:00:00Z"), "2027-04-03T14:45:00.000Z");
  assert.equal(next(overlap, "2027-04-03T14:50:00Z"), "2027-04-04T15:15:00.000Z");
  assert.equal(next({ timezone: "Australia/Lord_Howe", startDate: "2027-10-03", time: "02:15" }, "2027-10-02T14:00:00Z"), "2027-10-03T15:15:00.000Z");
  assert.equal(next({ timezone: "Pacific/Apia", startDate: "2011-12-30" }, "2011-12-29T23:00:00Z"), "2011-12-30T18:00:00.000Z");
});

test("incomplete editor input and malformed saved schedules return no preview instead of throwing", () => {
  for (const fields of [{ startDate: "" }, { time: "" }, { frequency: "once", days: [], startDate: "2030-02-30" },
    { frequency: "once", days: [], repeatEvery: 0 }, { frequency: "once", days: [], repeatEvery: 2 },
    { repeatEvery: 53 }, { repeatEvery: 1.5 }, { endDate: "2026-11-29" }, { days: [] }]) {
    assert.equal(next(fields, "2026-11-30T00:00:00Z"), null, JSON.stringify(fields));
  }
});
