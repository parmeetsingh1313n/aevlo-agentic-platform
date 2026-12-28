import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import ts from "typescript";
import { installBrowserSummariesSchema, installChatHistorySchema } from "../scripts/chat-history-schema.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const source = await readFile(new URL("../drizzle/0014_agent_chat_archive.sql", import.meta.url), "utf8");
const browserSource = await readFile(new URL("../drizzle/0015_browser_session_summaries.sql", import.meta.url), "utf8");
const schema = loadModule("db/schema.ts");
const tables = ["agentConfig", "agentChatHistory", "agentChatArchive", "agentChatMemory"];
const quoted = columns => columns.map(column => `"${column.name}"`).join(", ");

// Build PostgreSQL catalog rows from the Drizzle schema without opening a database.
function fixture(existing = tables, target = "agentChatArchive") {
  const calls = [];
  const names = new Set(existing);
  const columns = {}, keys = {};
  for (const name of [...tables.slice(1), "browserSessionSummaries"]) {
    const table = schema[name];
    const fields = Object.values(getTableColumns(table));
    columns[name] = fields.map(field => {
      const serial = field.getSQLType() === "serial";
      const sequence = `"${name}_${field.name}_seq"`;
      return {
        name: field.name, required: field.notNull,
        type: serial ? "integer" : field.getSQLType().replace("varchar", "character varying"),
        default_value: serial ? `nextval('${sequence}'::regclass)` : field.default === undefined ? null : String(field.default),
        owned_sequence: serial ? sequence : null,
      };
    });
    keys[name] = [
      { name: name + "_pkey", definition: `PRIMARY KEY (${quoted(fields.filter(column => column.primary))})` },
      ...getTableConfig(table).foreignKeys.map(key => ({ name: key.getName(),
        definition: `FOREIGN KEY (${quoted(key.reference().columns)}) REFERENCES public."agentConfig"(${quoted(key.reference().foreignColumns)})`
          + ` ON UPDATE ${key.onUpdate.toUpperCase()} ON DELETE ${key.onDelete.toUpperCase()}`,
      })),
    ];
  }
  const indexes = getTableConfig(schema[target]).indexes.map(({ config }) => ({
    definition: `CREATE ${config.unique ? "UNIQUE " : ""}INDEX ${config.name} ON public."${target}" USING btree (${quoted(config.columns)})`,
  }));
  const query = async (sql, [name] = []) => {
    calls.push(sql);
    if (sql.startsWith("SELECT pg_advisory_xact_lock")) return [];
    if (sql.includes("information_schema.tables")) return [...names].map(table_name => ({ table_name }));
    if (sql.includes("FROM pg_attribute")) return columns[name];
    if (sql.includes("FROM pg_constraint")) return keys[name];
    if (sql.includes("FROM pg_index")) return indexes;
    assert.match(sql, /^(CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX "[^"]+" ON) public\."(agentChat(Archive|Memory)|browserSessionSummaries)"/);
    if (sql.startsWith("CREATE TABLE")) names.add(sql.match(/public\."([^"]+)"/)[1]);
    return [];
  };
  return { query, columns, keys, indexes, calls, ddl: () => calls.filter(sql => !sql.startsWith("SELECT")) };
}

test("browser summary migration adds one owner-scoped table, verifies it and rejects incompatible upgrades", async () => {
  const table = "browserSessionSummaries", db = fixture([], table);
  assert.equal(await installBrowserSummariesSchema(db.query, browserSource), "created");
  assert.equal(await installBrowserSummariesSchema(db.query, browserSource.replace(/\r?\n/g, "\r\n")), "existing");
  assert.equal(db.ddl().length, 4);
  await assert.rejects(installBrowserSummariesSchema(db.query, browserSource.replace("DEFAULT false", "DEFAULT true")), /reviewed additive migration/);
  for (const mutate of [
    fixture => { fixture.columns[table].pop(); },
    fixture => { fixture.keys[table].pop(); },
    fixture => { fixture.indexes.shift(); },
  ]) {
    const invalid = fixture([table], table);
    mutate(invalid);
    await assert.rejects(installBrowserSummariesSchema(invalid.query, browserSource), /Incompatible/);
    assert.deepEqual(invalid.ddl(), []);
  }
});

test("reviewed chat archive migration adds only missing tables and reruns without writes", async () => {
  for (const [existing, expected] of [[tables.slice(0, 2), 6], [tables.slice(0, 3), 2], [tables, 0]]) {
    const db = fixture(existing);
    assert.equal(await installChatHistorySchema(db.query, source.replace(/\r?\n/g, "\r\n")), expected ? "created" : "existing");
    assert.match(db.calls[0], /pg_advisory_xact_lock/);
    assert.equal(db.ddl().length, expected);
    assert.equal(await installChatHistorySchema(db.query, source), "existing");
    assert.equal(db.ddl().length, expected);
  }
});

test("chat archive migration rejects changed SQL, missing prerequisites and incompatible ownership or indexing", async () => {
  const db = fixture();
  await assert.rejects(installChatHistorySchema(db.query, source.replace("DEFAULT false", "DEFAULT true")), /reviewed additive migration/);
  assert.equal(db.calls.length, 0);
  await assert.rejects(installChatHistorySchema(fixture(["agentConfig"]).query, source), /requires the existing/);
  for (const mutate of [
    db => { db.columns.agentChatArchive[0].owned_sequence = null; },
    db => { db.columns.agentChatArchive.find(row => row.name === "contextEligible").default_value = "true"; },
    db => { db.columns.agentChatMemory[2].type = "text"; },
    db => { db.keys.agentChatHistory.pop(); },
    db => { db.keys.agentChatArchive[1].definition = db.keys.agentChatArchive[1].definition.replace("ON DELETE CASCADE", ""); },
    db => { db.keys.agentChatMemory.shift(); },
    db => { db.indexes[1].definition = db.indexes[1].definition.replace("UNIQUE ", ""); },
    db => { db.indexes.shift(); },
  ]) {
    const invalid = fixture();
    mutate(invalid);
    await assert.rejects(installChatHistorySchema(invalid.query, source), /Incompatible|ownership cascade/);
    assert.deepEqual(invalid.ddl(), []);
  }
});

test("chat archive migration validates newly created objects before the enclosing transaction can commit", async () => {
  const db = fixture(tables.slice(0, 2));
  db.keys.agentChatArchive.pop();
  await assert.rejects(installChatHistorySchema(db.query, source), /ownership cascade/);
  assert.equal(db.ddl().length, 4);
});

test("chat storage installer reports success only after commit and rolls back verification failures on either transport", async () => {
  const script = new URL("../scripts/apply-chat-history-schema.mjs", import.meta.url);
  const compiled = ts.transpileModule(await readFile(script, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText.replaceAll("import.meta.url", "script");
  for (const hostname of ["fixture.neon.tech", "fixture.invalid"]) for (const valid of [true, false]) {
    const db = fixture(tables.slice(0, 2));
    if (!valid) db.keys.agentChatMemory.pop();
    const events = [];
    const postgres = () => ({
      begin: async callback => {
        events.push("BEGIN");
        try { const result = await callback({ unsafe: db.query }); events.push("COMMIT"); return result; }
        catch (error) { events.push("ROLLBACK"); throw error; }
      },
      end: () => events.push("END"),
    });
    class Pool {
      async connect() {
        return {
          query: async (sql, params) => {
            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) { events.push(sql); return { rows: [] }; }
            return { rows: await db.query(sql, params) };
          },
          release: () => events.push("RELEASE"),
        };
      }
      end() { events.push("END"); }
    }
    const modules = {
      "node:fs/promises": { readFile }, "@next/env": { loadEnvConfig() {} }, postgres,
      "@neondatabase/serverless": { Pool, neonConfig: {} }, ws: class {},
      "./chat-history-schema.mjs": { installChatHistorySchema },
    };
    const run = () => runInNewContext(`(async () => { ${compiled}\n })()`, {
      exports: {}, require: name => modules[name], URL, script,
      process: { env: { DATABASE_URL: `postgres://fixture@${hostname}/fixture` }, cwd: () => "fixture" },
      console: { log: () => events.push("LOG") },
    });
    if (valid) await run();
    else await assert.rejects(run, /ownership cascade/);
    assert.deepEqual(events, ["BEGIN", valid ? "COMMIT" : "ROLLBACK",
      ...(hostname.endsWith(".neon.tech") ? ["RELEASE"] : []), "END", ...(valid ? ["LOG"] : [])]);
  }
});
