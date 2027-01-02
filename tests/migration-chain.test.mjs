import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { fileURLToPath } from "node:url";
import { loadModule } from "./helpers/load-ts-module.mjs";

function assertPostgresIdentifier(name, source) {
  assert.equal(typeof name, "string", `${source} requires a named constraint or index.`);
  assert.ok(Buffer.byteLength(name, "utf8") <= 63, `${source}: ${name} exceeds PostgreSQL's 63-byte identifier limit and would be truncated.`);
}

test("migrated composite primary keys match Drizzle names and column order", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const migrationsFolder = fileURLToPath(new URL("../drizzle/", import.meta.url));
  for (const migration of readMigrationFiles({ migrationsFolder })) {
    for (const sql of migration.sql) if (sql.trim()) await pg.exec(sql);
  }
  const { rows } = await pg.query(`
    SELECT rel.relname AS "table", pk.conname AS name,
           array_agg(att.attname::text ORDER BY col.pos) AS columns
    FROM pg_constraint pk JOIN pg_class rel ON rel.oid = pk.conrelid
    CROSS JOIN LATERAL unnest(pk.conkey) WITH ORDINALITY AS col(num, pos)
    JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = col.num
    WHERE pk.contype = 'p' AND pk.connamespace = 'public'::regnamespace AND cardinality(pk.conkey) > 1
    GROUP BY rel.relname, pk.conname ORDER BY rel.relname`);
  const expected = Object.values(loadModule("db/schema.ts")).flatMap(table =>
    getTableConfig(table).primaryKeys.filter(key => key.columns.length > 1).map(key => ({
      table: getTableName(table), name: key.getName(), columns: Array.from(key.columns, column => column.name),
    })));
  assert.deepEqual(rows, expected.sort((a, b) => a.table.localeCompare(b.table)));
});

test("every checked-in migration constraint and index name fits PostgreSQL's identifier byte limit", async () => {
  const directory = new URL("../drizzle/", import.meta.url);
  const files = (await readdir(directory)).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
  for (const file of files) {
    const source = await readFile(new URL(file, directory), "utf8");
    for (const [, name] of source.matchAll(/\b(?:CONSTRAINT|INDEX)\s+"((?:[^"]|"")+)"/g)) assertPostgresIdentifier(name.replaceAll('""', '"'), file);
  }
});

test("the complete Drizzle constraint and index manifest fits PostgreSQL's identifier byte limit", () => {
  const schema = loadModule("db/schema.ts");
  for (const table of Object.values(schema)) {
    const tableName = getTableName(table), config = getTableConfig(table);
    const names = [...config.indexes.map(index => index.config.name), ...config.foreignKeys.map(key => key.getName()),
      ...config.primaryKeys.map(key => key.getName()), ...config.uniqueConstraints.map(key => key.getName()), ...config.checks.map(check => check.name)];
    for (const column of Object.values(getTableColumns(table))) {
      if (column.primary) names.push(`${tableName}_pkey`);
      if (column.isUnique) names.push(column.uniqueName);
    }
    for (const name of names) assertPostgresIdentifier(name, tableName);
  }
});

test("the fresh-database migration journal includes every checked-in SQL migration in order", async () => {
  const directory = new URL("../drizzle/", import.meta.url);
  const expected = [
    "0000_create_agent_config", "0001_agent_tools_and_routines", "0002_agent_task_continuations",
    "0003_scheduled_routine_runs", "0004_agent_chat_history", "0005_agent_desktops",
    "0006_normal_mercury", "0007_firecrawl_browser_sessions", "0008_steel_browser_sessions",
    "0009_quiet_kabuki", "0010_browser_session_cookies", "0011_browser_closure",
    "0012_routine_browser_checkpoints", "0013_website_monitors", "0014_agent_chat_archive",
    "0015_browser_session_summaries", "0016_chat_sessions", "0017_agent_memory_profiles", "0018_agent_knowledge",
    "0019_knowledge_workflows", "0020_private_logins",
  ];
  const journal = JSON.parse(await readFile(new URL("meta/_journal.json", directory), "utf8"));
  assert.equal(journal.dialect, "postgresql");
  assert.deepEqual(journal.entries.map(entry => entry.tag), expected);
  const files = (await readdir(directory)).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
  assert.deepEqual(files, expected.map(tag => `${tag}.sql`));
  journal.entries.forEach((entry, index) => {
    assert.equal(entry.idx, index);
    assert.ok(Number.isSafeInteger(entry.when));
    if (index) assert.ok(entry.when > journal.entries[index - 1].when);
  });
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(directory) });
  assert.equal(migrations.length, expected.length);
  assert.match(migrations[10].sql.join("\n"), /CREATE TABLE "browserSessionCookies"/);
  assert.match(migrations[11].sql.join("\n"), /ADD COLUMN "closedSessionId"/);
  assert.match(migrations[12].sql.join("\n"), /ADD COLUMN "executionId"/);
  assert.match(migrations[13].sql.join("\n"), /CREATE TABLE "websiteMonitors"/);
  assert.match(migrations[13].sql.join("\n"), /\("monitorId","version","scheduledFor"\)/);
  assert.match(migrations[14].sql.join("\n"), /CREATE TABLE "agentChatArchive"/);
  assert.match(migrations[14].sql.join("\n"), /CREATE TABLE "agentChatMemory"/);
  assert.match(migrations[15].sql.join("\n"), /CREATE TABLE "browserSessionSummaries"/);
  assert.match(migrations[16].sql.join("\n"), /CREATE TABLE "agentChatCheckpoints"/);
  assert.match(migrations[17].sql.join("\n"), /CREATE TABLE "agentMemoryProfiles"/);
  assert.match(migrations[18].sql.join("\n"), /CREATE TABLE "agentKnowledgeDocuments"/);
  assert.match(migrations[18].sql.join("\n"), /CREATE TABLE "agentKnowledgeChunks"/);
  assert.match(migrations[20].sql.join("\n"), /ADD COLUMN IF NOT EXISTS "loginCiphertext"/);
  assert.match(migrations[20].sql.join("\n"), /CREATE TABLE IF NOT EXISTS "steelLogins"/);
  assert.match(migrations[16].sql.join("\n"), /ALTER TABLE "agentChatHistory" ADD COLUMN "sessionId"/);
  assert.match(migrations[16].sql.join("\n"), /ALTER TABLE "agentChatArchive" ADD COLUMN "sessionId"/);
});
