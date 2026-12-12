const reviewed = [
  'ALTER TABLE "routineRuns" ADD COLUMN "executionId" varchar(36);',
  'ALTER TABLE "routineRuns" ADD COLUMN "executionLeaseExpiresAt" timestamp with time zone;',
  'ALTER TABLE "routineRuns" ADD COLUMN "browserCheckpoint" jsonb;',
  'ALTER TABLE "routineRuns" ADD COLUMN "details" jsonb;',
];
const expected = [
  ["executionId", "character varying", 36], ["executionLeaseExpiresAt", "timestamp with time zone", null],
  ["browserCheckpoint", "jsonb", null], ["details", "jsonb", null],
];
const columnQuery = "SELECT column_name, data_type, character_maximum_length, is_nullable, column_default, domain_name, is_identity, is_generated FROM information_schema.columns WHERE table_schema='public' AND table_name='routineRuns' AND column_name IN ('executionId','executionLeaseExpiresAt','browserCheckpoint','details')";
function verify(columns, requireAll) {
  for (const [name, type, length] of expected) {
    const matches = columns.filter(column => column.column_name === name);
    if (!matches.length && !requireAll) continue;
    const [column] = matches;
    if (matches.length !== 1 || column.data_type !== type || column.character_maximum_length !== length || column.is_nullable !== "YES" ||
      column.column_default != null || column.domain_name != null || column.is_identity !== "NO" || column.is_generated !== "NEVER") {
      throw new Error(`Checkpoint storage has missing or incompatible public.routineRuns.${name} storage.`);
    }
  }
}
/** Transaction ownership belongs to the caller; failed verification rolls back additions. */
export async function installRoutineBrowserCheckpointsSchema(query, source) {
  const statements = typeof source === "string" ? source.split("--> statement-breakpoint").map(statement => statement.trim()).filter(Boolean) : [];
  if (statements.length !== reviewed.length || statements.some((statement, index) => statement !== reviewed[index])) {
    throw new Error("Checkpoint migration differs from the reviewed additive migration; no storage operation was authorized.");
  }
  await query("SELECT pg_advisory_xact_lock(712508012)");
  const tables = await query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name='routineRuns'");
  if (tables.length !== 1 || tables[0].table_name !== "routineRuns") throw new Error("Checkpoint storage requires the existing public.routineRuns base table.");
  const columns = await query(columnQuery); verify(columns, false);
  let added = false;
  for (const [index, [name]] of expected.entries()) {
    if (!columns.some(column => column.column_name === name)) {
      await query(reviewed[index].replace(/^ALTER TABLE /, "ALTER TABLE public.")); added = true;
    }
  }
  verify(await query(columnQuery), true);
  return added ? "created" : "existing";
}
