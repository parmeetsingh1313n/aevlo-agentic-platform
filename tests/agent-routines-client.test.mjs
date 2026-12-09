import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentRoutinesController, parseAgentRoutines } = loadModule("lib/agent-routines-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const routineId = "22222222-2222-4222-8222-222222222222";
const draft = { id: routineId, name: "Weekly review", goal: "Review project progress.", instructions: "Summarize the week.",
  schedule: { frequency: "weekly", startDate: "2026-12-01", time: "09:00", timezone: "Asia/Kolkata", days: [1], monthDay: null }, tools: [] };
const summary = (changes = {}) => ({ routineId, agentId, name: draft.name, goal: draft.goal, instructions: draft.instructions,
  schedule: draft.schedule, tools: [], isActive: false, nextRunAt: "2026-12-07T03:30:00.000Z", createdAt: "2026-11-29T00:00:00.000Z", version: "100", ...changes });
const json = (body, status = 200) => Response.json(body, { status });
function fixture() {
  const calls = [];
  const controller = createAgentRoutinesController(agentId, (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject })));
  return { controller, calls, async seed(routines = []) {
    const pending = controller.refresh(); calls.at(-1).resolve(json({ routines })); await pending;
  }, async next(count) { for (let i = 0; calls.length < count && i < 20; i++) await setImmediate(); assert.equal(calls.length, count); return calls.at(-1); } };
}

test("routine list validation rejects malformed, duplicate and other-agent records", () => {
  for (const value of [null, {}, { routines: [summary({ version: "forged" })] }, { routines: [summary({ nextRunAt: "invalid" })] },
    { routines: [summary({ agentId: "33333333-3333-4333-8333-333333333333" })] }, { routines: [summary(), summary()] }]) {
    assert.throws(() => parseAgentRoutines(value, agentId), /read your routines/);
  }
  assert.equal(parseAgentRoutines({ routines: [summary()] }, agentId)[0].isActive, false);
});

test("Create uses the proposal id once, updates both surfaces and remains inactive until explicitly activated", async () => {
  const f = fixture(), card = [], list = [];
  f.controller.subscribe((next) => card.push(next)); f.controller.subscribe((next) => list.push(next));
  await f.seed();
  const create = f.controller.save(draft);
  assert.equal(f.calls[1].options.method, "POST");
  assert.deepEqual(JSON.parse(f.calls[1].options.body), { agentId, routine: draft });
  assert.equal(f.controller.getSnapshot().routines.length, 0, "Wait for a confirmed save.");
  assert.equal(await f.controller.save(draft), false, "Repeated clicks cannot create parallel writes.");
  f.calls[1].resolve(json({ routine: summary(), created: true }, 201));
  assert.equal(await create, true);
  assert.equal(card.at(-1), list.at(-1));
  assert.equal(card.at(-1).routines[0].isActive, false);
  assert.equal(card.at(-1).savedProposals[draft.id], routineId);
  assert.equal(await f.controller.save(draft), true);
  assert.equal(f.calls.length, 2, "Saving the confirmed proposal cannot create a duplicate.");
});

test("browser saves and direct schedule edits reject confirmations that lose the reviewed method or limits", async () => {
  const browser = { provider: "playwright", maxActions: 40, timeoutSeconds: 300 };
  for (const returned of [undefined, { ...browser, provider: "steel" }, { ...browser, maxActions: 28 }, { ...browser, timeoutSeconds: 180 }]) {
    const f = fixture(); await f.seed();
    const pending = f.controller.save({ ...draft, browser });
    f.calls[1].resolve(json({ routine: summary({ ...(returned ? { browser: returned } : {}) }) }, 201));
    assert.equal(await pending, false);
    assert.match(f.controller.getSnapshot().error, /browser settings/);
    assert.equal(f.controller.getSnapshot().savedProposals[draft.id], undefined);
  }
  const f = fixture(), saved = summary({ browser }); await f.seed([saved]);
  const desired = { ...saved.schedule, time: "10:00" };
  const pending = f.controller.updateSchedule(saved, desired);
  assert.deepEqual(JSON.parse(f.calls[1].options.body).routine.browser, browser);
  f.calls[1].resolve(json({ routine: summary({ schedule: desired, browser: { ...browser, provider: "steel" }, version: "101" }) }));
  assert.equal(await pending, false);
  assert.deepEqual(JSON.parse(JSON.stringify(f.controller.getSnapshot().routines[0].browser)), browser);
});

test("Update uses saved target/version and strips chat edit metadata from the draft", async () => {
  const f = fixture(); await f.seed([summary()]);
  const edit = { ...draft, id: "44444444-4444-4444-8444-444444444444", instructions: "Summarize progress and blockers.", edit: { routineId, expectedVersion: "100" } };
  const save = f.controller.save(edit);
  const body = JSON.parse(f.calls[1].options.body);
  assert.equal(f.calls[1].options.method, "PATCH");
  assert.equal(body.routineId, routineId); assert.equal(body.expectedVersion, "100");
  assert.equal(body.routine.id, edit.id); assert.equal(body.routine.instructions, edit.instructions); assert.equal("edit" in body.routine, false);
  assert.equal(f.controller.getSnapshot().savedProposals[edit.id], undefined);
  f.calls[1].resolve(json({ routine: summary({ instructions: edit.instructions, version: "101" }) }));
  assert.equal(await save, true);
  assert.equal(f.controller.getSnapshot().routines.length, 1);
  assert.equal(f.controller.getSnapshot().routines[0].instructions, edit.instructions);
  assert.equal(f.controller.getSnapshot().savedProposals[edit.id], routineId);
});

test("renaming an elapsed one-time routine sends its unchanged schedule and preserves confirmed activation and run state", async () => {
  for (const isActive of [false, true]) {
    const schedule = { ...draft.schedule, frequency: "once", startDate: "2026-11-01", days: [] };
    const existing = summary({ schedule, isActive, nextRunAt: null });
    const f = fixture(); await f.seed([existing]);
    const edit = { ...draft, id: "44444444-4444-4444-8444-444444444444", name: "Renamed campaign routine", schedule, edit: { routineId, expectedVersion: "100" } };
    const save = f.controller.save(edit);
    const body = JSON.parse(f.calls[1].options.body);
    assert.equal(f.calls[1].options.method, "PATCH");
    assert.deepEqual(body.routine.schedule, schedule);
    assert.equal("isActive" in body, false);
    f.calls[1].resolve(json({ routine: { ...existing, name: edit.name, version: "101" } }));
    assert.equal(await save, true);
    const saved = f.controller.getSnapshot().routines[0];
    assert.equal(saved.name, edit.name); assert.equal(saved.isActive, isActive); assert.equal(saved.nextRunAt, null);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.schedule)), schedule);
    assert.equal(f.calls.length, 2);
  }
});

test("a lost update response retains the saved record and does not claim that the new proposal was saved", async () => {
  const f = fixture(); await f.seed([summary()]);
  const edit = { ...draft, id: "44444444-4444-4444-8444-444444444444", instructions: "New instructions.", edit: { routineId, expectedVersion: "100" } };
  const save = f.controller.save(edit); f.calls[1].reject(new TypeError("The save response was lost."));
  assert.equal(await save, false);
  assert.equal(f.controller.getSnapshot().routines[0].instructions, draft.instructions);
  assert.equal(f.controller.getSnapshot().savedProposals[edit.id], undefined);
  assert.equal(f.calls.length, 2, "An ambiguous write is never repeated automatically.");
});

test("conflicting activation reloads the current record without replaying the toggle", async () => {
  const f = fixture(); await f.seed([summary()]);
  const activate = f.controller.activate(summary(), true);
  assert.deepEqual(JSON.parse(f.calls[1].options.body), { agentId, routineId, expectedVersion: "100", isActive: true });
  f.calls[1].resolve(json({ error: "This routine changed. Reload before trying again.", code: "ROUTINE_CONFLICT" }, 409));
  const read = await f.next(3); assert.equal(read.options.method, undefined); assert.equal(read.options.cache, "no-store");
  read.resolve(json({ routines: [summary({ version: "101", name: "Changed elsewhere" })] }));
  assert.equal(await activate, false);
  assert.equal(f.controller.getSnapshot().routines[0].version, "101");
  assert.equal(f.controller.getSnapshot().routines[0].isActive, false);
  assert.match(f.controller.getSnapshot().error, /changed/);
  assert.equal(f.calls.length, 3);
});

test("confirmed deletion removes the routine and clears its create receipt so a deliberate new save can succeed", async () => {
  const f = fixture(); await f.seed();
  const create = f.controller.save(draft); f.calls[1].resolve(json({ routine: summary(), created: true }, 201)); await create;
  const remove = f.controller.remove(summary());
  assert.equal(f.calls[2].options.method, "DELETE");
  assert.deepEqual(JSON.parse(f.calls[2].options.body), { agentId, routineId, expectedVersion: "100" });
  assert.equal(f.controller.getSnapshot().routines.length, 1, "Deletion awaits confirmation.");
  f.calls[2].resolve(json({ deleted: true, routineId }));
  assert.equal(await remove, true); assert.equal(f.controller.getSnapshot().routines.length, 0);
  assert.equal(f.controller.getSnapshot().savedProposals[draft.id], undefined);
  const recreate = f.controller.save(draft); f.calls[3].resolve(json({ routine: summary(), created: true }, 201));
  assert.equal(await recreate, true); assert.equal(f.controller.getSnapshot().routines.length, 1);
});

test("a stale list response cannot overwrite a confirmed Create", async () => {
  const f = fixture(); await f.seed();
  const read = f.controller.refresh(), old = f.calls[1];
  const save = f.controller.save(draft);
  assert.equal(old.options.signal.aborted, true);
  old.resolve(json({ routines: [summary({ routineId: "33333333-3333-4333-8333-333333333333", name: "Stale routine" })] })); await read;
  f.calls[2].resolve(json({ routine: summary(), created: true }, 201)); await save;
  assert.equal(f.controller.getSnapshot().routines.length, 1); assert.equal(f.controller.getSnapshot().routines[0].routineId, routineId);
});

test("malformed and foreign save confirmations never become visible saved routines", async () => {
  for (const value of [{}, { routine: summary({ agentId: "33333333-3333-4333-8333-333333333333" }) }, { routine: summary({ routineId: "33333333-3333-4333-8333-333333333333" }) }]) {
    const f = fixture(); await f.seed(); const save = f.controller.save(draft); f.calls[1].resolve(json(value));
    assert.equal(await save, false); assert.equal(f.controller.getSnapshot().routines.length, 0);
    assert.equal(f.controller.getSnapshot().savedProposals[draft.id], undefined);
  }
});

test("disposing a pending save ignores its result and clears observers", async () => {
  const f = fixture(); await f.seed(); const save = f.controller.save(draft), before = f.controller.getSnapshot();
  f.controller.dispose(); assert.equal(f.calls[1].options.signal.aborted, true);
  f.calls[1].resolve(json({ routine: summary(), created: true }, 201)); assert.equal(await save, false);
  assert.equal(f.controller.getSnapshot(), before);
});

test("direct weekday and interval changes use PATCH with the saved version and keep activation and content", async () => {
  const existing = summary({ isActive: true });
  const f = fixture(); await f.seed([existing]);
  const schedule = { ...existing.schedule, days: [1, 3], repeatEvery: 2, endDate: "2030-12-31" };
  const pending = f.controller.updateSchedule(existing, schedule);
  const body = JSON.parse(f.calls[1].options.body);
  assert.equal(f.calls[1].options.method, "PATCH");
  assert.equal(body.routineId, routineId); assert.equal(body.expectedVersion, "100");
  assert.deepEqual(body.routine.schedule, schedule); assert.equal(body.routine.instructions, existing.instructions);
  assert.equal("isActive" in body, false); assert.equal("edit" in body.routine, false);
  assert.deepEqual(JSON.parse(JSON.stringify(f.controller.getSnapshot().routines[0].schedule)), existing.schedule);
  f.calls[1].resolve(json({ routine: summary({ schedule, isActive: true, version: "101" }) }));
  assert.equal(await pending, true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.controller.getSnapshot().routines[0].schedule)), schedule);
  assert.equal(f.controller.getSnapshot().routines[0].isActive, true);
});

test("mismatched schedule confirmations cannot claim a successful direct update", async () => {
  const f = fixture(); await f.seed([summary()]);
  const pending = f.controller.updateSchedule(summary(), { ...draft.schedule, days: [1, 3] });
  f.calls[1].resolve(json({ routine: summary({ version: "101" }) }));
  assert.equal(await pending, false);
  assert.match(f.controller.getSnapshot().error, /did not match/);
  assert.deepEqual(JSON.parse(JSON.stringify(f.controller.getSnapshot().routines[0].schedule)), draft.schedule);
  assert.equal(f.calls.length, 2, "A mismatched save is not repeated automatically.");
});
