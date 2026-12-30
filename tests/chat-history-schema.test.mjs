import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import ts from "typescript";
import { installAgentMemorySchema, installBrowserSummariesSchema, installChatHistorySchema, installChatSessionsSchema, installKnowledgeSchema } from "../scripts/chat-history-schema.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

const source = await readFile(new URL("../drizzle/0014_agent_chat_archive.sql", import.meta.url), "utf8");
const browserSource = await readFile(new URL("../drizzle/0015_browser_session_summaries.sql", import.meta.url), "utf8");
const sessionsSource = await readFile(new URL("../drizzle/0016_chat_sessions.sql", import.meta.url), "utf8");
const schema = loadModule("db/schema.ts");
const tables = ["agentConfig", "agentChatHistory", "agentChatArchive", "agentChatMemory"];
const quoted = columns => columns.map(column => `"${column.name}"`).join(", ");

// Build PostgreSQL catalog rows from the Drizzle schema without opening a database.
function fixture(existing = tables, target = "agentChatArchive") {
  const calls = [];
  const names = new Set(existing);
  const columns = {}, keys = {}, tableIndexes = {};
  for (const name of [...tables.slice(1), "browserSessionSummaries", "agentChatCheckpoints", "agentMemoryProfiles", "agentKnowledgeDocuments", "agentKnowledgeChunks"]) {
    const table = schema[name];
    const fields = Object.values(getTableColumns(table));
    columns[name] = fields.map(field => {
      const serial = field.getSQLType() === "serial";
      const sequence = `"${name}_${field.name}_seq"`;
      const computed = name === "agentChatHistory" && field.name === "sessionId" ? "(gen_random_uuid())::text" : "now()";
      return {
        name: field.name, required: field.notNull,
        type: serial ? "integer" : field.getSQLType().replace("varchar", "character varying"),
        default_value: field.name === "metadata" ? "'{}'::jsonb" : field.name === "status" ? "'ready'::character varying"
          : serial ? `nextval('${sequence}'::regclass)` : !field.hasDefault ? null
          : typeof field.default?.getSQL === "function" ? computed : String(field.default),
        owned_sequence: serial ? sequence : null,
      };
    });
    keys[name] = [
      { name: name + "_pkey", definition: `PRIMARY KEY (${quoted(fields.filter(column => column.primary))})` },
      ...getTableConfig(table).foreignKeys.filter(key => key.reference().foreignTable === schema.agentConfig).map(key => ({ name: key.getName(),
        definition: `FOREIGN KEY (${quoted(key.reference().columns)}) REFERENCES public."agentConfig"(${quoted(key.reference().foreignColumns)})`
          + ` ON UPDATE ${key.onUpdate.toUpperCase()} ON DELETE ${key.onDelete.toUpperCase()}`,
      })),
    ];
    tableIndexes[name] = getTableConfig(table).indexes.map(({ config }) => ({
      definition: `CREATE ${config.unique ? "UNIQUE " : ""}INDEX ${config.name} ON public."${name}" USING btree (${quoted(config.columns)})`,
    }));
  }
  const query = async (sql, [name] = []) => {
    if (sql === "SET LOCAL lock_timeout TO '3s'") { calls.push(sql); return []; }
    calls.push(sql);
    if (sql.startsWith("SELECT pg_advisory_xact_lock")) return [];
    if (sql.includes("c.conname='agent_knowledge_chunks_document_fk'")) return getTableConfig(schema.agentKnowledgeChunks).foreignKeys.filter(key => key.getName() === "agent_knowledge_chunks_document_fk").map(key => ({ name: key.getName(), definition: `FOREIGN KEY (${quoted(key.reference().columns)}) REFERENCES "agentKnowledgeDocuments"(${quoted(key.reference().foreignColumns)}) ON UPDATE CASCADE ON DELETE CASCADE` }));
    if (sql.includes("information_schema.tables")) return [...names].filter(table => sql.includes(`'${table}'`)).map(table_name => ({ table_name }));
    if (sql.includes("FROM pg_attribute")) {
      if (!names.has("agentChatCheckpoints") && ["agentChatHistory", "agentChatArchive"].includes(name)) {
        return columns[name].filter(row => !["sessionId", "memoryHead"].includes(row.name));
      }
      return columns[name];
    }
    if (sql.includes("FROM pg_constraint")) return keys[name];
    if (sql.includes("FROM pg_index")) return tableIndexes[name];
    assert.match(sql, /^(CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX "[^"]+" ON) public\."(agentChat(History|Archive|Memory|Checkpoints)|browserSessionSummaries|agentMemoryProfiles|agentKnowledge(Documents|Chunks))"/);
    if (sql.startsWith("CREATE TABLE")) names.add(sql.match(/public\."([^"]+)"/)[1]);
    return [];
  };
  return { query, columns, keys, indexes: tableIndexes[target], tableIndexes, calls, ddl: () => calls.filter(sql => /^(CREATE|ALTER) /.test(sql)) };
}

test("memory profiles install once, verify ownership, and refuse altered SQL or missing sessions", async () => {
  const migration = await readFile(new URL("../drizzle/0017_agent_memory_profiles.sql", import.meta.url), "utf8");
  const db = fixture([...tables, "agentChatCheckpoints"]);
  await assert.rejects(installAgentMemorySchema(db.query, migration + " "), /reviewed/);
  await assert.rejects(installAgentMemorySchema(fixture().query, migration), /chat-sessions/);
  assert.equal(await installAgentMemorySchema(db.query, migration), "created");
  assert.equal(await installAgentMemorySchema(db.query, migration), "existing");
  db.keys.agentMemoryProfiles.pop();
  await assert.rejects(installAgentMemorySchema(db.query, migration), /ownership/);
  assert.equal(db.ddl().length, 1);
});

test("knowledge tables install idempotently and verify owner and document-to-chunk constraints", async () => {
  const migration = await readFile(new URL("../drizzle/0018_agent_knowledge.sql", import.meta.url), "utf8");
  const db = fixture(["agentConfig"], "agentKnowledgeDocuments");
  await assert.rejects(installKnowledgeSchema(db.query, migration + " "), /reviewed/);
  await assert.rejects(installKnowledgeSchema(fixture([], "agentKnowledgeDocuments").query, migration), /existing agent/);
  assert.equal(await installKnowledgeSchema(db.query, migration), "created");
  assert.equal(db.ddl().length, 7);
  assert.match(db.ddl().join(" "), /REFERENCES "public"\."agentKnowledgeDocuments"/);
  assert.equal(await installKnowledgeSchema(db.query, migration), "existing");
  assert.equal(db.ddl().length, 7);
  const missingRelation = (sql, args) => sql.includes("c.conname='agent_knowledge_chunks_document_fk'") ? [] : db.query(sql, args);
  await assert.rejects(installKnowledgeSchema(missingRelation, migration), /document ownership/);
  for (const mutate of [
    f => f.columns.agentKnowledgeDocuments.pop(),
    f => { f.columns.agentKnowledgeChunks.find(c => c.name === "metadata").type = "text"; },
    f => f.tableIndexes.agentKnowledgeDocuments.shift(),
  ]) {
    const invalid = fixture(["agentConfig", "agentKnowledgeDocuments", "agentKnowledgeChunks"]);
    mutate(invalid);
    await assert.rejects(installKnowledgeSchema(invalid.query, migration), /Incompatible/);
    assert.deepEqual(invalid.ddl(), []);
  }
  db.keys.agentKnowledgeChunks.pop();
  await assert.rejects(installKnowledgeSchema(db.query, migration), /ownership/);
  const partial = fixture(["agentConfig", "agentKnowledgeDocuments"], "agentKnowledgeDocuments");
  await assert.rejects(installKnowledgeSchema(partial.query, migration), /Partial knowledge/);
});

test("chat sessions upgrade only existing chat storage and rerun without changing messages or IDs", async () => {
  const db = fixture();
  assert.equal(await installChatSessionsSchema(db.query, sessionsSource.replace(/\r?\n/g, "\r\n"), source), "created");
  assert.equal(db.ddl().length, 8);
  assert.match(db.ddl()[0], /ADD COLUMN "sessionId" varchar\(36\) DEFAULT gen_random_uuid\(\)::text NOT NULL/);
  assert.deepEqual(db.ddl().slice(1, 3), [
    'ALTER TABLE public."agentChatHistory" ADD COLUMN "memoryHead" integer;',
    'ALTER TABLE public."agentChatArchive" ADD COLUMN "sessionId" varchar(36);',
  ]);
  assert.equal(await installChatSessionsSchema(db.query, sessionsSource, source), "existing");
  assert.equal(await installChatHistorySchema(db.query, source), "existing");
  assert.equal(db.ddl().length, 8);
});

test("chat sessions reject altered SQL, missing prerequisites, partial installs and schema drift", async () => {
  const db = fixture();
  await assert.rejects(installChatSessionsSchema(db.query, sessionsSource.replace("gen_random_uuid()", "'fixed'"), source), /reviewed additive migration/);
  assert.equal(db.calls.length, 0);
  const missing = fixture(tables.slice(0, 2));
  await assert.rejects(installChatSessionsSchema(missing.query, sessionsSource, source), /db:migrate:chat-history/);
  assert.deepEqual(missing.ddl(), []);
  const partial = async (sql, params) => {
    if (sql.includes("FROM pg_attribute") && params[0] === "agentChatHistory") return db.columns.agentChatHistory;
    return db.query(sql, params);
  };
  await assert.rejects(installChatSessionsSchema(partial, sessionsSource, source), /partial/);
  assert.deepEqual(db.ddl(), []);
  for (const mutate of [
    db => { db.columns.agentChatHistory.find(c => c.name === "sessionId").default_value = null; },
    db => { db.columns.agentChatHistory.find(c => c.name === "memoryHead").required = true; },
    db => { db.columns.agentChatArchive.find(c => c.name === "sessionId").required = true; },
    db => { db.columns.agentChatCheckpoints.find(c => c.name === "delta").type = "text"; },
    db => { db.columns.agentChatCheckpoints.find(c => c.name === "createdAt").default_value = null; },
    db => { db.keys.agentChatCheckpoints.pop(); },
    db => { db.tableIndexes.agentChatArchive.pop(); },
    db => { db.tableIndexes.agentChatCheckpoints[1].definition = db.tableIndexes.agentChatCheckpoints[1].definition.replace("UNIQUE ", ""); },
  ]) {
    const invalid = fixture([...tables, "agentChatCheckpoints"]);
    mutate(invalid);
    await assert.rejects(installChatSessionsSchema(invalid.query, sessionsSource, source), /Incompatible/);
    assert.deepEqual(invalid.ddl(), []);
  }
});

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
  const cases = [true, false].flatMap(sessions => [true, false].map(valid => ({ sessions, valid })));
  for (const hostname of ["fixture.neon.tech", "fixture.invalid"]) for (const { sessions, valid } of cases) {
    const db = fixture(sessions ? tables : tables.slice(0, 2));
    if (!valid) db.keys[sessions ? "agentChatCheckpoints" : "agentChatMemory"].pop();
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
      "./chat-history-schema.mjs": { installChatHistorySchema, installChatSessionsSchema },
    };
    const run = () => runInNewContext(`(async () => { ${compiled}\n })()`, {
      exports: {}, require: name => modules[name], URL, script,
      process: { env: { DATABASE_URL: `postgres://fixture@${hostname}/fixture` }, cwd: () => "fixture", argv: sessions ? ["--chat-sessions"] : [] },
      console: { log: () => events.push("LOG") },
    });
    if (valid) await run();
    else await assert.rejects(run, /ownership cascade/);
    if (sessions) assert.equal(db.calls[0], "SET LOCAL lock_timeout TO '3s'");
    assert.equal(db.ddl().length, sessions ? 8 : 6);
    assert.deepEqual(events, ["BEGIN", valid ? "COMMIT" : "ROLLBACK",
      ...(hostname.endsWith(".neon.tech") ? ["RELEASE"] : []), "END", ...(valid ? ["LOG"] : [])]);
  }
});
