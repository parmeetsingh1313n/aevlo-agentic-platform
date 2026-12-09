const reviewedSource = 'ALTER TABLE "agentBrowsers" ADD COLUMN "closedSessionId" varchar(128);\n--> statement-breakpoint\nALTER TABLE "agentBrowsers" ADD COLUMN "closeReason" varchar(24);';
const expectedColumns = [["closedSessionId", 128], ["closeReason", 24]];
const columnQuery = "SELECT table_name, column_name, is_nullable, data_type, character_maximum_length, column_default, domain_name, is_identity, is_generated FROM information_schema.columns WHERE table_schema='public' AND table_name='agentBrowsers' AND column_name IN ('closedSessionId', 'closeReason') ORDER BY ordinal_position";
function verifyColumns(columns, requireAll) {
  for (const [name, length] of expectedColumns) {
    const matches = columns.filter(column => column.table_name === "agentBrowsers" && column.column_name === name);
    if (matches.length === 0 && !requireAll) continue;
    const [column] = matches;
    if (matches.length !== 1 || column.data_type !== "character varying" || column.character_maximum_length !== length ||
      column.is_nullable !== "YES" || column.column_default != null || column.domain_name != null ||
      column.is_identity !== "NO" || column.is_generated !== "NEVER") {
      throw new Error(`Browser closure storage has a missing or incompatible public.agentBrowsers.${name} column.`);
    }
  }
}

/** The caller must supply a transaction so failed verification rolls back additions. */
export async function installBrowserClosureSchema(query, source) {
  if (typeof source !== "string" || source.replace(/\r\n/g, "\n").trim() !== reviewedSource) {
    throw new Error("The browser closure migration differs from the reviewed additive migration; no storage operation was authorized.");
  }
  await query("SELECT pg_advisory_xact_lock(712508004)");
  const tables = await query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name='agentBrowsers'");
  if (!tables.some(table => table.table_name === "agentBrowsers")) throw new Error("Browser closure storage requires the existing public.agentBrowsers base table; no columns were added.");
  const columns = await query(columnQuery);
  verifyColumns(columns, false);
  let added = false;
  for (const [name, length] of expectedColumns) {
    if (!columns.some(column => column.column_name === name)) {
      await query(`ALTER TABLE public."agentBrowsers" ADD COLUMN "${name}" varchar(${length});`);
      added = true;
    }
  }
  verifyColumns(await query(columnQuery), true);
  return added ? "created" : "existing";
}
