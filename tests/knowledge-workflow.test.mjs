import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq } from "drizzle-orm";
import { startLocalAi } from "../scripts/ai-local.mjs";
import * as migrations from "../scripts/chat-history-schema.mjs";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("review survives service restart and concurrent attempts only dispatch once", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const chain = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
  for (const migration of chain.slice(0, 19)) for (const statement of migration.sql) await pg.exec(statement);
  const sql = await readFile(new URL("../drizzle/0019_knowledge_workflows.sql", import.meta.url), "utf8");
  const install = source => pg.transaction(tx => migrations.installKnowledgeWorkflowSchema(
    async (query, params) => (await tx.query(query, params)).rows, source));
  await assert.rejects(install(sql + " "), /reviewed/);
  assert.equal(await install(sql), "created");
  assert.equal(await install(sql), "existing");

  const schema = loadModule("db/schema.ts");
  const { agentConfig, users, agentKnowledgeWorkflows: runs } = schema;
  const { ingestKnowledgeDocument, deleteKnowledgeDocument, searchKnowledge } = loadModule("db/agent-knowledge.ts");
  const { createKnowledgeWorkflow } = loadModule("lib/agent-workflow.ts");
  const { createKnowledgeHandlers } = loadModule("lib/agent-knowledge-api.ts");
  const agentId = randomUUID(), owner = "owner@example.test", other = "other@example.test";
  await db.insert(users).values([{email: owner}, {email: other}]);
  await db.insert(agentConfig).values({agentId, userEmail: owner, name:"Aevlo", agentImage:"test"});
  const content = "Attendance is 91%.";
  const doc = await ingestKnowledgeDocument(owner, agentId, {
    title: "Handbook", sourceType: "text", contentHash: "a".repeat(64), metadata:{},
    chunks: [{content, contentHash:"b".repeat(64), metadata:{startChar:0, endChar:18}, tokenEstimate:5}],
  }, db);
  let service = await startLocalAi({smoke:true});
  t.after(async () => { service.stop(); await service.closed; });
  let calls = 0;
  let signedIn = owner;
  function handler() {
    const workflow = createKnowledgeWorkflow(db, { ...service, fetch: async (url, options) => {
      if (url.pathname.endsWith("resume")) calls++;
      return fetch(url, options);
    } });
    return createKnowledgeHandlers({
      getSession: async () => ({user:{email:signedIn}}),
      owns: async email => email === owner,
      search: (email, id, q, n) => searchKnowledge(email, id, q, n, db),
      workflow,
    }).PATCH;
  }
  const patch = (body, signal) => handler()(new Request("http://localhost/api/agent/knowledge", {
    method:"PATCH", body:JSON.stringify({agentId, question:"Attendance", ...body}),
    headers:{"content-type":"application/json"}, signal,
  }));
  const prepare = async () => {
    const runId = randomUUID();
    const response = await patch({runId});
    assert.equal(response.status, 200);
    const review = await response.json();
    assert.equal(review.status,"waiting_approval");
    assert.equal(review.sources[0].title,"Handbook");
    assert.equal(review.runId, runId);
    assert.equal(review.revision, 0);
    assert.doesNotMatch(JSON.stringify(review), /91%|opaque:|example.test/);
    return {runId, revision:review.revision, action:"approve"};
  };
  const state = await prepare();
  assert.equal(calls, 0);
  assert.doesNotMatch(JSON.stringify(await db.select().from(runs)), /Attendance|91%|Handbook/);
  service.stop();
  await service.closed;
  service = await startLocalAi({smoke:true});
  signedIn = other;
  assert.equal((await patch(state)).status, 404);
  signedIn = owner;
  assert.equal((await patch({...state, question:"Attendance changed"})).status, 409);
  assert.equal((await patch({...state, ownerRef:"forged"})).status, 400);
  const responses = await Promise.all([patch(state),patch(state)]);
  assert.deepEqual(responses.map(r => r.status).sort(),[200,409]);
  const reply = await responses.find(r=>r.ok).json();
  assert.equal(reply.citations[0].quote,content);
  assert.equal((await patch(state)).status,409);
  assert.equal(calls,1);
  const check = async item => (await patch({...item,action:"status"})).json();
  const finished = await check(state);
  assert.equal(finished.status, "succeeded");
  assert.doesNotMatch(JSON.stringify(finished), /91%|Handbook|answer/);
  const interrupted = await prepare();
  await db.update(runs).set({status:"running",revision:1}).where(eq(runs.runId,interrupted.runId));
  assert.equal((await check(interrupted)).status,"running");
  await db.update(runs).set({updatedAt:new Date(0)}).where(eq(runs.runId,interrupted.runId));
  assert.equal((await check(interrupted)).status,"uncertain");
  assert.equal((await check(interrupted)).revision,2);
  assert.equal((await patch(interrupted)).status,409);
  const damaged = await prepare();
  await db.update(runs).set({sources:[]}).where(eq(runs.runId,damaged.runId));
  assert.equal((await patch(damaged)).status,409);
  const cancelled = await prepare();
  assert.equal((await patch({...cancelled,action:"cancel"})).status,200);
  assert.equal((await check(cancelled)).status,"cancelled");
  assert.equal((await patch(cancelled)).status,409);
  const expired = await prepare();
  await db.update(runs).set({expiresAt:new Date(0)}).where(eq(runs.runId,expired.runId));
  assert.equal((await patch(expired)).status,409);
  const stale = await prepare();
  await db.update(agentConfig).set({tools:["gmail"]});
  assert.equal((await patch(stale)).status,409);
  const deleted = await prepare();
  await deleteKnowledgeDocument(owner,agentId,doc.documentId,db);
  assert.equal((await patch(deleted)).status,409);
  assert.equal(calls,1);
  await db.delete(agentConfig);
  assert.equal((await db.select().from(runs)).length,0);
  await pg.exec('ALTER TABLE "agentKnowledgeWorkflows" DROP COLUMN "scope"');
  await assert.rejects(install(sql), /Incompatible/);
});
