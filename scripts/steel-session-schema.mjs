import { createHash } from "node:crypto";

// This installer is scoped to the reviewed additive 0008 migration. A changed
// migration must be reviewed before a new digest can authorize database writes.
const migrationDigest = "69271284281f72c88af6b642ee354f8eab15c1cde5ac22a1b9464650d19e3593";
const expectedColumns = [
  ["creationKey", "character varying", "NO", 36], ["userEmail", "text", "NO", null],
  ["agentId", "character varying", "NO", 36], ["ownerKey", "character varying", "NO", 64],
  ["profileId", "character varying", "YES", 128], ["sessionId", "character varying", "YES", 128],
  ["state", "character varying", "NO", 24], ["createdAt", "timestamp with time zone", "NO", null],
  ["expiresAt", "timestamp with time zone", "YES", null], ["lastActivityAt", "timestamp with time zone", "YES", null],
  ["updatedAt", "timestamp with time zone", "NO", null],
];
const normalizeSql = value => value.replaceAll('"', "").replace(/\s+/g, "").toLowerCase();
const expectedIndexes = {
  steel_browser_sessions_cleanup_idx: "state,expiresAt",
  steel_browser_sessions_owner_idx: "userEmail,agentId",
  steel_browser_sessions_profile_idx: "profileId,updatedAt",
};

/** Caller provides a transaction so failed verification rolls back new storage. */
export async function installSteelSessionSchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== migrationDigest)
    throw new Error("The Steel migration differs from the reviewed additive migration; no storage operation was authorized.");
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  await query("SELECT pg_advisory_xact_lock(712508001)");
  const [exists] = await query('SELECT to_regclass(\'public."steelBrowserSessions"\') AS name');
  if (!exists.name) for (const statement of statements) await query(statement);
  const columns = await query("SELECT column_name, is_nullable, data_type, character_maximum_length, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='steelBrowserSessions' ORDER BY ordinal_position");
  const shape = columns.map(column => [column.column_name, column.data_type, column.is_nullable, column.character_maximum_length]);
  const defaultsMatch = columns.every(column => column.column_name === "state" ? /^'pending'(?:::character varying)?$/.test(column.column_default ?? "")
    : ["createdAt", "updatedAt"].includes(column.column_name) ? column.column_default === "now()" : column.column_default == null);
  if (JSON.stringify(shape) !== JSON.stringify(expectedColumns) || !defaultsMatch)
    throw new Error("Existing Steel storage differs from the required session registry. No schema changes were committed.");
  const constraints = await query("SELECT conname, contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.\"steelBrowserSessions\"'::regclass");
  const expectedConstraints = [
    ["steelBrowserSessions_pkey", "p", "primarykey(creationkey)"],
    ["steelBrowserSessions_sessionId_unique", "u", "unique(sessionid)"],
  ];
  // PostgreSQL 18 also reports NOT NULL as contype=n. Column nullability was
  // already verified above; only expected required columns may appear here.
  const notNullMatch = constraints.filter(item => item.contype === "n").every(item => expectedColumns.some(([name, , nullable]) =>
    nullable === "NO" && normalizeSql(item.definition) === normalizeSql(`NOT NULL ${name}`)));
  const relationalConstraints = constraints.filter(item => item.contype !== "n");
  if (!notNullMatch || relationalConstraints.length !== expectedConstraints.length || !expectedConstraints.every(([name, type, definition]) =>
    relationalConstraints.some(item => item.conname === name && item.contype === type && normalizeSql(item.definition) === definition)))
    throw new Error("Steel storage has unexpected ownership or uniqueness constraints.");
  const indexes = await query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='steelBrowserSessions'");
  if (!Object.entries(expectedIndexes).every(([name, names]) => indexes.some(index => index.indexname === name &&
    normalizeSql(index.indexdef) === normalizeSql(`CREATE INDEX ${name} ON public.steelBrowserSessions USING btree (${names})`))))
    throw new Error("Steel storage is missing or has incompatible required indexes.");
  return exists.name ? "existing" : "created";
}
