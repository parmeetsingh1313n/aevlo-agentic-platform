import assert from "node:assert/strict";
import test from "node:test";
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { routines, agentConfig, users } = loadModule("db/schema.ts");
const columns = getTableColumns(routines);
const config = getTableConfig(routines);

test("routine storage requires a stable identity and complete draft without activating scheduled work", () => {
  assert.equal(getTableName(routines), "routines");
  assert.equal(columns.id.primary, true);
  assert.equal(columns.routineId.notNull, true);
  assert.equal(columns.routineId.isUnique, true, "A future retried create must not duplicate the same routine identity.");
  assert.equal(columns.routineId.length, 36);
  for (const key of ["agentId", "userEmail", "name", "goal", "instructions", "schedule", "tools", "isActive", "createdAt"]) {
    assert.equal(columns[key].notNull, true, `${key} must be present in a stored routine.`);
  }
  assert.equal(columns.name.length, 120);
  assert.equal(columns.schedule.getSQLType(), "jsonb");
  assert.equal(columns.tools.getSQLType(), "jsonb");
  assert.equal(JSON.stringify(columns.tools.default), "[]");
  assert.equal(columns.isActive.default, false, "Creating a record must never implicitly activate it.");
  assert.equal(columns.nextRunAt.notNull, false);
  assert.equal(columns.nextRunAt.hasDefault, false, "Storage must not invent a next execution time.");
  assert.equal(columns.createdAt.hasDefault, true);
});

test("routine references preserve both agent and owner integrity and index their lookup paths", () => {
  const references = config.foreignKeys.map((foreignKey) => foreignKey.reference());
  assert.equal(references.length, 2);
  const agentReference = references.find((reference) => reference.columns[0] === columns.agentId);
  assert.equal(agentReference.foreignTable, agentConfig);
  assert.equal(agentReference.foreignColumns[0], getTableColumns(agentConfig).agentId);
  const ownerReference = references.find((reference) => reference.columns[0] === columns.userEmail);
  assert.equal(ownerReference.foreignTable, users);
  assert.equal(ownerReference.foreignColumns[0], getTableColumns(users).email);
  const indexedColumns = config.indexes.map((entry) => entry.config.columns.map((column) => column.name));
  assert.ok(indexedColumns.some((names) => names[0] === "userEmail" && names[1] === "agentId"));
  assert.ok(indexedColumns.some((names) => names[0] === "agentId"));
});
