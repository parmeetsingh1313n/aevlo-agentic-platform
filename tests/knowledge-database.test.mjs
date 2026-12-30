import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { drizzle } from "drizzle-orm/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq } from "drizzle-orm";
import { installKnowledgeSchema, installKnowledgeVectorsSchema } from "../scripts/chat-history-schema.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("isolated PostgreSQL verifies the knowledge installer, retrieval, ownership, deduplication and deletion", async t => {
  const pg = new PGlite({ extensions: { vector } });
  t.after(() => pg.close());
  const db = drizzle(pg);
  const { users, agentConfig, agentKnowledgeChunks: chunks } = loadModule("db/schema.ts");
  const { ingestKnowledgeDocument: save, searchKnowledge: search, listKnowledgeDocuments: list,
    deleteKnowledgeDocument: remove } = loadModule("db/agent-knowledge.ts");
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
  for (const migration of migrations.slice(0, 18)) {
    for (const sql of migration.sql) if (sql.trim()) await pg.exec(sql);
  }
  const source = await readFile(new URL("../drizzle/0018_agent_knowledge.sql", import.meta.url), "utf8");
  const install = () => pg.transaction(tx => installKnowledgeSchema(async (sql, params) =>
    (await tx.query(sql, params)).rows, source));
  assert.equal(await install(), "created");
  assert.equal(await install(), "existing");

  const email = "owner@example.test", other = "other@example.test";
  const agentId = randomUUID(), second = randomUUID();
  await db.insert(users).values([{ email }, { email: other }]);
  await db.insert(agentConfig).values([agentId, second].map(id =>
    ({ agentId: id, userEmail: email, name: "Knowledge", agentImage: "test" })));
  const input = { title: "Notes", sourceType: "text", metadata: {}, contentHash: "a".repeat(64),
    chunks: ["one", "one two"].map(content => ({ content, contentHash: "b".repeat(64), tokenEstimate: 2,
      metadata: { startChar: 0, endChar: content.length } })) };
  const receipt = await save(email, agentId, input, db);
  assert.equal(receipt.created, true);
  assert.deepEqual(structuredClone(await save(email, agentId, input, db)), { ...receipt, created: false });
  assert.equal((await list(email, agentId, db))[0].chunkCount, 2);
  assert.equal((await search(email, agentId, "one two", 8, db))[0].content, "one two");
  assert.equal((await search(other, agentId, "one", 8, db)).length, 0);
  assert.equal((await search(email, second, "one", 8, db)).length, 0);
  await assert.rejects(save(other, agentId, input, db), { status: 404 });
  await assert.rejects(remove(email, second, receipt.documentId, db), { status: 404 });
  const [row] = await db.select().from(chunks);
  await assert.rejects(db.insert(chunks).values({ ...row, chunkId: randomUUID(), chunkIndex: 42, agentId: second }),
    e => e.cause?.code === "23503");
  await remove(email, agentId, receipt.documentId, db);
  assert.equal((await db.select().from(chunks)).length, 0);
  const vectorSource = await readFile(new URL("../scripts/knowledge-vectors.sql", import.meta.url), "utf8");
  const installVectors = () => pg.transaction(tx => installKnowledgeVectorsSchema(async (sql, params) =>
    (await tx.query(sql, params)).rows, vectorSource));
  await assert.rejects(installKnowledgeVectorsSchema(async () => [], vectorSource + " "), /reviewed additive migration/);
  assert.equal(await installVectors(), "created");
  assert.equal(await installVectors(), "existing");
  const first = [1, ...Array(511).fill(0)], next = [0, 1, ...Array(510).fill(0)];
  await assert.rejects(save(email, second, { ...input, vectors: [first] }, db), /Incomplete/);
  assert.equal((await list(email, second, db)).length, 0);
  await save(email, second, { ...input, vectors: [first, next] }, db);
  const hits = await search(email, second, "unrelated", 8, db, next);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].content, "one two");
  assert.equal((await search(other, second, "unrelated", 8, db, next)).length, 0);
  await db.delete(agentConfig).where(eq(agentConfig.agentId, second));
  assert.equal((await pg.query('select * from "agentKnowledgeVectors"')).rows.length, 0);
  assert.equal((await db.select().from(chunks)).length, 0);
  await pg.exec('ALTER TABLE "agentKnowledgeVectors" ALTER COLUMN "embedding" TYPE vector(256) USING "embedding"::vector(256)');
  await assert.rejects(installVectors(), /embedding dimensions/);
});
