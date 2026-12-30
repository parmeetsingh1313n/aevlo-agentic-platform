import { createHash } from "node:crypto";

const migrationHash = "a869adc9c7d936bfa86a070bd8348bb7300b35e5497d81276a051bbfcacce46c";
const browserMigrationHash = "3a01b67979f78df7cb5c16b5702d1b831012fbf29bb9588359df9b8f1812f476";
const sessionsMigrationHash = "0251f0c28f784fd279621daa499ba691a3150ac34d0c48560e2f33cf8749900a";
const sessionColumns = {
  agentChatHistory: [
    ["sessionId", "character varying(36)", true, "(gen_random_uuid())::text"],
    ["memoryHead", "integer", false],
  ],
  agentChatArchive: [["sessionId", "character varying(36)", false]],
};
const expected = {
  agentKnowledgeWorkflows: {
    columns: [
      ["runId", "character varying(36)", true], ["agentId", "character varying(36)", true],
      ["userEmail", "text", true], ["version", "character varying(48)", true],
      ["status", "character varying(24)", true], ["revision", "integer", true],
      ["scope", "character varying(64)", true], ["binding", "character varying(64)", true],
      ["sources", "jsonb", true], ["expiresAt", "timestamp with time zone", true],
      ["createdAt", "timestamp with time zone", true, "now()"],
      ["updatedAt", "timestamp with time zone", true, "now()"],
    ],
    primaryKey: "runId",
    ownerKey: "knowledge_workflow_owner_fk",
  },
  agentKnowledgeDocuments: {
    columns: [
      ["documentId", "character varying(36)", true], ["agentId", "character varying(36)", true],
      ["userEmail", "text", true], ["title", "character varying(200)", true],
      ["sourceType", "character varying(24)", true], ["contentHash", "character varying(64)", true],
      ["status", "character varying(16)", true, "'ready'::character varying"],
      ["error", "character varying(240)", false], ["metadata", "jsonb", true, "'{}'::jsonb"],
      ["createdAt", "timestamp with time zone", true, "now()"],
      ["updatedAt", "timestamp with time zone", true, "now()"],
    ],
    primaryKey: "documentId",
    ownerKey: "agent_knowledge_documents_agent_owner_fk",
  },
  agentKnowledgeChunks: {
    columns: [
      ["chunkId", "character varying(36)", true], ["documentId", "character varying(36)", true],
      ["agentId", "character varying(36)", true], ["userEmail", "text", true],
      ["chunkIndex", "integer", true], ["content", "text", true],
      ["contentHash", "character varying(64)", true], ["tokenEstimate", "integer", true],
      ["metadata", "jsonb", true, "'{}'::jsonb"], ["createdAt", "timestamp with time zone", true, "now()"],
    ],
    primaryKey: "chunkId",
    ownerKey: "agent_knowledge_chunks_agent_owner_fk",
  },
  agentMemoryProfiles: {
    columns: [
      ["agentId", "character varying(36)", true], ["userEmail", "text", true],
      ["revision", "integer", true, "0"], ["data", "jsonb", true],
      ["updatedAt", "timestamp with time zone", true, "now()"],
    ],
    primaryKey: "agentId",
    ownerKey: "agent_memory_profiles_agent_owner_fk",
  },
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
  agentChatCheckpoints: {
    columns: [
      ["id", "integer", true, "serial"], ["userEmail", "text", true],
      ["agentId", "character varying(36)", true], ["sessionId", "character varying(36)", true],
      ["requestId", "character varying(36)", true], ["throughMessageId", "integer", true],
      ["parentId", "integer", false], ["delta", "jsonb", false], ["summary", "text", false],
      ["title", "text", false], ["createdAt", "timestamp with time zone", true, "now()"],
    ],
    primaryKey: "id",
    ownerKey: "agent_chat_checkpoints_agent_owner_fk",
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

function verifyColumns(table, actual, columns) {
  for (const [name, type, required, defaultValue = null] of columns) {
    const column = actual.find(row => row.name === name);
    const matchesDefault = defaultValue === "serial"
      ? column?.owned_sequence && column.default_value === `nextval('${column.owned_sequence}'::regclass)`
      : column?.default_value === defaultValue;
    if (!matchesDefault || column.type !== type || column.required !== required) {
      throw new Error(`Incompatible public.${table}.${name} storage.`);
    }
  }
}

async function verifyIndexes(query, table, statements) {
  const indexes = await query(indexesQuery, [table]);
  for (const statement of statements.filter(sql => /^CREATE (?:UNIQUE )?INDEX/.test(sql) && sql.includes(` ON "${table}"`))) {
    if (!indexes.some(row => compact(row.definition) === compact(statement))) {
      throw new Error(`Incompatible public.${table} indexes.`);
    }
  }
}

async function verifyTable(query, table, statements) {
  const { columns, primaryKey, ownerKey } = expected[table];
  const actual = await query(columnsQuery, [table]);
  // The 0014 installer must still verify archives after the 0016 upgrade.
  const fields = table === "agentChatArchive" && actual.some(row => row.name === "sessionId")
    ? [...columns, ...sessionColumns.agentChatArchive] : columns;
  if (actual.length !== fields.length) throw new Error(`Incompatible public.${table} columns.`);
  verifyColumns(table, actual, fields);
  const keys = await query(keysQuery, [table]);
  if (!keys.some(row => compact(row.definition) === compact(`PRIMARY KEY (${primaryKey})`)) ||
      !keys.some(row => row.name === ownerKey && compact(row.definition) === ownerDefinition)) {
    throw new Error(`Incompatible public.${table} identity or agent ownership cascade.`);
  }
  if (table !== "agentChatMemory") await verifyIndexes(query, table, statements);
}

export async function installAgentMemorySchema(query, source) {
  const digest = "ca65c24b47b832ea745f04a59b18a03a28f2dde6f0aab2905c010574da388926";
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== digest) {
    throw new Error("Memory migration differs from the reviewed additive migration.");
  }
  await query("SELECT pg_advisory_xact_lock(712508017)");
  const tables = await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_type='BASE TABLE' AND table_name IN ('agentConfig','agentChatCheckpoints','agentMemoryProfiles')`);
  const names = new Set(tables.map(row => row.table_name));
  if (!names.has("agentConfig") || !names.has("agentChatCheckpoints")) {
    throw new Error("Run db:migrate:chat-sessions before installing Memory Manager.");
  }
  const existing = names.has("agentMemoryProfiles");
  if (!existing) await query(source.replace('"agentMemoryProfiles"', 'public."agentMemoryProfiles"').trim());
  await verifyTable(query, "agentMemoryProfiles", []);
  return existing ? "existing" : "created";
}

export async function installKnowledgeWorkflowSchema(query, source) {
  const digest = "7a5b5eae1a5483c9ef253824bd8ece9920cbed6e4ce818590640bb72fa9cb5e1";
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== digest) {
    throw new Error("Workflow migration differs from the reviewed migration.");
  }
  await query("SELECT pg_advisory_xact_lock(712508020)");
  const table = "agentKnowledgeWorkflows";
  const existing = await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_type='BASE TABLE' AND table_name='agentKnowledgeWorkflows'`);
  const statements = source.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
  if (!existing.length) {
    for (const statement of statements) await query(statement.replace('"' + table + '"', 'public."' + table + '"'));
  }
  await verifyTable(query, table, statements);
  return existing.length ? "existing" : "created";
}

export async function installKnowledgeSchema(query, source) {
  const digest = "06e6d0993232424a3f3386cf5d2b56d2c6a498b5b1b6eed836d58bcb24d6e6fa";
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== digest) {
    throw new Error("Knowledge migration differs from the reviewed additive migration.");
  }
  await query("SELECT pg_advisory_xact_lock(712508018)");
  const existing = await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_type='BASE TABLE' AND table_name IN ('agentConfig','agentKnowledgeDocuments','agentKnowledgeChunks')`);
  const names = new Set(existing.map(row => row.table_name));
  if (!names.has("agentConfig")) throw new Error("Knowledge storage requires existing agent tables.");
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  if (names.has("agentKnowledgeDocuments") !== names.has("agentKnowledgeChunks")) throw new Error("Partial knowledge installation is incompatible.");
  if (!names.has("agentKnowledgeDocuments")) {
    for (const statement of statements) {
      await query(statement.replace(/"(agentKnowledgeDocuments|agentKnowledgeChunks)"/, 'public."$1"'));
    }
  }
  await verifyTable(query, "agentKnowledgeDocuments", statements);
  await verifyTable(query, "agentKnowledgeChunks", statements);
  const relation = await query(`SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='agentKnowledgeChunks' AND c.conname='agent_knowledge_chunks_document_fk'
    AND c.confrelid='public."agentKnowledgeDocuments"'::regclass AND c.convalidated`);
  if (!relation.some(row => compact(row.definition) === compact('FOREIGN KEY ("documentId","agentId","userEmail") REFERENCES "agentKnowledgeDocuments"("documentId","agentId","userEmail") ON UPDATE CASCADE ON DELETE CASCADE'))) {
    throw new Error("Incompatible public.agentKnowledgeChunks document ownership constraint.");
  }
  return names.has("agentKnowledgeDocuments") ? "existing" : "created";
}

/** Install the opt-in vector store only after the owner-scoped knowledge tables exist. */
export async function installKnowledgeVectorsSchema(query, source, local = false) {
  const digest = "06e2cc5c274e3076bf711ee623fc9231b2498ba2463a36661b955ec2c85d7377";
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== digest) {
    throw new Error("Knowledge vector migration differs from the reviewed additive migration.");
  }
  await query("SELECT pg_advisory_xact_lock(712508019)");
  const table = local ? "agentKnowledgeLocalVectors" : "agentKnowledgeVectors";
  const dimensions = local ? 384 : 512;
  // Derive the alternate model's table only from the reviewed SQL above.
  if (local) source = source.replaceAll("agentKnowledgeVectors", table).replace("vector(512)", "vector(384)");
  const existing = await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'
    AND table_type='BASE TABLE' AND table_name IN ('agentKnowledgeChunks','${table}')`);
  const names = new Set(existing.map(row => row.table_name));
  if (!names.has("agentKnowledgeChunks")) {
    throw new Error("Knowledge vectors require the existing agent knowledge tables. Run db:migrate:knowledge first.");
  }
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  if (!names.has(table)) {
    for (const statement of statements) await query(statement);
  }
  const columns = await query(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
    FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='${table}' AND t.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`);
  const embedding = columns.find(row => row.name === "embedding");
  const chunkId = columns.find(row => row.name === "chunkId");
  if (columns.length !== 2 || embedding?.type !== `vector(${dimensions})` || !embedding.required ||
      chunkId?.type !== "character varying(36)" || !chunkId.required) {
    throw new Error("Incompatible public.agentKnowledgeVectors columns or embedding dimensions.");
  }
  const constraints = await query(`SELECT c.contype AS type, c.confdeltype AS delete_action, c.confupdtype AS update_action,
      c.convalidated AS validated, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='${table}'`);
  const compact = value => value.replace(/[";\s]/g, "").replace(/public\./g, "");
  const primary = constraints.some(row => row.type === "p" && compact(row.definition) === compact('PRIMARY KEY ("chunkId")'));
  const cascade = constraints.some(row => row.type === "f" && row.delete_action === "c" && row.update_action === "c" && row.validated &&
    compact(row.definition) === compact('FOREIGN KEY ("chunkId") REFERENCES public."agentKnowledgeChunks"("chunkId") ON UPDATE CASCADE ON DELETE CASCADE'));
  if (!primary || !cascade) throw new Error("Incompatible knowledge vector primary key or chunk deletion cascade.");
  return names.has(table) ? "existing" : "created";
}

/** The caller owns a single transaction. Never rewrite active history or repair mismatched tables. */
export async function installChatHistorySchema(query, source, { requireExisting = false } = {}) {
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
  if (requireExisting && missing.length) throw new Error("Chat sessions require the existing archive and memory. Run db:migrate:chat-history first.");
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

/** Only install 0016. Verify the existing chat tables and refuse partial or incompatible upgrades. */
export async function installChatSessionsSchema(query, source, archiveSource) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== sessionsMigrationHash) {
    throw new Error("Chat sessions migration differs from the reviewed additive migration.");
  }
  await installChatHistorySchema(query, archiveSource, { requireExisting: true });
  await query("SELECT pg_advisory_xact_lock(712508016)");
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  const table = "agentChatCheckpoints";
  const existing = await query(`SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name='agentChatCheckpoints'`);
  if (!existing.length) {
    for (const [name, columns] of Object.entries(sessionColumns)) {
      const actual = await query(columnsQuery, [name]);
      if (actual.some(row => columns.some(([field]) => field === row.name))) {
        throw new Error(`Incompatible partial chat session upgrade on public.${name}.`);
      }
    }
    for (const statement of statements) {
      await query(statement.replace(/"(agentChatHistory|agentChatArchive|agentChatCheckpoints)"/, 'public."$1"'));
    }
  }
  for (const [name, columns] of Object.entries(sessionColumns)) {
    verifyColumns(name, await query(columnsQuery, [name]), columns);
  }
  await verifyIndexes(query, "agentChatArchive", statements);
  await verifyTable(query, table, statements);
  return existing.length ? "existing" : "created";
}
