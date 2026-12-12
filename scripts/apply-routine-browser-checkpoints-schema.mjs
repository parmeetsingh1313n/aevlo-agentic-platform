import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";
import nextEnv from "@next/env";
import { installRoutineBrowserCheckpointsSchema } from "./routine-browser-checkpoints-schema.mjs";

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/i.test(url)) {
  throw new Error("Configure DATABASE_URL before applying routine-checkpoint storage.");
}
let hostname;
try {
  const parsed = new URL(url);
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) throw new Error("Invalid database protocol");
  hostname = parsed.hostname;
} catch {
  throw new Error("Configure a valid PostgreSQL DATABASE_URL before applying routine-checkpoint storage.");
}
const source = await readFile(new URL("../drizzle/0012_routine_browser_checkpoints.sql", import.meta.url), "utf8");

let transaction, end;
if (hostname.endsWith(".neon.tech")) {
  neonConfig.webSocketConstructor = WebSocket;
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15_000 });
  transaction = async callback => {
    const client = await pool.connect();
    const query = async (text, params = []) => (await client.query(text, params)).rows;
    try {
      await query("BEGIN");
      try {
        const result = await callback(query);
        await query("COMMIT");
        return result;
      } catch (error) {
        await query("ROLLBACK");
        throw error;
      }
    } finally { client.release(); }
  };
  end = () => pool.end();
} else {
  const client = postgres(url, { prepare: false, max: 1, connect_timeout: 15 });
  transaction = callback => client.begin(tx => callback((text, params = []) => tx.unsafe(text, params)));
  end = () => client.end();
}

try {
  const result = await transaction(query => installRoutineBrowserCheckpointsSchema(query, source));
  console.log(result === "existing"
    ? "Routine-checkpoint storage already exists and matches the required nullable column definitions."
    : "Applied additive routine execution leases, browser checkpoints and structured history; existing profiles, sessions, and routines are preserved.");
} finally { await end(); }
