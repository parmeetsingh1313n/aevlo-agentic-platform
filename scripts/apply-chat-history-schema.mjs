import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";
import nextEnv from "@next/env";
import { installKnowledgeWorkflowSchema } from "./chat-history-schema.mjs";
import { installAgentMemorySchema, installBrowserSummariesSchema, installChatHistorySchema, installChatSessionsSchema, installKnowledgeSchema, installKnowledgeVectorsSchema } from "./chat-history-schema.mjs";

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/i.test(url) || !URL.canParse(url) ||
    !["postgres:", "postgresql:"].includes(new URL(url).protocol) || !new URL(url).hostname) {
  throw new Error("Configure a valid PostgreSQL DATABASE_URL before applying chat history storage.");
}
const source = await readFile(new URL("../drizzle/0014_agent_chat_archive.sql", import.meta.url), "utf8");
const includeBrowserSummaries = process.argv?.includes("--browser-summaries");
const includeChatSessions = process.argv?.includes("--chat-sessions");
const includeAgentMemory = process.argv?.includes("--agent-memory");
const includeVectors = process.argv?.includes("--knowledge-vectors");
const includeWorkflow = process.argv?.includes("--knowledge-workflows");
if (includeWorkflow && includeVectors) throw new Error("Choose one scoped migration at a time.");
const includeKnowledge = process.argv?.includes("--knowledge") || includeVectors || includeWorkflow;
if ([includeBrowserSummaries, includeChatSessions, includeAgentMemory, includeKnowledge].filter(Boolean).length > 1) throw new Error("Choose one scoped migration at a time.");
const memorySource = includeAgentMemory
  ? await readFile(new URL("../drizzle/0017_agent_memory_profiles.sql", import.meta.url), "utf8")
  : null;
const sessionsSource = includeChatSessions
  ? await readFile(new URL("../drizzle/0016_chat_sessions.sql", import.meta.url), "utf8")
  : null;
const browserSource = includeBrowserSummaries
  ? await readFile(new URL("../drizzle/0015_browser_session_summaries.sql", import.meta.url), "utf8")
  : null;
const knowledgeSource = includeKnowledge
  ? await readFile(new URL("../drizzle/0018_agent_knowledge.sql", import.meta.url), "utf8")
  : null;

async function install(query) {
  if (includeKnowledge) {
    await query("SET LOCAL lock_timeout TO '3s'");
    const result = await installKnowledgeSchema(query, knowledgeSource);
    if (includeWorkflow) {
      const sql = await readFile(new URL("../drizzle/0019_knowledge_workflows.sql", import.meta.url), "utf8");
      const workflow = await installKnowledgeWorkflowSchema(query, sql);
      return [result, workflow].includes("created") ? "created" : "existing";
    }
    if (includeVectors) {
      const sql = await readFile(new URL("./knowledge-vectors.sql", import.meta.url), "utf8");
      const vectors = await installKnowledgeVectorsSchema(query, sql);
      const local = await installKnowledgeVectorsSchema(query, sql, true);
      return [result, vectors, local].includes("created") ? "created" : "existing";
    }
    return result;
  }
  if (includeChatSessions || includeAgentMemory) {
    await query("SET LOCAL lock_timeout TO '3s'");
    if (includeAgentMemory) return installAgentMemorySchema(query, memorySource);
    return installChatSessionsSchema(query, sessionsSource, source);
  }
  const chatResult = await installChatHistorySchema(query, source);
  if (!includeBrowserSummaries) return chatResult;
  const browserResult = await installBrowserSummariesSchema(query, browserSource);
  return [chatResult, browserResult].includes("created") ? "created" : "existing";
}

async function migrate() {
  if (new URL(url).hostname.endsWith(".neon.tech")) {
    neonConfig.webSocketConstructor = WebSocket;
    const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15_000 });
    try {
      const client = await pool.connect();
      const query = async (text, params = []) => (await client.query(text, params)).rows;
      try {
        await query("BEGIN");
        const result = await install(query);
        await query("COMMIT");
        return result;
      } catch (error) {
        await query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    } finally { await pool.end(); }
  }
  const client = postgres(url, { prepare: false, max: 1, connect_timeout: 15 });
  try {
    return await client.begin(tx => install((text, params = []) => tx.unsafe(text, params)));
  } finally { await client.end(); }
}

const result = await migrate();
const storage = includeKnowledge ? "Agent knowledge documents" : includeAgentMemory ? "Agent memory profiles" : includeChatSessions ? "Chat sessions and checkpoints"
  : includeBrowserSummaries ? "Chat history and browser session summaries" : "Chat history archive and memory";
console.log(result === "existing"
  ? `${storage} already match the reviewed schema.`
  : `${storage} installed and agent deletion cascades verified. Existing messages are unchanged.`);
