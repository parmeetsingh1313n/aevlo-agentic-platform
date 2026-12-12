import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { fileURLToPath } from "node:url";

test("the fresh-database migration journal includes every checked-in SQL migration in order", async () => {
  const directory = new URL("../drizzle/", import.meta.url);
  const expected = [
    "0000_create_agent_config", "0001_agent_tools_and_routines", "0002_agent_task_continuations",
    "0003_scheduled_routine_runs", "0004_agent_chat_history", "0005_agent_desktops",
    "0006_normal_mercury", "0007_firecrawl_browser_sessions", "0008_steel_browser_sessions",
    "0009_quiet_kabuki", "0010_browser_session_cookies", "0011_browser_closure",
    "0012_routine_browser_checkpoints", "0013_website_monitors",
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
  assert.equal(migrations.length, 14);
  assert.match(migrations[10].sql.join("\n"), /CREATE TABLE "browserSessionCookies"/);
  assert.match(migrations[11].sql.join("\n"), /ADD COLUMN "closedSessionId"/);
  assert.match(migrations[12].sql.join("\n"), /ADD COLUMN "executionId"/);
  assert.match(migrations[13].sql.join("\n"), /CREATE TABLE "websiteMonitors"/);
  assert.match(migrations[13].sql.join("\n"), /\("monitorId","version","scheduledFor"\)/);
});
