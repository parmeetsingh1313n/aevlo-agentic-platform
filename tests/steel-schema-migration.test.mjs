import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { installSteelSessionSchema } from "../scripts/steel-session-schema.mjs";

const source = await readFile(new URL("../drizzle/0008_steel_browser_sessions.sql", import.meta.url), "utf8");
const columns = [
  ["creationKey", "character varying", "NO", 36], ["userEmail", "text", "NO", null],
  ["agentId", "character varying", "NO", 36], ["ownerKey", "character varying", "NO", 64],
  ["profileId", "character varying", "YES", 128], ["sessionId", "character varying", "YES", 128],
  ["state", "character varying", "NO", 24], ["createdAt", "timestamp with time zone", "NO", null],
  ["expiresAt", "timestamp with time zone", "YES", null], ["lastActivityAt", "timestamp with time zone", "YES", null],
  ["updatedAt", "timestamp with time zone", "NO", null],
].map(([column_name, data_type, is_nullable, character_maximum_length]) => ({ column_name, data_type, is_nullable, character_maximum_length,
  column_default: column_name === "state" ? "'pending'::character varying" : ["createdAt", "updatedAt"].includes(column_name) ? "now()" : null }));
const constraints = [
  { conname: "steelBrowserSessions_pkey", contype: "p", definition: 'PRIMARY KEY ("creationKey")' },
  { conname: "steelBrowserSessions_sessionId_unique", contype: "u", definition: 'UNIQUE ("sessionId")' },
];
const indexes = [
  ["steel_browser_sessions_cleanup_idx", 'state, "expiresAt"'], ["steel_browser_sessions_owner_idx", '"userEmail", "agentId"'],
  ["steel_browser_sessions_profile_idx", '"profileId", "updatedAt"'],
].map(([indexname, names]) => ({ indexname, indexdef: `CREATE INDEX ${indexname} ON public."steelBrowserSessions" USING btree (${names})` }));

// SQL transport is the external boundary. The installer emits real migration
// statements; the fixture refuses any mutation to an existing application table.
function database(options = {}) {
  let exists = options.exists ?? false;
  const calls = [], created = [];
  const historicRows = [{ provider: "firecrawl", profileId: "saved-old-profile", sessionId: "saved-old-session" },
    { provider: "browserbase", profileId: "earlier-profile", sessionId: "earlier-session" }];
  const query = async text => {
    calls.push(text);
    if (text.startsWith("SELECT pg_advisory_xact_lock")) return [];
    if (text.startsWith("SELECT to_regclass")) return [{ name: exists ? '"steelBrowserSessions"' : null }];
    if (/^CREATE TABLE "steelBrowserSessions"/.test(text)) { assert.equal(exists, false); exists = true; created.push(text); return []; }
    if (/^CREATE INDEX "steel_browser_sessions_/.test(text)) { created.push(text); return []; }
    if (text.includes("FROM information_schema.columns")) return structuredClone(options.columns ?? columns);
    if (text.includes("FROM pg_constraint")) return structuredClone(options.constraints ?? constraints);
    if (text.includes("FROM pg_indexes")) return structuredClone(options.indexes ?? indexes);
    throw new Error(`Unexpected SQL transport operation: ${text}`);
  };
  return { query, calls, created, historicRows, get exists() { return exists; } };
}

test("Steel installer creates a separate registry once and preserves historic provider IDs", async () => {
  const db = database(), originalRows = structuredClone(db.historicRows);
  assert.equal(await installSteelSessionSchema(db.query, source), "created");
  assert.equal(db.exists, true);
  assert.equal(db.created.length, 4);
  assert.deepEqual(db.historicRows, originalRows);
  assert.equal(await installSteelSessionSchema(db.query, source), "existing");
  assert.equal(db.created.length, 4, "A repeated installation must verify instead of recreating storage.");
  assert.equal(db.calls.filter(text => /firecrawl|browserbase|agentBrowsers/i.test(text)).length, 0, "Retired IDs never become Steel rows.");
});

test("Steel installer rejects extra migration operations before opening storage", async () => {
  const db = database();
  await assert.rejects(() => installSteelSessionSchema(db.query, `${source}\nUPDATE "agentBrowsers" SET provider='steel';`), /unexpected operation|migration differs/i);
  assert.equal(db.calls.length, 0);
  assert.equal(db.exists, false);
});

test("Steel installer supports PostgreSQL 18 cataloged NOT NULL constraints without weakening ownership", async () => {
  const notNull = [
    { conname: "steelBrowserSessions_agentId_not_null", contype: "n", definition: 'NOT NULL "agentId"' },
    { conname: "steelBrowserSessions_createdAt_not_null", contype: "n", definition: 'NOT NULL "createdAt"' },
    { conname: "steelBrowserSessions_creationKey_not_null", contype: "n", definition: 'NOT NULL "creationKey"' },
    { conname: "steelBrowserSessions_ownerKey_not_null", contype: "n", definition: 'NOT NULL "ownerKey"' },
    { conname: "steelBrowserSessions_state_not_null", contype: "n", definition: 'NOT NULL state' },
    { conname: "steelBrowserSessions_updatedAt_not_null", contype: "n", definition: 'NOT NULL "updatedAt"' },
    { conname: "steelBrowserSessions_userEmail_not_null", contype: "n", definition: 'NOT NULL "userEmail"' },
  ];
  const db = database({ exists: true, constraints: [...constraints, ...notNull] });
  assert.equal(await installSteelSessionSchema(db.query, source), "existing");
  assert.equal(db.created.length, 0);
  const incompatible = database({ exists: true, constraints: [...constraints, ...notNull,
    { conname: "forbidden_profile_not_null", contype: "n", definition: 'NOT NULL "profileId"' }] });
  await assert.rejects(() => installSteelSessionSchema(incompatible.query, source), /constraints/i);
});

test("Steel installer refuses incompatible existing registry ownership or indexes", async () => {
  const invalid = [
    { columns: columns.map(column => column.column_name === "profileId" ? { ...column, is_nullable: "NO" } : column) },
    { columns: columns.map(column => column.column_name === "ownerKey" ? { ...column, character_maximum_length: 16 } : column) },
    { constraints: [...constraints, { conname: "foreign_agent", contype: "f", definition: 'FOREIGN KEY ("agentId") REFERENCES "agentConfig"("agentId") ON DELETE CASCADE' }] },
    { indexes: indexes.map(index => index.indexname === "steel_browser_sessions_owner_idx" ? { ...index, indexdef: 'CREATE INDEX wrong ON public."steelBrowserSessions" USING btree ("sessionId")' } : index) },
  ];
  for (const options of invalid) {
    const db = database({ exists: true, ...options });
    await assert.rejects(() => installSteelSessionSchema(db.query, source), /storage differs|constraints|indexes/i);
    assert.equal(db.created.length, 0);
  }
});
