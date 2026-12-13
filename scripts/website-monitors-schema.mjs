import { createHash } from "node:crypto";

const migrationHash = "dc15fbe196ea5d1da9c506de5cb9d6bf873fa3738e817f2d11aaa31f4cdd384d";
const tableNames = ["websiteMonitors", "websiteMonitorChecks", "websiteMonitorEvents", "websiteMonitorDeliveries"];
const normalizeDefault = value => value?.replace(/::(?:character varying|text|boolean)/g, "").replace(/\s/g, "") ?? null;
const compact = text => text.replace(/"/g, "").replace(/\bpublic\.|\s|;/g, "").toLowerCase();
function expectedColumns(statement) {
  return [...statement.matchAll(/^\s*"([^"]+)"\s+(varchar\(\d+\)|timestamp with time zone|text|jsonb|boolean)([^\n]*)/gm)].map(([, name, type, tail]) => ({
    name, type: type.replace("varchar", "character varying"), required: /NOT NULL|PRIMARY KEY/.test(tail),
    default: normalizeDefault(tail.match(/DEFAULT\s+('.*?'|false|true|now\(\))/)?.[1]),
  }));
}
function verifyColumns(actual, expected, table) {
  if (actual.length !== expected.length) throw new Error(`Website monitoring storage has incompatible public.${table} columns.`);
  for (const column of expected) {
    const matches = actual.filter(value => value.name === column.name), row = matches[0];
    if (matches.length !== 1 || row.type !== column.type || row.required !== column.required || normalizeDefault(row.default_value) !== column.default) {
      throw new Error(`Website monitoring storage has incompatible public.${table}.${column.name} storage.`);
    }
  }
}
const columnsQuery = `SELECT attribute.attname AS name, format_type(attribute.atttypid,attribute.atttypmod) AS type,
  attribute.attnotnull AS required, pg_get_expr(definition.adbin,definition.adrelid) AS default_value
  FROM pg_attribute attribute JOIN pg_class relation ON relation.oid=attribute.attrelid JOIN pg_namespace space ON space.oid=relation.relnamespace
  LEFT JOIN pg_attrdef definition ON definition.adrelid=relation.oid AND definition.adnum=attribute.attnum
  WHERE space.nspname='public' AND relation.relname=$1 AND attribute.attnum>0 AND NOT attribute.attisdropped`;
/** Caller owns one transaction: verification failure rolls back every addition. */
export async function installWebsiteMonitorsSchema(query, source) {
  if (typeof source !== "string" || createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex") !== migrationHash) {
    throw new Error("Website monitor migration differs from the reviewed additive migration; no storage operation was authorized.");
  }
  const statements = source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean);
  await query("SELECT pg_advisory_xact_lock(712508013)");
  const prerequisites = await query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name IN ('routines','routineRuns','agentConfig')");
  if (prerequisites.length !== 3) throw new Error("Website monitor storage requires existing owned routine and execution storage.");
  const existing = await query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name=ANY($1::text[])", [tableNames]);
  let added = false;
  const mode = (await query(columnsQuery, ["routines"])).filter(column => column.name === "mode");
  if (mode.length) verifyColumns(mode, [{ name: "mode", type: "character varying(16)", required: true, default: "'routine'" }], "routines");
  else { await query(statements[0].replace('ALTER TABLE "routines"', 'ALTER TABLE public."routines"')); added = true; }
  for (const name of tableNames) {
    const statement = statements.find(value => value.startsWith(`CREATE TABLE "${name}"`));
    if (existing.some(row => row.table_name === name)) verifyColumns(await query(columnsQuery, [name]), expectedColumns(statement), name);
    else { await query(statement.replace("CREATE TABLE ", "CREATE TABLE public.")); added = true; }
  }
  const constraints = await query(`SELECT relation.relname AS table_name, constraint_row.conname AS name, pg_get_constraintdef(constraint_row.oid) AS definition
    FROM pg_constraint constraint_row JOIN pg_class relation ON relation.oid=constraint_row.conrelid JOIN pg_namespace space ON space.oid=relation.relnamespace
    WHERE space.nspname='public' AND relation.relname=ANY($1::text[])`, [tableNames]);
  for (const table of tableNames) {
    const statement = statements.find(value => value.startsWith(`CREATE TABLE "${table}"`));
    for (const [, field, tail] of statement.matchAll(/^\s*"([^"]+)"[^\n]*?(PRIMARY KEY[^\n]*|UNIQUE[^\n]*)/gm)) {
      const definition = `${tail.startsWith("PRIMARY KEY") ? "PRIMARY KEY" : "UNIQUE"} ("${field}")`;
      if (!constraints.some(row => row.table_name === table && compact(row.definition) === compact(definition))) {
        throw new Error(`Website monitoring storage has incompatible ${table}.${field} identity indexing.`);
      }
    }
  }
  for (const statement of statements.filter(value => value.startsWith("ALTER TABLE") && value.includes("ADD CONSTRAINT"))) {
    const [, table, name, definition] = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT "([^"]+)" (.*);$/s);
    const current = constraints.find(row => row.table_name === table && row.name === name);
    // PostgreSQL omits NO ACTION and prints ON UPDATE before ON DELETE.
    const normalize = value => compact(value.replace(/ON (?:DELETE|UPDATE) no action/gi, "")).replace(/ondeletecascadeonupdatecascade/, "onupdatecascadeondeletecascade");
    if (current && normalize(current.definition) !== normalize(definition)) throw new Error(`Website monitoring storage has incompatible ${name} ownership.`);
    if (!current) { await query(statement.replace("ALTER TABLE ", "ALTER TABLE public.")); added = true; }
  }
  const indexes = await query("SELECT tablename AS table_name,indexname AS name,indexdef AS definition FROM pg_indexes WHERE schemaname='public' AND tablename=ANY($1::text[])", [tableNames]);
  for (const statement of statements.filter(value => /^CREATE (?:UNIQUE )?INDEX/.test(value))) {
    const [, name, table] = statement.match(/^CREATE (?:UNIQUE )?INDEX "([^"]+)" ON "([^"]+)"/);
    const current = indexes.find(row => row.table_name === table && row.name === name);
    if (current && compact(current.definition) !== compact(statement)) throw new Error(`Website monitoring storage has incompatible ${name} indexing.`);
    if (!current) { await query(statement.replace(`ON "${table}"`, `ON public."${table}"`)); added = true; }
  }
  verifyColumns((await query(columnsQuery, ["routines"])).filter(column => column.name === "mode"), [{ name: "mode", type: "character varying(16)", required: true, default: "'routine'" }], "routines");
  for (const name of tableNames) verifyColumns(await query(columnsQuery, [name]), expectedColumns(statements.find(value => value.startsWith(`CREATE TABLE "${name}"`))), name);
  return added ? "created" : "existing";
}
