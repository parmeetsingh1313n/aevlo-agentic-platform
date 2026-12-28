import { createHash } from "node:crypto";

const migrationHash = "a869adc9c7d936bfa86a070bd8348bb7300b35e5497d81276a051bbfcacce46c";
const browserMigrationHash = "3a01b67979f78df7cb5c16b5702d1b831012fbf29bb9588359df9b8f1812f476";
const expected = {
  agentChatArchive: {
    columns: [
      ["id", "integer", true, "serial"], ["agentId", "character varying(36)", true],
      ["userEmail", "text", true], ["role", "text", true], ["content", "text", true],
      ["contextEligible", "boolean", true, "false"], ["createdAt", "timestamp with time zone", true],
      ["runId", "character varying(36)", false], ["routineName", "text", false],
    ],
    primaryKey: "id",
    ownerKey: "agent_chat_archive_agent_owner_fk",
  },
  agentChatMemory: {
    columns: [
      ["agentId", "character varying(36)", true], ["userEmail", "text", true],
      ["throughId", "integer", true], ["summary", "text", true],
    ],
    primaryKey: "agentId",
    ownerKey: "agent_chat_memory_agent_owner_fk",
  },
  browserSessionSummaries: {
    columns: [
      ["id", "character varying(36)", true], ["agentId", "character varying(36)", true],
      ["userEmail", "text", true], ["provider", "character varying(24)", true],
      ["sessionId", "character varying(128)", true], ["startedAt", "timestamp with time zone", false],
      ["closedAt", "timestamp with time zone", false], ["closeReason", "character varying(24)", false],
      ["summary", "text", true], ["archiveId", "integer", false], ["archived", "boolean", true, "false"],
    ],
    primaryKey: "id",
    ownerKey: "browser_summary_agent_owner_fk",
  },
};

const columnsQuery = `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
  a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_value,
  pg_get_serial_sequence(format('%I.%I', n.nspname, t.relname), a.attname)::regclass::text AS owned_sequence
  FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
  WHERE n.nspname='public' AND t.relname=$1 AND t.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`;
const keysQuery = `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition
  FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  WHERE n.nspname='public' AND t.relname=$1 AND c.convalidated AND
  (c.contype='p' OR (c.contype='f' AND c.confrelid='public."agentConfig"'::regclass))`;
const indexesQuery = `SELECT pg_get_indexdef(i.indexrelid) AS definition FROM pg_index i
  WHERE i.indrelid=to_regclass(format('public.%I', $1::text)) AND i.indisvalid AND i.indisready`;
const compact = value => value.replace(/[";\s]/g, "").replace(/public\./g, "");
const ownerDefinition = compact('FOREIGN KEY ("agentId","userEmail") REFERENCES "agentConfig"("agentId","userEmail") ON UPDATE CASCADE ON DELETE CASCADE');

async function verifyTable(query, table, statements) {
  const { columns, primaryKey, ownerKey } = expected[table];
  const actual = await query(columnsQuery, [table]);
  if (actual.length !== columns.length) throw new Error(`Incompatible public.${table} columns.`);
  for (const [name, type, required, defaultValue = null] of columns) {
    const column = actual.find(row => row.name === name);
    const matchesDefault = defaultValue === "serial"
      ? column?.owned_sequence && column.default_value === `nextval('${column.owned_sequence}'::regclass)`
      : column?.default_value === defaultValue;
    if (!matchesDefault || column.type !== type || column.required !== required) {
      throw new Error(`Incompatible public.${table}.${name} storage.`);
    }
  }
  const keys = await query(keysQuery, [table]);
  if (!keys.some(row => compact(row.definition) === compact(`PRIMARY KEY (${primaryKey})`)) ||
      !keys.some(row => row.name === ownerKey && compact(row.definition) === ownerDefinition)) {
    throw new Error(`Incompatible public.${table} identity or agent ownership cascade.`);
  }
  if (table !== "agentChatMemory") {
    const indexes = await query(indexesQuery, [table]);
    for (const statement of statements.filter(sql => /^CREATE (?:UNIQUE )?INDEX/.test(sql))) {
      if (!indexes.some(row => compact(row.definition) === compact(statement))) {
        throw new Error(`Incompatible public.${table} indexes.`);
      }
    }
  }
}

/** The caller owns a single transaction. Never rewrite active history or repair mismatched tables. */
export async function installChatHistorySchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== migrationHash) {
    throw new Error("Chat history migration differs from the reviewed additive migration.");
  }
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  await query("SELECT pg_advisory_xact_lock(712508014)");
  const existing = await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_type='BASE TABLE' AND table_name IN ('agentConfig','agentChatHistory','agentChatArchive','agentChatMemory')`);
  const names = new Set(existing.map(row => row.table_name));
  if (!names.has("agentConfig") || !names.has("agentChatHistory")) {
    throw new Error("Chat history storage requires the existing agent and active conversation tables.");
  }
  const historyKeys = await query(keysQuery, ["agentChatHistory"]);
  if (!historyKeys.some(row => compact(row.definition) === ownerDefinition)) {
    throw new Error("Active chat history requires its agent ownership cascade.");
  }
  const chatTables = ["agentChatArchive", "agentChatMemory"];
  for (const table of chatTables) {
    if (names.has(table)) await verifyTable(query, table, statements);
  }
  const missing = chatTables.filter(table => !names.has(table));
  for (const table of missing) {
    for (const statement of statements.filter(sql => sql.includes(`"${table}"`))) {
      await query(statement.replace(`"${table}"`, `public."${table}"`));
    }
    await verifyTable(query, table, statements);
  }
  return missing.length ? "created" : "existing";
}

/** Called inside the same transaction as the prerequisite chat archive check. */
export async function installBrowserSummariesSchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== browserMigrationHash) {
    throw new Error("Browser session migration differs from the reviewed additive migration.");
  }
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  const table = "browserSessionSummaries";
  await query("SELECT pg_advisory_xact_lock(712508015)");
  const existing = await query(`SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name='browserSessionSummaries'`);
  if (!existing.length) {
    for (const statement of statements) await query(statement.replace(`"${table}"`, `public."${table}"`));
  }
  await verifyTable(query, table, statements);
  return existing.length ? "existing" : "created";
}
