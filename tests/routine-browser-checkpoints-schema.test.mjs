import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { installRoutineBrowserCheckpointsSchema } from "../scripts/routine-browser-checkpoints-schema.mjs";

const source = await readFile(new URL("../drizzle/0012_routine_browser_checkpoints.sql", import.meta.url), "utf8");
const names = ["executionId", "executionLeaseExpiresAt", "browserCheckpoint", "details"];
const definitions = names.map((column_name, index) => ({ column_name, data_type: index === 0 ? "character varying" : index === 1 ? "timestamp with time zone" : "jsonb",
  character_maximum_length: index === 0 ? 36 : null, is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" }));
function fixture(initial = []) {
  const columns = structuredClone(initial), writes = [];
  const query = async text => {
    if (text.startsWith("SELECT pg_advisory")) return [];
    if (text.includes("information_schema.tables")) return [{ table_name: "routineRuns" }];
    if (text.includes("information_schema.columns")) { assert.match(text, /table_schema='public'/); return structuredClone(columns); }
    const match = text.match(/^ALTER TABLE public\."routineRuns" ADD COLUMN "([^"]+)"/);
    assert.ok(match); assert.ok(names.includes(match[1])); writes.push(text); columns.push(definitions.find(column => column.column_name === match[1])); return [];
  };
  return { columns, writes, query };
}
test("checkpoint installer adds only reviewed nullable columns and repeats without rewriting storage", async () => {
  const f = fixture(); assert.equal(await installRoutineBrowserCheckpointsSchema(f.query, source), "created");
  assert.equal(f.writes.length, 4); assert.equal(await installRoutineBrowserCheckpointsSchema(f.query, source), "existing"); assert.equal(f.writes.length, 4);
});
test("checkpoint installer resumes partial installation and rejects incompatible existing storage before writes", async () => {
  const partial = fixture(definitions.slice(0, 2)); assert.equal(await installRoutineBrowserCheckpointsSchema(partial.query, source), "created"); assert.equal(partial.writes.length, 2);
  const bad = fixture([{ ...definitions[0], character_maximum_length: 64 }]);
  await assert.rejects(() => installRoutineBrowserCheckpointsSchema(bad.query, source), /incompatible/i); assert.equal(bad.writes.length, 0);
});
test("checkpoint installer rejects unreviewed SQL before any catalog operation", async () => {
  for (const changed of [`${source}\nDELETE FROM "routineRuns";`, source.replace("varchar(36)", "text")]) {
    await assert.rejects(() => installRoutineBrowserCheckpointsSchema(() => assert.fail("Unreviewed source cannot access storage"), changed), /reviewed/i);
  }
});
