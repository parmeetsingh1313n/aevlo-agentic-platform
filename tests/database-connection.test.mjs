import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";

const require = createRequire(import.meta.url);
const { Pool } = require("@neondatabase/serverless");
const { createDatabase } = loadModule("db/connection.ts");

test("database routing keeps non-Neon hosts on PostgreSQL and configures the Neon session pool", async (t) => {
  for (const hostname of ["localhost", "neon.tech", "ep-fixture.neon.tech.example.invalid", "ep-fixture-neon.tech"]) {
    const database = createDatabase(`postgresql://fixture:fixture@${hostname}/fixture`, { max: 3 });
    t.after(() => database.$client.end());
    assert.equal(database.$client instanceof Pool, false, hostname);
    assert.equal(typeof database.$client, "function");
    assert.equal(database.$client.options.max, 3);
    assert.equal(database.$client.options.prepare, false);
  }
  const database = createDatabase("postgresql://fixture:fixture@ep-fixture-pooler.neon.tech/fixture?sslmode=require", { max: 3 });
  t.after(() => database.$client.end());
  assert.equal(database.$client instanceof Pool, true);
  assert.equal(database.$client.options.max, 3);
  assert.equal(typeof database.transaction, "function");
});

test("the saved-agent query preserves ownership, version, dates and JSON across both transports without opening sockets", async (t) => {
  const { listAgentsForUser } = loadModule("db/agents.ts");
  const captured = [];
  const rawRow = [7, "a9513773-9a51-4fb8-859a-c6574f611bdd", "Saved Agent", null, "fixture-avatar", "2026-11-30 12:00:00", "owner@example.invalid", '["slack"]', "12345"];
  for (const hostname of ["localhost", "ep-fixture-pooler.neon.tech"]) {
    const database = createDatabase(`postgresql://fixture:fixture@${hostname}/fixture`);
    const client = database.$client;
    if (client instanceof Pool) {
      client.query = async (query, parameters) => {
        assert.equal(query.rowMode, "array");
        captured.push({ text: query.text, parameters: [...parameters] });
        return { rows: [rawRow] };
      };
    } else {
      client.unsafe = (text, parameters) => {
        captured.push({ text, parameters: [...parameters] });
        return { values: async () => [rawRow] };
      };
    }
    t.after(() => client.end());
    const [agent] = await listAgentsForUser(" OWNER@example.invalid ", database);
    assert.equal(agent.id, 7);
    assert.equal(agent.name, "Saved Agent");
    assert.equal(agent.description, null);
    assert.equal(agent.userEmail, "owner@example.invalid");
    assert.equal(agent.version, "12345");
    assert.equal(agent.createdAt.toISOString(), "2026-11-30T12:00:00.000Z");
    assert.deepEqual([...agent.tools], ["slack"]);
  }
  assert.deepEqual(captured[0], captured[1]);
  assert.deepEqual(captured[0].parameters, ["owner@example.invalid"]);
  assert.match(captured[0].text, /"agentConfig"\."xmin"::text as "version"/);
  assert.match(captured[0].text, /where "agentConfig"\."userEmail" = \$1/);
  assert.match(captured[0].text, /order by "agentConfig"\."createdAt" desc, "agentConfig"\."id" desc$/);
});

test("Neon keeps one client through interactive and nested transactions and releases it after commit or rollback", async (t) => {
  const database = createDatabase("postgresql://fixture:fixture@ep-fixture-pooler.neon.tech/fixture");
  t.after(() => database.$client.end());
  const statements = [];
  let acquired = 0;
  let released = 0;
  database.$client.connect = async () => {
    acquired++;
    return {
      query: async (query) => {
        statements.push(query.text);
        return { rows: [{ ok: 1 }] };
      },
      release: () => { released++; },
    };
  };
  const result = await database.transaction(async (transaction) => {
    await transaction.transaction(async (nested) => {
      const response = await nested.execute(sql`select 1 as ok`);
      assert.equal(response.rows[0].ok, 1);
    });
    return "committed";
  });
  assert.equal(result, "committed");
  assert.equal(acquired, 1);
  assert.equal(released, 1);
  assert.match(statements[0], /^begin\b/);
  assert.deepEqual(statements.slice(1), ["savepoint sp1", "select 1 as ok", "release savepoint sp1", "commit"]);

  statements.length = 0;
  const failure = new Error("Fixture callback failed before commit.");
  await assert.rejects(database.transaction(async () => { throw failure; }), (error) => error === failure);
  assert.equal(acquired, 2);
  assert.equal(released, 2);
  assert.match(statements[0], /^begin\b/);
  assert.equal(statements[1], "rollback");
});
