import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createRoutineRunsController } = loadModule("lib/routine-runs-client.ts");
const { parseRoutineRun, formatRoutineHistoryCursor } = loadModule("lib/routine-run-validation.ts");
const agentId = "22222222-2222-4222-8222-222222222222", routineId = "11111111-1111-4111-8111-111111111111", runId = "33333333-3333-4333-8333-333333333333";
const routine = { agentId, routineId, version: "123" };
const run = { agentId, routineId, runId, status: "queued", trigger: "manual", scheduledFor: "2026-11-29T12:00:00Z", createdAt: "2026-11-29T12:00:00Z", startedAt: null, finishedAt: null, response: null, error: null, code: null };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const drain = () => new Promise((resolve) => setImmediate(resolve));
function storage() { const values = new Map(); return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }; }

test("lost run replies retain the same request identity through retry and controller reload", async () => {
  const saved = storage(); const calls = []; let lose = true;
  const fetcher = async (_, options) => {
    if (!options.method) return json({ runs: [] });
    calls.push(JSON.parse(options.body));
    if (lose) throw new Error("reply lost");
    return json({ run: { runId, status: "queued" } }, 202);
  };
  const first = createRoutineRunsController(agentId, { storage: saved, fetcher, uuid: () => runId });
  assert.equal(await first.runNow(routine), false); await drain(); first.dispose();
  lose = false;
  const second = createRoutineRunsController(agentId, { storage: saved, fetcher, uuid: () => assert.fail("Lost reply identity must restore.") });
  assert.equal(await second.runNow(routine), true); await drain();
  assert.equal(calls.length, 2); assert.equal(calls[0].runId, calls[1].runId);
  assert.equal(calls[1].expectedVersion, "123"); second.dispose();
});

test("accepted and observed queued jobs block repeat actions; terminal receipt clears saved request", async () => {
  const saved = storage(); let posts = 0, current = [];
  const controller = createRoutineRunsController(agentId, { storage: saved, uuid: () => runId, fetcher: async (_, options) => {
    if (!options.method) return json({ runs: current });
    posts++; return json({ run: { runId, status: "queued" } }, 202);
  } });
  assert.equal(await controller.runNow(routine), true); await drain();
  assert.equal(await controller.runNow(routine), false); assert.equal(posts, 1);
  current = [run]; await controller.refresh();
  assert.equal(controller.getSnapshot().accepted, null);
  assert.equal(await controller.runNow(routine), false);
  current = [{ ...run, status: "succeeded", finishedAt: "2026-11-29T12:01:00Z", response: "Finished" }]; await controller.refresh();
  assert.equal(saved.values.size, 0); controller.dispose();
});

test("foreign or corrupt receipt batches preserve existing status instead of trusting them", async () => {
  let current = [run]; const controller = createRoutineRunsController(agentId, { fetcher: async () => json({ runs: current }) });
  await controller.refresh(); assert.equal(controller.getSnapshot().runs.length, 1);
  current = [{ ...run, agentId: routineId }]; await controller.refresh();
  assert.equal(controller.getSnapshot().runs[0].agentId, agentId); assert.match(controller.getSnapshot().error, /verified/);
  assert.equal(parseRoutineRun({ ...run, status: "done" }), null); controller.dispose();
});

test("run submit does not mutate local routine schedule or activation", async () => {
  const saved = { ...routine, isActive: false, nextRunAt: "2026-12-01T12:00:00Z" }; const before = JSON.stringify(saved); let payload;
  const controller = createRoutineRunsController(agentId, { uuid: () => runId, fetcher: async (_, options) => {
    if (!options.method) return json({ runs: [] }); payload = JSON.parse(options.body); return json({ run: { runId, status: "queued" } }, 202);
  } });
  await controller.runNow(saved); await drain(); assert.equal(JSON.stringify(saved), before);
  assert.deepEqual(Object.keys(payload).sort(), ["agentId", "expectedVersion", "routineId", "runId"]); controller.dispose();
});

const historyTime = "2030-01-07T09:00:00.000Z";
const historyRun = (index, status = "succeeded") => ({ ...run, runId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  status, scheduledFor: historyTime, createdAt: historyTime, startedAt: historyTime,
  finishedAt: status === "running" ? null : historyTime, response: status === "running" ? null : "Finished" });

test("head polling refreshes loaded older pending receipts once per covered page and permits a new run after completion", async () => {
  const saved = storage(), calls = []; let completed = false, posts = 0;
  const pending = historyRun(20, "running");
  saved.setItem(`aevlo:run-request:${agentId}:${routineId}`, pending.runId);
  const controller = createRoutineRunsController(agentId, { storage: saved, uuid: () => runId, now: () => Date.parse(historyTime), fetcher: async (url, options) => {
    if (options.method) { posts++; return json({ run: { runId, status: "queued" } }, 202); }
    calls.push(url);
    if (url.includes("before=")) return json({ runs: Array.from({ length: 20 }, (_, index) => historyRun(20 - index, !completed && index < 2 ? "running" : "succeeded")), nextCursor: null });
    const first = completed ? 41 : 40;
    return json({ runs: Array.from({ length: 20 }, (_, index) => historyRun(first - index)), nextCursor: formatRoutineHistoryCursor(historyRun(first - 19)) });
  } });
  await controller.refresh(); await controller.loadMore();
  assert.equal(await controller.runNow(routine), false);
  completed = true; calls.length = 0;
  await controller.refresh();
  assert.equal(calls.length, 2, "Two older pending rows in the same page need only one extra status read.");
  assert.equal(controller.getSnapshot().runs.length, 41, "New head rows merge without dropping loaded pages.");
  assert.equal(controller.getSnapshot().runs.find((item) => item.runId === pending.runId).status, "succeeded");
  assert.equal(controller.getSnapshot().runs.find((item) => item.runId === historyRun(19).runId).status, "succeeded");
  assert.equal(controller.getSnapshot().nextCursor, null);
  assert.equal(saved.values.size, 0, "The observed terminal receipt releases its saved manual identity.");
  calls.length = 0; await controller.refresh();
  assert.equal(calls.length, 1, "Immutable older terminal pages do not add polling traffic.");
  assert.equal(await controller.runNow(routine), true); await drain();
  assert.equal(posts, 1); controller.dispose();
});

test("pending refresh follows same-timestamp UUID boundaries until its tuple is covered without adding unseen history", async () => {
  const first = historyRun(100), second = historyRun(90), pending = historyRun(1, "running");
  let completed = false; const calls = [];
  const controller = createRoutineRunsController(agentId, { now: () => Date.parse(historyTime), fetcher: async (url) => {
    const before = new URL(url, "http://localhost").searchParams.get("before"); calls.push(before);
    if (!before) return json({ runs: [first, second], nextCursor: formatRoutineHistoryCursor(second) });
    if (!completed) return json({ runs: [pending], nextCursor: null });
    if (before === formatRoutineHistoryCursor(second)) {
      const intervening = Array.from({ length: 20 }, (_, index) => historyRun(89 - index));
      return json({ runs: intervening, nextCursor: formatRoutineHistoryCursor(intervening.at(-1)) });
    }
    assert.equal(before, formatRoutineHistoryCursor(historyRun(70)));
    return json({ runs: [historyRun(1)], nextCursor: null });
  } });
  await controller.refresh(); await controller.loadMore(); completed = true; calls.length = 0;
  await controller.refresh();
  assert.deepEqual(calls, [null, formatRoutineHistoryCursor(second), formatRoutineHistoryCursor(historyRun(70))]);
  assert.equal(controller.getSnapshot().runs.length, 3, "Status probes update known rows without opening extra history pages.");
  assert.equal(controller.getSnapshot().runs.at(-1).status, "succeeded");
  assert.equal(controller.getSnapshot().nextCursor, null); controller.dispose();
});

test("invalid older status probes preserve the complete last verified history and request identity", async () => {
  const first = historyRun(3), second = historyRun(2), pending = historyRun(1, "running");
  const saved = storage(); saved.setItem(`aevlo:run-request:${agentId}:${routineId}`, pending.runId);
  let corrupt = false;
  const controller = createRoutineRunsController(agentId, { storage: saved, now: () => Date.parse(historyTime), fetcher: async (url) =>
    url.includes("before=") ? json({ runs: [{ ...pending, ...(corrupt ? { agentId: routineId } : {}) }], nextCursor: null }) :
      json({ runs: [first, second], nextCursor: formatRoutineHistoryCursor(second) }) });
  await controller.refresh(); await controller.loadMore();
  const verified = JSON.stringify(controller.getSnapshot().runs); corrupt = true;
  await controller.refresh();
  assert.equal(JSON.stringify(controller.getSnapshot().runs), verified);
  assert.match(controller.getSnapshot().error, /verified/);
  assert.equal(saved.values.size, 1); controller.dispose();
});

test("an older pending receipt disappears only after a refreshed page conclusively covers its retained range", async () => {
  const first = historyRun(3), second = historyRun(2), pending = { ...historyRun(1, "running"), createdAt: "2029-01-07T09:00:00.000Z" };
  let expired = false;
  const controller = createRoutineRunsController(agentId, { now: () => Date.parse(historyTime), fetcher: async (url) =>
    url.includes("before=") ? json({ runs: expired ? [] : [pending], nextCursor: null }) :
      json({ runs: [first, second], nextCursor: formatRoutineHistoryCursor(second) }) });
  await controller.refresh(); await controller.loadMore();
  assert.equal(controller.getSnapshot().runs.length, 3);
  expired = true; await controller.refresh();
  assert.equal(controller.getSnapshot().runs.length, 2);
  assert.equal(controller.getSnapshot().runs.some((item) => item.runId === pending.runId), false); controller.dispose();
});
