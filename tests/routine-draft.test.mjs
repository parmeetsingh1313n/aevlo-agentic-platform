import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createManualRoutineDraft } = loadModule("lib/routine-draft.ts");
const now = new Date("2026-12-08T08:53:00.000Z");
const base = { now, timezone: "Asia/Kolkata", id: "11111111-1111-4111-8111-111111111111" };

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
