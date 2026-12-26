import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { toWorkspaceRoutineEntries, describeWorkspaceRoutineSchedule, formatWorkspaceRoutineNextRun, describeWorkspaceRoutineMethod } = loadModule("lib/workspace-routines.ts");
const { WorkspaceRoutines, WorkspaceRoutinesSkeleton, WorkspaceRoutineLoadError } = loadModule("components/custom/workspace/workspace-routines.tsx");
const schedule = { frequency: "weekly", startDate: "2026-12-09", time: "09:00", timezone: "Asia/Kolkata", days: [1, 5], monthDay: null };
const row = { routineId: "12345678-1234-4234-8234-123456789abc", agentId: "22345678-1234-4234-8234-123456789abc", name: "Attendance check", goal: "Fetch the latest attendance from the student portal.", schedule, isActive: true,
  nextRunAt: new Date("2026-12-11T03:30:00.000Z"), agentName: "GLA attendance", agentImage: "/avatar.svg", browser: { provider: "steel", maxActions: 28, timeoutSeconds: 180 }, tools: ["gmail"], userEmail: "private@example.test", instructions: "Private implementation steps." };
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch: async () => {} };
const render = (View, props = {}) => renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(View, props)));

test("workspace routine entries serialize display data without owner identity or execution instructions", () => {
  const [entry] = toWorkspaceRoutineEntries([row]);
  assert.equal(entry.nextRunAt, "2026-12-11T03:30:00.000Z");
  assert.equal(entry.browserProvider, "steel");
  assert.equal(entry.toolCount, 1);
  assert.equal(entry.agentName, "GLA attendance");
  assert.ok(!JSON.stringify(entry).includes("private@example.test"));
  assert.ok(!JSON.stringify(entry).includes("Private implementation"));
  assert.ok(!JSON.stringify(entry).includes("maxActions"));
  assert.equal(toWorkspaceRoutineEntries([{ ...row, nextRunAt: null, browser: null, tools: [] }])[0].nextRunAt, null);
});

test("schedule summaries preserve one-time, weekdays, intervals and monthly settings", () => {
  assert.equal(describeWorkspaceRoutineSchedule(schedule), "Weekly · Mon, Fri");
  assert.equal(describeWorkspaceRoutineSchedule({ ...schedule, frequency: "daily", days: [1, 2, 3, 4, 5] }), "Weekdays");
  assert.equal(describeWorkspaceRoutineSchedule({ ...schedule, frequency: "daily", days: [0, 1, 2, 3, 4, 5, 6] }), "Every day");
  assert.equal(describeWorkspaceRoutineSchedule({ ...schedule, repeatEvery: 2 }), "Every 2 weeks · Mon, Fri");
  assert.equal(describeWorkspaceRoutineSchedule({ ...schedule, frequency: "monthly", days: [], monthDay: 15, repeatEvery: 3 }), "Every 3 months · day 15");
  assert.equal(describeWorkspaceRoutineSchedule({ ...schedule, frequency: "once", days: [], startDate: "2026-12-09" }), "Once · 9 Dec 2026");
});

test("next runs use the saved time zone and distinguish inactive and exhausted schedules", () => {
  const [entry] = toWorkspaceRoutineEntries([row]);
  assert.match(formatWorkspaceRoutineNextRun(entry), /11 Dec.*09:00/);
  assert.equal(formatWorkspaceRoutineNextRun({ ...entry, isActive: false }), "Not scheduled");
  assert.equal(formatWorkspaceRoutineNextRun({ ...entry, nextRunAt: null }), "No upcoming run");
  assert.equal(formatWorkspaceRoutineNextRun({ ...entry, nextRunAt: "invalid" }), "Unavailable");
  assert.equal(describeWorkspaceRoutineMethod(entry), "Cloud Steel · 1 tool");
  assert.equal(describeWorkspaceRoutineMethod({ ...entry, browserProvider: "playwright", toolCount: 0 }), "Local Playwright");
  assert.equal(describeWorkspaceRoutineMethod({ ...entry, browserProvider: null, toolCount: 2 }), "2 connected tools");
});

test("routine cards show real routine details, agent ownership and a schedule-tab deep link", () => {
  const html = render(WorkspaceRoutines, { routines: toWorkspaceRoutineEntries([row, { ...row, routineId: "other", agentId: "another", agentName: "Research assistant", name: "Research report", isActive: false, browser: null }]) });
  assert.match(html, /Attendance check/);
  assert.match(html, /Research report/);
  assert.match(html, /GLA attendance/);
  assert.match(html, /Research assistant/);
  assert.match(html, /Cloud Steel/);
  assert.match(html, /Asia\/Kolkata/);
  assert.match(html, /#routines/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Inactive/);
  assert.match(html, /Up next/);
  assert.match(html, /aria-label="Open Attendance check in GLA attendance\. Next run 11 Dec 2026, 09:00\."/);
  assert.match(html, /Search routines or agents/);
  assert.match(html, /aria-label="Search routines"/);
});

test("loading cards expose one accessible status and errors are distinct from an empty workspace", () => {
  const loading = render(WorkspaceRoutinesSkeleton);
  assert.match(loading, /Loading routines/);
  assert.match(loading, /aria-busy="true"/);
  assert.equal((loading.match(/data-routine-skeleton="true"/g) || []).length, 6);
  const empty = render(WorkspaceRoutines, { routines: [] });
  assert.match(empty, /No routines yet/);
  assert.doesNotMatch(empty, /Attendance check/);
  const error = render(WorkspaceRoutineLoadError);
  assert.match(error, /role="alert"/);
  assert.match(error, /Try again/);
  assert.doesNotMatch(error, /No routines yet/);
});
