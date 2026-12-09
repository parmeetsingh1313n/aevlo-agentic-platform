import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { installBrowserRoutinesSchema } from "../scripts/browser-routines-schema.mjs";

const source = await readFile(new URL("../drizzle/0009_quiet_kabuki.sql", import.meta.url), "utf8");
const leaseId = { table_name: "agentBrowsers", column_name: "taskLeaseId", data_type: "character varying", character_maximum_length: 36,
  is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" };
const leaseExpiry = { table_name: "agentBrowsers", column_name: "taskLeaseExpiresAt", data_type: "timestamp with time zone", character_maximum_length: null,
  is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" };
const browser = { table_name: "routines", column_name: "browser", data_type: "jsonb", character_maximum_length: null,
  is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" };
const definitions = [leaseId, leaseExpiry, browser];

// The query transport is the external boundary. Only the three reviewed ADD
// COLUMN statements can mutate this fixture; row updates and other DDL fail.
// Requiring explicit public qualification prevents a connection search_path
// from redirecting the reviewed additions into another schema.
function database(options = {}) {
  let columns = structuredClone(options.columns ?? []);
  const calls = [], writes = [];
  const rows = {
    agentBrowsers: [{ agentId: "existing-agent", provider: "steel", profileId: "saved-profile", sessionId: "saved-session" }],
    routines: [{ routineId: "saved-routine", isActive: true, instruction: "Keep the saved definition" }],
  };
  let reads = 0;
  const query = async text => {
    calls.push(text);
    if (/^SELECT pg_advisory_xact_lock\(\d+\)$/.test(text)) return [];
    if (text.includes("FROM information_schema.tables")) {
      assert.match(text, /table_schema\s*=\s*'public'/);
      assert.match(text, /table_type\s*=\s*'BASE TABLE'/);
      return (options.tables ?? ["agentBrowsers", "routines"]).map(table_name => ({ table_name }));
    }
    if (text.includes("FROM information_schema.columns")) {
      assert.match(text, /table_schema\s*=\s*'public'/);
      reads += 1;
      return structuredClone(reads > 1 && options.finalColumns ? options.finalColumns : columns);
    }
    const column = {
      'ALTER TABLE public."agentBrowsers" ADD COLUMN "taskLeaseId" varchar(36);': leaseId,
      'ALTER TABLE public."agentBrowsers" ADD COLUMN "taskLeaseExpiresAt" timestamp with time zone;': leaseExpiry,
      'ALTER TABLE public."routines" ADD COLUMN "browser" jsonb;': browser,
    }[text];
    if (column) {
      assert.equal(columns.some(value => value.table_name === column.table_name && value.column_name === column.column_name), false,
        "A repeated installation must not add an existing column.");
      columns.push(structuredClone(column));
      writes.push(text);
      return [];
    }
    throw new Error(`Unexpected SQL transport operation: ${text}`);
  };
  const transaction = async callback => {
    const originalColumns = structuredClone(columns);
    try { return await callback(query); }
    catch (error) { columns = originalColumns; throw error; }
  };
  return { query, transaction, calls, writes, rows, get columns() { return structuredClone(columns); } };
}

test("browser-routine installer adds only the reviewed columns once and preserves saved rows", async () => {
  const db = database(), rows = structuredClone(db.rows);
  assert.equal(await db.transaction(query => installBrowserRoutinesSchema(query, source)), "created");
  assert.deepEqual(db.columns, definitions);
  assert.deepEqual(db.rows, rows);
  assert.equal(db.writes.length, 3);
  assert.match(db.calls[0], /^SELECT pg_advisory_xact_lock/);
  assert.ok(db.calls.findIndex(text => text.includes("FROM information_schema.columns")) < db.calls.findIndex(text => text.startsWith("ALTER TABLE")),
    "Catalog compatibility must be checked before any additive mutation.");
  assert.equal(await db.transaction(query => installBrowserRoutinesSchema(query, source)), "existing");
  assert.equal(db.writes.length, 3);
});

test("browser-routine installer resumes a partially applied migration without rewriting existing columns", async () => {
  for (const columns of [[leaseId], [leaseExpiry, browser], [browser]]) {
    const db = database({ columns });
    assert.equal(await db.transaction(query => installBrowserRoutinesSchema(query, source)), "created");
    assert.equal(db.writes.length, 3 - columns.length);
    assert.equal(db.columns.length, 3);
    for (const column of definitions) assert.deepEqual(db.columns.find(value => value.column_name === column.column_name), column);
  }
});

test("browser-routine installer accepts LF and CRLF versions of the same reviewed source", async () => {
  const lf = source.replace(/\r\n/g, "\n");
  for (const version of [lf, lf.replace(/\n/g, "\r\n")]) {
    const db = database({ columns: definitions });
    assert.equal(await installBrowserRoutinesSchema(db.query, version), "existing");
    assert.equal(db.writes.length, 0);
  }
});

test("browser-routine installer rejects altered source before inspecting or changing storage", async () => {
  for (const version of [undefined, source.replace("varchar(36)", "varchar(64)"), `${source}\nUPDATE "routines" SET "isActive" = false;`]) {
    const db = database();
    await assert.rejects(() => installBrowserRoutinesSchema(db.query, version), /reviewed|migration differs/i);
    assert.equal(db.calls.length, 0);
    assert.equal(db.writes.length, 0);
  }
});

test("browser-routine installer requires both existing public base tables before adding columns", async () => {
  for (const tables of [[], ["agentBrowsers"], ["routines"]]) {
    const db = database({ tables });
    await assert.rejects(() => installBrowserRoutinesSchema(db.query, source), /base tables|missing.*table/i);
    assert.equal(db.writes.length, 0);
  }
});

test("browser-routine installer refuses incompatible existing target columns before adding missing ones", async () => {
  const incompatible = [
    { ...leaseId, data_type: "text", character_maximum_length: null },
    { ...leaseId, character_maximum_length: 64 },
    { ...leaseExpiry, data_type: "timestamp without time zone" },
    { ...browser, data_type: "json" },
    { ...browser, is_nullable: "NO" },
    { ...leaseId, column_default: "gen_random_uuid()" },
    { ...browser, column_default: "'{}'::jsonb" },
    { ...browser, domain_name: "browser_settings" },
    { ...browser, is_generated: "ALWAYS" },
  ];
  for (const column of incompatible) {
    const db = database({ columns: [column] });
    await assert.rejects(() => installBrowserRoutinesSchema(db.query, source), /incompatible|differs/i);
    assert.equal(db.writes.length, 0, `${column.table_name}.${column.column_name} must be checked before missing columns are added.`);
  }
});

test("browser-routine installer verifies newly added columns and lets its caller roll back a mismatch", async () => {
  for (const finalColumns of [definitions.slice(0, 2), [leaseId, { ...leaseExpiry, is_nullable: "NO" }, browser]]) {
    const db = database({ finalColumns });
    await assert.rejects(() => db.transaction(query => installBrowserRoutinesSchema(query, source)), /incompatible|differs|missing/i);
    assert.equal(db.writes.length, 3, "The final catalog check follows the reviewed additive statements.");
    assert.deepEqual(db.columns, [], "The transaction caller can roll back all additions after verification fails.");
  }
});
