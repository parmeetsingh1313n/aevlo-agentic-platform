import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { startLocalAi } from "../scripts/ai-local.mjs";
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
  const installLocal = () => pg.transaction(tx => installKnowledgeVectorsSchema(async (sql, params) =>
    (await tx.query(sql, params)).rows, vectorSource, true));
  assert.equal(await installLocal(), "created");
  assert.equal(await installLocal(), "existing");
  await t.test("overview questions retrieve PDF pages without keyword or embedding overlap", async () => {
    const pdf = await save(email,agentId,{...input,title:"Registration.pdf",sourceType:"pdf",
      metadata:{pageCount:2},chunks:input.chunks.map((chunk,i)=>({...chunk,metadata:{...chunk.metadata,page:i+1}}))},db);
    const text = await save(email,agentId,{...input,contentHash:"c".repeat(64)},db);
    for (const question of ["what is present in pdf","What's in this PDF?", "PDF mein kya hai?", "What does the uploaded PDF contain?"]) {
      const hits = await search(email,agentId,question,8,db);
      assert.deepEqual(Array.from(hits,row=>row.metadata.page),[1,2],question);
      assert.equal((await search(other,agentId,question,8,db)).length,0);
      assert.equal((await search(email,second,question,8,db)).length,0);
    }
    assert.equal((await search(email,agentId,"What is the tuition in this PDF?",8,db)).length,0);
    const selected = await search(email, agentId, "one", 8, db, undefined, [text.documentId]);
    assert.deepEqual(Array.from(selected, row => row.documentId), [text.documentId, text.documentId]);
    assert.equal((await search(other, agentId, "one", 8, db, undefined, [text.documentId])).length, 0);
    assert.equal((await search(email, second, "one", 8, db, undefined, [text.documentId])).length, 0);
    await remove(email,agentId,pdf.documentId,db);
    assert.equal((await search(email,agentId,"what is present in pdf",8,db)).length,0);
    await remove(email,agentId,text.documentId,db);
  });
  await t.test("PDF upload, local multilingual search, chat citation and deletion", {
    skip: !existsSync("services/ai/.local/minilm-v1/model_quantized.onnx"),
  }, async t => {
    const ai = await startLocalAi({smoke:true});
    const old = {AI_SERVICE_URL:process.env.AI_SERVICE_URL, AEVLO_AI_TOKEN:process.env.AEVLO_AI_TOKEN};
    t.after(async () => {
      for (const [k,v] of Object.entries(old)) {
        if (v == null) delete process.env[k];
        else process.env[k] = v;
      }
      ai.stop();
      await ai.closed;
    });
    process.env.AI_SERVICE_URL = ai.url;
    process.env.AEVLO_AI_TOKEN = ai.token;
    const python = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
    const pdf = execFileSync(python,["-c","from tests.test_knowledge import pdf; import sys; sys.stdout.buffer.write(pdf())"],{cwd:"services/ai"});
    const { createChatKnowledge } = loadModule("lib/chat-knowledge.ts");
    const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
    const { createKnowledgeHandlers } = loadModule("lib/agent-knowledge-api.ts");
    const { embedLocalKnowledge } = loadModule("lib/knowledge-embeddings.ts");
    const { answerKnowledge } = loadModule("lib/knowledge-answer.ts");
    const { parseKnowledge } = loadModule("lib/knowledge-parser.ts");
    const store = {
      getSession:async()=>({user:{email}}),owns:async()=>true,
      list:(e,id)=>list(e,id,db), search:(e,id,q,n,_,v,ids)=>search(e,id,q,n,db,v,ids),
      ingest:(e,id,input)=>save(e,id,input,db), parse:parseKnowledge,
      embed:embedLocalKnowledge, answer:answerKnowledge,
      hasDocuments:async(e,id)=>(await list(e,id,db)).length>0,
    };
    const upload = await createKnowledgeHandlers(store).POST(new Request("http://localhost/api/agent/knowledge?agentId="+agentId,{
      method:"POST",headers:{"content-type":"application/pdf","x-file-name":"Handbook.pdf"},body:pdf,
    }));
    const receipt = await upload.json();
    assert.equal(upload.status,201,JSON.stringify(receipt));
    assert.equal((await pg.query('select * from "agentKnowledgeLocalVectors"')).rows.length,2);
    const chat = createAgentChatHandler({getSession:store.getSession,get:async()=>({name:"Knowledge",agentId,userEmail:email}),
      assessTask:async()=>({kind:"conversation",matchingTools:[],summary:"Question"}),
      execute:async()=>"general answer",answerFromKnowledge:createChatKnowledge(store)});
    const ask = async (content, documentIds) => (await (await chat(new Request("http://localhost/api/agent/chat",{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({agentId,documentIds,messages:[{role:"user",content}]}),
    }))).json()).response;
    assert.match(await ask("/docs Last?", [receipt.documentId]), /Handbook\.pdf · page 3/);
    assert.match(await ask("/docs Last?", [randomUUID()]), /no longer available/);
    assert.match(await ask("Last?"), /Handbook\.pdf · page 3[\s\S]*Last/);
    assert.match(await ask("/docs Last?"), /Handbook\.pdf · page 3/);
    assert.match(await ask("/docs what is present in pdf"), /Handbook\.pdf · page 1[\s\S]*First/);
    const overview = await createKnowledgeHandlers(store).PATCH(new Request("http://localhost/api/agent/knowledge", {
      method:"PATCH",headers:{"content-type":"application/json"},
      body:JSON.stringify({agentId,question:"what is present in pdf"}),
    }));
    assert.equal((await overview.json()).citations[0].page,1);
    await remove(email,agentId,receipt.documentId,db);
    assert.equal((await pg.query('select * from "agentKnowledgeLocalVectors"')).rows.length,0);
    assert.match(await ask("/docs Last?"), /No documents/);
    assert.equal(await ask("Last?"), "general answer");
  });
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
