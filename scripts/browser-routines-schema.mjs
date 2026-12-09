import { createHash } from "node:crypto";

// Only the reviewed additive 0009 migration is authorized. Line endings may
// differ across checkouts; any other source change requires a new review.
const migrationDigest = "d7142ea2570f9d12679dc856f1c905af5872a1918f3a9a5952433119f1bac2d0";
const expectedColumns = [
  ["agentBrowsers", "taskLeaseId", "character varying", 36],
  ["agentBrowsers", "taskLeaseExpiresAt", "timestamp with time zone", null],
  ["routines", "browser", "jsonb", null],
];
const columnQuery = "SELECT table_name, column_name, is_nullable, data_type, character_maximum_length, column_default, domain_name, is_identity, is_generated FROM information_schema.columns WHERE table_schema='public' AND ((table_name='agentBrowsers' AND column_name IN ('taskLeaseId', 'taskLeaseExpiresAt')) OR (table_name='routines' AND column_name='browser')) ORDER BY table_name, ordinal_position";

function verifyColumns(columns, requireAll) {
  for (const [table, name, type, length] of expectedColumns) {
    const matches = columns.filter(column => column.table_name === table && column.column_name === name);
    if (matches.length === 0 && !requireAll) continue;
    const [column] = matches;
    if (matches.length !== 1 || column.data_type !== type || column.character_maximum_length !== length ||
      column.is_nullable !== "YES" || column.column_default != null || column.domain_name != null ||
      column.is_identity !== "NO" || column.is_generated !== "NEVER") {
      throw new Error(`Browser-routine storage has a missing or incompatible public.${table}.${name} column; the required definition differs.`);
    }
  }
}

/** Caller supplies a transaction so failed verification rolls back additions. */
export async function installBrowserRoutinesSchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== migrationDigest) {
    throw new Error("The browser-routine migration differs from the reviewed additive migration; no storage operation was authorized.");
  }
  const statements = source.split("--> statement-breakpoint").map(statement => statement.trim()).filter(Boolean);
  await query("SELECT pg_advisory_xact_lock(712508002)");
  const tables = await query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name IN ('agentBrowsers', 'routines')");
  if (!["agentBrowsers", "routines"].every(name => tables.some(table => table.table_name === name))) {
    throw new Error("Browser-routine storage requires the existing public agentBrowsers and routines base tables; no columns were added.");
  }
  const columns = await query(columnQuery);
  verifyColumns(columns, false);
  let added = false;
  for (const [index, [table, name]] of expectedColumns.entries()) {
    if (!columns.some(column => column.table_name === table && column.column_name === name)) {
      // The reviewed migration omits schema names. Qualify its fixed table
      // target so a connection search_path cannot redirect these additions.
      await query(statements[index].replace(/^ALTER TABLE /, "ALTER TABLE public."));
      added = true;
    }
  }
  verifyColumns(await query(columnQuery), true);
  return added ? "created" : "existing";
}
