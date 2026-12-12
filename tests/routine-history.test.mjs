import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createRoutineRunsHandlers } = loadModule("lib/routine-runs-api.ts");
const { createRoutineRunsController } = loadModule("lib/routine-runs-client.ts");
const { routineHistoryCursor, formatRoutineHistoryCursor, routineRunChatText } = loadModule("lib/routine-run-validation.ts");
const { listRoutineRunHistoryForUser, pruneRoutineRunHistory } = loadModule("db/routine-runs.ts");
const agentId = randomUUID(), routineId = randomUUID();
const row = (index, time = "2030-01-07T09:00:00.000Z") => ({ agentId, routineId, runId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  name: "Daily review", status: "succeeded", trigger: "scheduled", scheduledFor: time, createdAt: time, startedAt: time, finishedAt: time, response: "Saved summary", error: null, code: null });
const json = (body) => new Response(JSON.stringify(body));

test("history cursors reject malformed dates and extra components without throwing", () => {
  for (const value of [undefined, "", "invalid|" + randomUUID(), "2030-01-07|" + randomUUID(), `2030-01-07T09:00:00.000Z|${randomUUID()}|extra`]) assert.equal(routineHistoryCursor(value), null);
  assert.equal(routineHistoryCursor(formatRoutineHistoryCursor(row(1))).runId, row(1).runId);
});

test("history API validates paging after ownership and exposes only the owned requested page", async () => {
  const calls = [];
  const handlers = createRoutineRunsHandlers({ getSession: async () => ({ user: { email: " Owner@example.invalid " } }), getAgent: async () => ({ agentId }),
    enqueue: async () => assert.fail("History reads must not enqueue actions."), publish: async () => assert.fail("History reads must not publish actions."), list: async () => [],
    listPage: async (email, id, options) => { calls.push({ email, id, options }); return { runs: [row(1)], nextCursor: null }; } });
  for (const query of ["before=bad", "limit=0", "limit=51", "limit=1.5"]) assert.equal((await handlers.GET(new Request(`http://localhost/api/agent/routines/runs?agentId=${agentId}&${query}`))).status, 400);
  assert.equal(calls.length, 0);
  const cursor = formatRoutineHistoryCursor(row(2));
  const response = await handlers.GET(new Request(`http://localhost/api/agent/routines/runs?agentId=${agentId}&limit=2&before=${encodeURIComponent(cursor)}`));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(calls[0].email, "owner@example.invalid"); assert.equal(calls[0].id, agentId); assert.equal(calls[0].options.before.runId, row(2).runId);
});

test("paged history merges stable identities, retains earlier pages on polling and never accepts a looping cursor", async () => {
  const first = row(3), second = row(2), third = row(1, "2030-01-06T09:00:00.000Z");
  const calls = []; let malformed = false;
  const controller = createRoutineRunsController(agentId, { fetcher: async (url) => {
    calls.push(url);
    if (url.includes("before=")) return json({ runs: [third], nextCursor: malformed ? new URL(url, "http://local.invalid").searchParams.get("before") : null });
    return json({ runs: [first, second], nextCursor: formatRoutineHistoryCursor(second) });
  } });
  await controller.refresh(); await controller.loadMore();
  assert.equal(controller.getSnapshot().runs.length, 3); assert.equal(controller.getSnapshot().nextCursor, null);
  await controller.refresh(); assert.equal(controller.getSnapshot().runs.length, 3); assert.equal(controller.getSnapshot().nextCursor, null);
  controller.dispose();
  malformed = true;
  const bad = createRoutineRunsController(agentId, { fetcher: async (url) => url.includes("before=") ? json({ runs: [third], nextCursor: formatRoutineHistoryCursor(second) }) : json({ runs: [first, second], nextCursor: formatRoutineHistoryCursor(second) }) });
  await bad.refresh(); await bad.loadMore(); assert.equal(bad.getSnapshot().runs.length, 2); assert.match(bad.getSnapshot().error, /verified/); bad.dispose();
  assert.ok(calls.some((url) => url.includes("before=")));
});

test("history SQL uses a tie-safe cursor, protects both ownership fields and retains active jobs beyond the log window", async () => {
  let query, parameters;
  const details = { version: 1, steps: [{ name: "Browser task", phase: "browser", status: "succeeded" }],
    evidence: [{ url: "https://example.com/receipt", detail: "Receipt 123 is visible." }] };
  const found = [{ ...row(3), details }, { ...row(2), details: null }, { ...row(1), details: null }];
  const database = drizzle(async (sql, params) => {
    query = sql; parameters = params;
    return { rows: found.map((run) => [run.runId, run.routineId, run.agentId, run.status, run.scheduledFor, run.name, run.trigger, run.createdAt, run.startedAt, run.finishedAt, run.response, run.error, run.code, run.details]) };
  });
  const page = await listRoutineRunHistoryForUser(" OWNER@example.invalid ", agentId, { limit: 2, before: routineHistoryCursor(formatRoutineHistoryCursor(row(4))) }, database, new Date("2030-01-08T09:00:00.000Z"));
  assert.equal(page.runs.length, 2); assert.equal(page.nextCursor, formatRoutineHistoryCursor(row(2)));
  assert.deepEqual(page.runs[0].details, details);
  assert.equal(page.runs[1].details, null);
  assert.match(query, /"routineRuns"\."code", "routineRuns"\."details" from/);
  assert.match(query, /"routineRuns"\."userEmail" =/); assert.match(query, /"routineRuns"\."agentId" =/); assert.match(query, /in \('queued', 'running'\)/);
  assert.match(query, /left join "routines" on/);
  for (const identity of ["routineId", "agentId", "userEmail"]) {
    assert.match(query, new RegExp(`"routines"\\."${identity}" = "routineRuns"\\."${identity}"`), `Routine name lookup must join the ${identity} identity.`);
  }
  assert.match(query, /coalesce\("routineRuns"\."definition"->>'name', "routines"\."name", 'Deleted routine'\)/);
  assert.doesNotMatch(query, /select "name" from "routines"|"routineId" = "routineId"|"userEmail" = "userEmail"/);
  assert.match(query, /"createdAt" <.*"createdAt" =.*"runId" </);
  assert.ok(parameters.includes("owner@example.invalid")); assert.ok(parameters.includes(agentId));
  assert.ok(parameters.includes("2030-01-05T09:00:00.000Z"), "Retention cutoff must bind an ISO string rather than an unencoded Date object.");
  assert.ok(parameters.every((value) => Object.prototype.toString.call(value) !== "[object Date]"));
  assert.match(query, /coalesce\("routineRuns"\."finishedAt", "routineRuns"\."createdAt"\) > \$\d+::timestamptz/);
});

test("history refresh drops expired loaded results without hiding an unfinished occurrence", async () => {
  let now = Date.parse("2030-01-07T10:00:00.000Z");
  const controller = createRoutineRunsController(agentId, { now: () => now, fetcher: async () => json({ runs: [row(2), { ...row(1), status: "running", finishedAt: null, response: null }] }) });
  await controller.refresh(); assert.equal(controller.getSnapshot().runs.length, 2);
  now += 73 * 60 * 60_000;
  await controller.refresh(); assert.equal(controller.getSnapshot().runs.length, 1); assert.equal(controller.getSnapshot().runs[0].status, "running"); controller.dispose();
});

test("out-of-order and oversized persisted receipts preserve the last verified history", async () => {
  let batch = [row(2), row(1)];
  const controller = createRoutineRunsController(agentId, { fetcher: async () => json({ runs: batch }) });
  await controller.refresh();
  batch = [row(1), row(2)]; await controller.refresh(); assert.match(controller.getSnapshot().error, /order.*verified/); assert.equal(controller.getSnapshot().runs[0].runId, row(2).runId);
  batch = [{ ...row(3), response: "x".repeat(16_001) }]; await controller.refresh(); assert.match(controller.getSnapshot().error, /verified/); assert.equal(controller.getSnapshot().runs.length, 2); controller.dispose();
});

test("expired routine log cleanup scrubs content while preserving the immutable occurrence identity", async () => {
  let query, parameters;
  const database = drizzle(async (sql, params) => { query = sql; parameters = params; return { rows: [[row(1).runId]] }; });
  assert.equal(await pruneRoutineRunHistory(new Date("2030-01-08T09:00:00.000Z"), database), 1);
  assert.match(query, /^update "routineRuns" set "definition" = .*"response" = .*"error" =/);
  assert.match(query, /"browserCheckpoint" = \$\d+, "details" = \$\d+/);
  assert.match(query, /or "routineRuns"\."browserCheckpoint" is not null or "routineRuns"\."details" is not null/,
    "Expired rows with only checkpoint or details content must remain eligible for pruning.");
  assert.match(query, /not in \('queued', 'running'\)/);
  assert.doesNotMatch(query, /delete |set "runId"|set "schedule"/);
  assert.ok(parameters.includes("2030-01-05T09:00:00.000Z"), "Cleanup must bind an ISO string in rawSQL.");
  assert.ok(parameters.every((value) => Object.prototype.toString.call(value) !== "[object Date]"));
  assert.match(query, /coalesce\("routineRuns"\."finishedAt", "routineRuns"\."createdAt"\) <= \$\d+::timestamptz/);
  assert.match(routineRunChatText("Daily review", "uncertain", null, "Provider acknowledgement lost"), /Outcome unconfirmed.*Provider acknowledgement lost/s);
});
