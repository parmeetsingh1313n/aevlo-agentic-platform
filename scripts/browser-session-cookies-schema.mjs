import { createHash } from "node:crypto";

const migrationDigest = "12291d58e37557402573c5f4303b0f24dc84edeac99926fbf2249d1b7c00dd07";
const expectedColumns = [
  ["ownerKey", "character varying", "NO", 64], ["profileId", "character varying", "NO", 128],
  ["ciphertext", "text", "NO", null], ["capturedAt", "timestamp with time zone", "NO", null], ["expiresAt", "timestamp with time zone", "NO", null],
];
const normalizeSql = value => value.replaceAll('"', "").replace(/\s+/g, "").toLowerCase();

/** Caller supplies a transaction; the reviewed migration adds only a new table. */
export async function installBrowserSessionCookieSchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== migrationDigest)
    throw new Error("The cookie migration differs from the reviewed additive migration; no storage operation was authorized.");
  await query("SELECT pg_advisory_xact_lock(712510001)");
  const [exists] = await query('SELECT to_regclass(\'public."browserSessionCookies"\') AS name');
  if (!exists.name) {
    const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
    for (const statement of statements) await query(statement);
  }
  const columns = await query("SELECT column_name, is_nullable, data_type, character_maximum_length, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='browserSessionCookies' ORDER BY ordinal_position");
  const shape = columns.map(column => [column.column_name, column.data_type, column.is_nullable, column.character_maximum_length]);
  if (JSON.stringify(shape) !== JSON.stringify(expectedColumns) || columns.some(column => column.column_default != null))
    throw new Error("Encrypted-cookie storage differs from the required columns. No schema changes were committed.");
  const constraints = await query("SELECT conname, contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.\"browserSessionCookies\"'::regclass");
  const required = constraints.filter(constraint => constraint.contype !== "n");
  const notNull = constraints.filter(constraint => constraint.contype === "n");
  if (required.length !== 1 || required[0].conname !== "browser_session_cookies_owner_profile_pk" || required[0].contype !== "p" ||
    normalizeSql(required[0].definition) !== "primarykey(ownerkey,profileid)" ||
    !notNull.every(constraint => expectedColumns.some(([name]) => normalizeSql(constraint.definition) === normalizeSql(`NOT NULL ${name}`))))
    throw new Error("Encrypted-cookie storage has incompatible ownership constraints.");
  const indexes = await query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='browserSessionCookies'");
  const expected = normalizeSql('CREATE INDEX browser_session_cookies_expiry_idx ON public.browserSessionCookies USING btree (expiresAt)');
  if (!indexes.some(index => index.indexname === "browser_session_cookies_expiry_idx" && normalizeSql(index.indexdef) === expected))
    throw new Error("Encrypted-cookie storage is missing its required expiry index.");
  return exists.name ? "existing" : "created";
}
