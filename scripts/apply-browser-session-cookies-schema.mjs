import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";
import nextEnv from "@next/env";
import { installBrowserSessionCookieSchema } from "./browser-session-cookies-schema.mjs";

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/.test(url)) throw new Error("Configure DATABASE_URL before applying encrypted cookie storage.");
const source = await readFile(new URL("../drizzle/0010_browser_session_cookies.sql", import.meta.url), "utf8");

let query, transaction, end;
if (new URL(url).hostname.endsWith(".neon.tech")) {
  neonConfig.webSocketConstructor = WebSocket;
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15_000 });
  const client = await pool.connect();
  query = async (text, params = []) => (await client.query(text, params)).rows;
  transaction = async callback => {
    await query("BEGIN");
    try { await callback(); await query("COMMIT"); }
    catch (error) { await query("ROLLBACK"); throw error; }
  };
  end = async () => { client.release(); await pool.end(); };
} else {
  const client = postgres(url, { prepare: false, max: 1, connect_timeout: 15 });
  query = (text, params = []) => client.unsafe(text, params);
  transaction = callback => client.begin(async tx => {
    const outside = query;
    query = (text, params = []) => tx.unsafe(text, params);
    try { return await callback(); } finally { query = outside; }
  });
  end = () => client.end();
}

try {
  await transaction(async () => {
    const result = await installBrowserSessionCookieSchema(query, source);
    console.log(result === "existing" ? "Encrypted browser-cookie storage already exists and matches the required schema." : "Applied additive encrypted browser-cookie storage; existing profiles, sessions, history and routine records are preserved.");
  });
} catch {
  console.error("Encrypted browser-cookie storage could not be installed or verified. The transaction was rolled back.");
  process.exitCode = 1;
} finally { await end(); }
