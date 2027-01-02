import assert from "node:assert/strict";
import test from "node:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { updateRoutineForUser } = loadModule("db/routines.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const routineId = "22222222-2222-4222-8222-222222222222";
const email = "owner@example.test";
const routine = { name: "Renamed campaign routine", goal: "Review campaign progress", instructions: "Prepare a campaign summary.",
  schedule: { frequency: "once", startDate: "2026-11-01", time: "09:30", timezone: "Asia/Kolkata", days: [], monthDay: null }, tools: [] };
const timestamp = (value) => value?.toISOString().replace("T", " ").replace(/Z$/, "") ?? null;

function fixture({ isActive, nextRunAt, input }) {
  const queries = [];
  // The real Drizzle query builder and row mapper run locally. This transport
  // records SQL and returns a synthetic row; it has no database connection.
  const database = drizzle(async (sql, params, method) => {
    queries.push({ sql, params, method });
    if (sql.startsWith('update "routineRuns"')) return { rows: [] };
    assert.match(sql, /^update "routines" set /);
    return { rows: [[routineId, agentId, routine.name, routine.goal, false, routine.instructions, routine.schedule, routine.tools,
      input.isActive ?? isActive, timestamp(nextRunAt), "2026-11-01 00:00:00", "43"]] };
  });
  // Keep real SQL generation/row mapping while replacing the unavailable
  // Postgres Proxy transaction transport with a local callback boundary.
  database.transaction = async (operation) => operation(database);
  return { database, queries };
}

test("unchanged-schedule tool-only edits preserve activation and omit next-run changes in the owned version-guarded update", async () => {
  for (const isActive of [false, true]) {
    for (const nextRunAt of [null, new Date("2026-11-01T04:00:00Z")]) {
      const input = { agentId, routineId, expectedVersion: "42", routine };
      const f = fixture({ isActive, nextRunAt, input });
      const result = await updateRoutineForUser(input, " OWNER@EXAMPLE.TEST ", undefined, f.database);
      assert.equal(f.queries.length, 2);
      const { sql, params } = f.queries[0], setClause = sql.split(" where ")[0];
      assert.doesNotMatch(setClause, /"nextRunAt"/);
      assert.match(setClause, /"isActive" = case when "routines"\."browser" is not null then false else "routines"\."isActive" end/);
      assert.match(setClause, /"name" = /);
      assert.match(sql, /"userEmail" = \$\d+/); assert.match(sql, /"agentId" = \$\d+/);
      assert.match(sql, /"routineId" = \$\d+/); assert.match(sql, /"xmin"::text = \$\d+/);
      assert.ok(params.includes(email)); assert.ok(params.includes(agentId)); assert.ok(params.includes(routineId)); assert.ok(params.includes("42"));
      assert.equal(result.name, routine.name); assert.equal(result.isActive, isActive);
      assert.equal(result.nextRunAt?.getTime() ?? null, nextRunAt?.getTime() ?? null);
      assert.match(f.queries[1].sql, /^update "routineRuns" set "cancelRequested" = /);
      assert.ok(f.queries[1].params.includes(email));
    }
  }
});

test("explicit rescheduling and deactivation still write their chosen next-run state", async () => {
  for (const action of [
    { input: { agentId, routineId, expectedVersion: "42", routine }, nextRunAt: new Date("2030-12-01T04:00:00Z"), changesActivation: false },
    { input: { agentId, routineId, expectedVersion: "42", isActive: false }, nextRunAt: null, changesActivation: true },
  ]) {
    const f = fixture({ isActive: true, nextRunAt: action.nextRunAt, input: action.input });
    const result = await updateRoutineForUser(action.input, email, action.nextRunAt, f.database);
    const setClause = f.queries[0].sql.split(" where ")[0];
    assert.match(setClause, /"nextRunAt" = /);
    if (action.changesActivation) assert.match(setClause, /"isActive" = \$\d+/);
    else assert.match(setClause, /else "routines"\."isActive" end/);
    assert.equal(result.nextRunAt?.getTime() ?? null, action.nextRunAt?.getTime() ?? null);
  }
});
