import assert from "node:assert/strict";
import test from "node:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { listWorkspaceRoutinesForUser } = loadModule("db/workspace-routines.ts");

test("the workspace query scopes every joined agent and routine to the authenticated owner", async () => {
  const calls = [];
  const database = drizzle(async (query, params) => { calls.push({ query, params }); return { rows: [] }; });
  assert.deepEqual(await listWorkspaceRoutinesForUser(" OWNER@EXAMPLE.TEST ", database), []);
  assert.equal(calls.length, 1);
  const { query, params } = calls[0];
  assert.deepEqual(params, ["owner@example.test"]);
  assert.match(query, /inner join "agentConfig" on \("routines"\."agentId" = "agentConfig"\."agentId" and "routines"\."userEmail" = "agentConfig"\."userEmail"\)/);
  assert.match(query, /where "routines"\."userEmail" = \$1/);
  assert.match(query, /order by case when "routines"\."isActive" and "routines"\."nextRunAt" is not null then 0 when "routines"\."isActive" then 1 else 2 end, "routines"\."nextRunAt" asc nulls last/);
  assert.doesNotMatch(query, /"routines"\."instructions"/);
});
