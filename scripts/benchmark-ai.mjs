import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { startLocalAi } from "./ai-local.mjs";
import { loadModule } from "../tests/helpers/load-ts-module.mjs";

export function settings(args) {
  if (args.length === 1 && args[0] === "--quality") return {count: 6, concurrency: 2};
  const options = {count: 20, concurrency: 4};
  for (const arg of args) {
    const match = /^--(count|concurrency)=([1-9]\d*)$/.exec(arg);
    if (!match || Number(match[2]) > (match[1] === "count" ? 200 : 8)) {
      throw new Error("Expected --count=1..200 or --concurrency=1..8");
    }
    options[match[1]] = Number(match[2]);
  }
  return options;
}

export async function measure({count, concurrency}, operation) {
  let next = 0, failures = 0;
  const elapsed = [];
  async function work() {
    while (next < count) {
      const index = next++;
      const start = performance.now();
      try { await operation(index); }
      catch { failures++; }
      elapsed.push(performance.now() - start);
    }
  }
  await Promise.all(Array.from({length: Math.min(count, concurrency)}, work));
  elapsed.sort((a,b) => a - b);
  const percentile = p => +elapsed[Math.ceil(p * count) - 1].toFixed(2);
  return { count, failures, p50_ms: percentile(.5), p95_ms: percentile(.95), p99_ms: percentile(.99) };
}

async function benchmark(options, pg, service) {
  const db = drizzle(pg);
  const chain = readMigrationFiles({migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url))});
  for (const migration of chain) for (const statement of migration.sql) await pg.exec(statement);
  const {users, agentConfig} = loadModule("db/schema.ts");
  const {ingestKnowledgeDocument, searchKnowledge, deleteKnowledgeDocument} = loadModule("db/agent-knowledge.ts");
  const {createKnowledgeWorkflow} = loadModule("lib/agent-workflow.ts");
  const {createKnowledgeHandlers} = loadModule("lib/agent-knowledge-api.ts");
  const {createAiServiceClient} = loadModule("lib/ai-service.ts");
  const post = createAiServiceClient(service);
  const owner = "bench@example.test", agentId = randomUUID();
  await db.insert(users).values({email:owner});
  await db.insert(agentConfig).values({agentId, name:"Benchmark", userEmail:owner, agentImage:"test"});
  const records = [];
  for (let i = 0; i < 12; i++) {
    const question = "Record-" + String(i).padStart(3,"0");
    const content = question + " closes on day " + (i + 1) + ".";
    const contentHash = createHash("sha256").update(content).digest("hex");
    const saved = await ingestKnowledgeDocument(owner, agentId, {
      title:question, sourceType:"text", contentHash, metadata:{},
      chunks:[{content, contentHash, tokenEstimate:10, metadata:{startChar:0, endChar:content.length}}],
    },db);
    records.push({question,content,documentId:saved.documentId});
  }
  let dispatches = 0;
  const workflow = createKnowledgeWorkflow(db, {...service, fetch: (url, init) => {
    if (url.pathname.endsWith("/resume")) dispatches++;
    return fetch(url, init);
  }});
  const handlers = createKnowledgeHandlers({
    getSession: async () => ({user:{email:owner}}),
    owns: async (email,id) => email === owner && id === agentId,
    search: (email,id,q,n) => searchKnowledge(email,id,q,n,db),
    workflow,
  });
  const ask = async (question, body = {}, expected = 200) => {
    const res = await handlers.PATCH(new Request("http://localhost/api/agent/knowledge", {
      method:"PATCH", headers:{"content-type":"application/json"},
      body: JSON.stringify({agentId,question,...body}),
    }));
    assert.equal(res.status,expected);
    return res.json();
  };
  const timings = {}, metrics = {};
  const specimen = i => records[i % records.length];
  const check = (name, ok) => {
    const item = metrics[name] ??= {passed:0, total:0};
    item.total++;
    if (ok) item.passed++;
    assert.ok(ok);
  };
  const run = async (name, operation) => { timings[name] = await measure(options, operation); };
  const signal = AbortSignal.timeout(300_000);
  await run("ingestion", async i => {
    const {content} = specimen(i);
    const parsed = await post("/v1/knowledge/ingest", {filename:"notes.txt", mediaType:"text/plain",
      data:Buffer.from(content).toString("base64")}, signal);
    assert.equal(parsed.chunks[0].content, content);
  });
  await run("embedding_batch_16", async () => {
    const embedded = await post("/v1/knowledge/embed", {texts:Array.from({length:16},(_,i)=>specimen(i).content)}, signal);
    assert.equal(embedded.vectors.length,16);
    assert.ok(embedded.vectors.every(row => row.length === 512));
  });
  await run("retrieval", async i => {
    const {question,documentId} = specimen(i);
    const rows = await searchKnowledge(owner,agentId,question,8,db);
    check("hit_at_1", rows[0]?.documentId === documentId);
    const foreign = await searchKnowledge("other@example.test",agentId,question,8,db);
    check("owner_isolation", foreign.length === 0);
  });
  await run("unsupported", async i => {
    const response = await ask("Unknown-" + i);
    check("unsupported_abstention", !response.answer && response.citations.length === 0);
  });
  await run("graph", async i => {
    const {question,content} = specimen(i);
    const reply = await post("/v1/workflows/run", {question,passages:[content],requestId:randomUUID(),
      ownerRef:"opaque:fixture"},signal);
    check("graph_completion", reply.status === "succeeded" && reply.citations[0]?.quote === content);
  });
  await run("handler_review_resume", async i => {
    const {question,documentId,content} = specimen(i);
    const {runId, revision, status} = await ask(question);
    assert.equal(status, "waiting_approval");
    const state = {runId,revision};
    const reopened = await ask(question, {...state, action:"status"});
    check("interruption_recovery", reopened.status === status && reopened.runId === runId);
    const approval = {...state, action:"approve"};
    const reply = await ask(question,approval);
    check("citation_validity", reply.citations[0]?.quote === content && reply.citations[0]?.documentId === documentId);
    check("workflow_completion", reply.status === "succeeded");
    await ask(question,approval,409);
    check("duplicate_prevention", (await ask(question,{...state,action:"status"})).status === "succeeded");
  });
  const {question,documentId} = records[0];
  const {runId,revision} = await ask(question);
  await deleteKnowledgeDocument(owner,agentId,documentId,db);
  const missing = await ask(question,{runId,revision,action:"approve"},409);
  check("source_revalidation", Boolean(missing.error));
  check("exact_dispatch_count", dispatches === options.count);
  const report = await fetch(service.url + "/v1/metrics", {
    headers:{authorization:"Bearer " + service.token}, redirect:"error",signal,
  });
  const {recent} = await report.json();
  const priced = recent.filter(row => row.estimated_usd !== null);
  check("synthetic_pricing", priced.length > 0);
  return {mode:"synthetic-loopback-pglite-v1", ...options, timings, metrics,
    pricing:{window:recent.length, priced:priced.length,
      synthetic_usd:+priced.reduce((sum,row)=>sum+Number(row.estimated_usd),0).toFixed(9)}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = settings(process.argv.slice(2));
  const pg = new PGlite();
  let service;
  try {
    service = await startLocalAi({smoke:true});
    const report = await benchmark(options,pg,service);
    console.log(JSON.stringify(report,null,2));
    if (Object.values(report.timings).some(row => row.failures)) process.exitCode = 1;
  } finally {
    service?.stop();
    await service?.closed;
    await pg.close();
  }
}
