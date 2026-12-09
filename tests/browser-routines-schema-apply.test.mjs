import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { installBrowserRoutinesSchema } from "../scripts/browser-routines-schema.mjs";

const browserNames = ["agentId", "provider", "userEmail", "profileId", "sessionId", "status", "creationKey", "startedAt", "lastActivityAt", "leaseId", "leaseExpiresAt", "updatedAt"];
const columns = [
  { table_name: "agentBrowsers", column_name: "taskLeaseId", data_type: "character varying", character_maximum_length: 36 },
  { table_name: "agentBrowsers", column_name: "taskLeaseExpiresAt", data_type: "timestamp with time zone", character_maximum_length: null },
  { table_name: "routines", column_name: "browser", data_type: "jsonb", character_maximum_length: null },
].map(column => ({ ...column, is_nullable: "YES", column_default: null, domain_name: null, is_identity: "NO", is_generated: "NEVER" }));

// Execute the real launcher with its filesystem/environment/SQL transports
// replaced. No test loads project secrets or opens a database connection.
async function launcher(script, options = {}) {
  const scriptUrl = new URL(`../scripts/${script}`, import.meta.url);
  const source = await readFile(scriptUrl, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: script.replace(/\.mjs$/, ".ts"),
  }).outputText.replaceAll("import.meta.url", "scriptUrl");
  const events = [], logs = [], queries = [];
  const hostname = options.hostname ?? "database-fixture.invalid";
  const url = `${"postgresql:"}//fixture@${hostname}/fixture`;
  const query = async text => {
    text = text.trim();
    queries.push(text);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) { events.push(text); return []; }
    if (text.startsWith("SELECT pg_advisory_xact_lock")) return [];
    if (text.startsWith("SELECT to_regclass")) return [{ name: 'public."agentBrowsers"' }];
    if (text.includes("FROM information_schema.tables")) return [{ table_name: "agentBrowsers" }, { table_name: "routines" }];
    if (text.includes("FROM information_schema.columns")) return script === "apply-browser-schema.mjs"
      ? (options.names ?? browserNames).map(column_name => ({ column_name })) : structuredClone(options.columns ?? columns);
    if (text.includes("FROM pg_constraint")) return options.constraints ?? [{ conname: "agent_browsers_agent_owner_fk" }];
    if (text.includes("FROM pg_indexes")) return options.indexes ?? [{ indexname: "agent_browsers_agent_provider_unique" }, { indexname: "agent_browsers_owner_idx" }];
    throw new Error(`Unexpected SQL boundary operation: ${text}`);
  };
  const postgres = (_url, config) => {
    assert.equal(config.max, 1);
    events.push("POSTGRES");
    const tx = strings => query(strings.join(""));
    tx.unsafe = query;
    return {
      begin: async callback => {
        events.push("BEGIN");
        try { const result = await callback(tx); events.push("COMMIT"); return result; }
        catch (error) { events.push("ROLLBACK"); throw error; }
      },
      end: async () => { events.push("END"); },
    };
  };
  const neonConfig = {};
  class Pool {
    constructor(config) { assert.equal(config.max, 1); assert.equal(config.connectionTimeoutMillis, 15_000); events.push("NEON"); }
    async connect() {
      events.push("CONNECT");
      return { query: async text => ({ rows: await query(text) }), release: () => { events.push("RELEASE"); } };
    }
    async end() { events.push("END"); }
  }
  function WebSocket() {}
  const dependencies = {
    "node:fs/promises": { readFile: async value => readFile(value, "utf8") },
    postgres: { __esModule: true, default: postgres },
    "@neondatabase/serverless": { Pool, neonConfig },
    ws: { __esModule: true, default: WebSocket },
    "@next/env": { __esModule: true, default: { loadEnvConfig() {} } },
    "./browser-routines-schema.mjs": { installBrowserRoutinesSchema },
  };
  const run = () => runInNewContext(`(async () => { ${compiled}\n })()`, {
    exports: {}, require: name => {
      assert.ok(name in dependencies, `Unexpected launcher dependency: ${name}`);
      return dependencies[name];
    },
    process: { cwd: () => "fixture-workspace", env: { DATABASE_URL: url } }, URL, scriptUrl,
    console: { log: message => { logs.push(message); events.push("LOG"); } },
  }, { filename: script });
  return { run, events, logs, queries, neonConfig, WebSocket };
}

test("browser-routine launcher uses Neon WebSocket transactions and reports success after commit", async () => {
  const fixture = await launcher("apply-browser-routines-schema.mjs", { hostname: "database-fixture.neon.tech" });
  await fixture.run();
  assert.deepEqual(fixture.events, ["NEON", "CONNECT", "BEGIN", "COMMIT", "RELEASE", "LOG", "END"]);
  assert.equal(fixture.neonConfig.webSocketConstructor, fixture.WebSocket);
  assert.equal(fixture.logs.length, 1);
  assert.match(fixture.logs[0], /already exists/);
});

test("browser-routine launcher uses a postgres transaction for other database hosts", async () => {
  const fixture = await launcher("apply-browser-routines-schema.mjs");
  await fixture.run();
  assert.deepEqual(fixture.events, ["POSTGRES", "BEGIN", "COMMIT", "LOG", "END"]);
  assert.ok(fixture.queries.some(text => text.startsWith("SELECT pg_advisory_xact_lock")));
});

test("browser-routine launcher rolls back incompatible columns and closes either SQL transport", async () => {
  for (const hostname of ["database-fixture.neon.tech", "database-fixture.invalid"]) {
    const fixture = await launcher("apply-browser-routines-schema.mjs", { hostname, columns: [{ ...columns[0], is_nullable: "NO" }] });
    await assert.rejects(fixture.run, /incompatible/);
    assert.ok(fixture.events.includes("ROLLBACK"));
    assert.equal(fixture.events.includes("COMMIT"), false);
    assert.equal(fixture.events.at(-1), "END");
    assert.equal(fixture.logs.length, 0);
    if (hostname.endsWith(".neon.tech")) assert.ok(fixture.events.includes("RELEASE"));
  }
});

test("base browser installer accepts only the two known appended task-lease columns", async () => {
  for (const appended of [[], ["taskLeaseId"], ["taskLeaseExpiresAt"], ["taskLeaseId", "taskLeaseExpiresAt"], ["taskLeaseExpiresAt", "taskLeaseId"]]) {
    const fixture = await launcher("apply-browser-schema.mjs", { names: [...browserNames, ...appended] });
    await fixture.run();
    assert.ok(fixture.events.includes("COMMIT"));
  }
});

test("base browser installer still refuses missing/reordered base columns and unknown additions", async () => {
  for (const names of [browserNames.slice(1), [browserNames[1], browserNames[0], ...browserNames.slice(2)], [...browserNames, "unreviewedColumn"]]) {
    const fixture = await launcher("apply-browser-schema.mjs", { names });
    await assert.rejects(fixture.run, /differs from the migration/);
    assert.ok(fixture.events.includes("ROLLBACK"));
  }
});

test("base browser installer retains its ownership foreign-key and required-index checks", async () => {
  for (const options of [{ constraints: [] }, { indexes: [{ indexname: "agent_browsers_agent_provider_unique" }] }]) {
    const fixture = await launcher("apply-browser-schema.mjs", { names: [...browserNames, "taskLeaseId", "taskLeaseExpiresAt"], ...options });
    await assert.rejects(fixture.run, /foreign key|required indexes/);
    assert.ok(fixture.events.includes("ROLLBACK"));
  }
});
