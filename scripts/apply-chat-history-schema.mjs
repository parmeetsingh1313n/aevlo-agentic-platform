import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";
import nextEnv from "@next/env";
import { installBrowserSummariesSchema, installChatHistorySchema } from "./chat-history-schema.mjs";

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/i.test(url) || !URL.canParse(url) ||
    !["postgres:", "postgresql:"].includes(new URL(url).protocol) || !new URL(url).hostname) {
  throw new Error("Configure a valid PostgreSQL DATABASE_URL before applying chat history storage.");
}
const source = await readFile(new URL("../drizzle/0014_agent_chat_archive.sql", import.meta.url), "utf8");
const includeBrowserSummaries = process.argv?.includes("--browser-summaries");
const browserSource = includeBrowserSummaries
  ? await readFile(new URL("../drizzle/0015_browser_session_summaries.sql", import.meta.url), "utf8")
  : null;

async function install(query) {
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
const storage = includeBrowserSummaries ? "Chat history and browser session summaries" : "Chat history archive and memory";
console.log(result === "existing"
  ? `${storage} already match the reviewed schema.`
  : `${storage} installed and agent deletion cascades verified. Existing messages are unchanged.`);
