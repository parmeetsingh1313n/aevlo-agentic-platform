import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const closureSchema = await import("../scripts/browser-closure-schema.mjs").catch(() => ({}));
const source = await readFile(new URL("../drizzle/0011_browser_closure.sql", import.meta.url), "utf8").catch(() => "");
const definitions = [
  { table_name: "agentBrowsers", column_name: "closedSessionId", data_type: "character varying", character_maximum_length: 128 },
  { table_name: "agentBrowsers", column_name: "closeReason", data_type: "character varying", character_maximum_length: 24 },
].map(column => ({ ...column, is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" }));
function fixture(existing = [], baseExists = true) {
  const columns = structuredClone(existing), calls = [];
  return { columns, calls, query: async text => {
    calls.push(text);
    if (text.includes("information_schema.tables")) return baseExists ? [{ table_name: "agentBrowsers" }] : [];
    if (text.includes("information_schema.columns")) return structuredClone(columns);
    if (text.startsWith("ALTER TABLE")) {
      const name = text.includes('"closedSessionId"') ? "closedSessionId" : "closeReason";
      columns.push(structuredClone(definitions.find(column => column.column_name === name)));
    }
    return [];
  } };
}
test("closure installer adds only missing nullable metadata and is idempotent", async () => {
  assert.equal(typeof closureSchema.installBrowserClosureSchema, "function");
  for (const initial of [[], definitions.slice(0, 1), definitions]) {
    const f = fixture(initial);
    assert.equal(await closureSchema.installBrowserClosureSchema(f.query, source), initial.length === 2 ? "existing" : "created");
    assert.equal(f.calls.filter(text => text.startsWith("ALTER TABLE")).length, 2 - initial.length);
    assert.ok(f.calls.filter(text => text.startsWith("ALTER TABLE")).every(text => /^ALTER TABLE public\."agentBrowsers" ADD COLUMN /.test(text)));
    assert.equal(await closureSchema.installBrowserClosureSchema(f.query, source), "existing");
  }
});
test("closure installer rejects altered operations and incompatible existing columns before writes", async () => {
  assert.equal(typeof closureSchema.installBrowserClosureSchema, "function");
  const changed = fixture();
  await assert.rejects(closureSchema.installBrowserClosureSchema(changed.query, source + '\nDROP TABLE "agentBrowsers";'), /reviewed additive migration/);
  assert.deepEqual(changed.calls, []);
  for (const extra of [{ data_type: "text" }, { character_maximum_length: 127 }, { is_nullable: "NO" }, { column_default: "'unknown'" }, { is_generated: "ALWAYS" }]) {
    const f = fixture([{ ...definitions[0], ...extra }]);
    await assert.rejects(closureSchema.installBrowserClosureSchema(f.query, source), /incompatible/);
    assert.ok(!f.calls.some(text => text.startsWith("ALTER TABLE")));
  }
  const missing = fixture([], false);
  await assert.rejects(closureSchema.installBrowserClosureSchema(missing.query, source), /existing.*base table/);
  assert.ok(!missing.calls.some(text => text.startsWith("ALTER TABLE")));
});
