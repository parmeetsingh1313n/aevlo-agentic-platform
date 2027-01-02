import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { Pool, neonConfig } from "@neondatabase/serverless";
import WebSocket from "ws";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/i.test(url)) throw new Error("Configure DATABASE_URL first.");
const sql = await readFile(new URL("../drizzle/0020_private_logins.sql", import.meta.url), "utf8");
const neon = new URL(url).hostname.endsWith(".neon.tech");
neonConfig.webSocketConstructor = WebSocket;
const client = neon ? new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15000 })
  : postgres(url, { max: 1, prepare: false, connect_timeout: 15 });
try {
  // One simple-query batch is atomic in PostgreSQL.
  const batch = sql + '\nSELECT "loginCiphertext" FROM "routines" LIMIT 0; SELECT "agentId","userEmail","origin","ciphertext" FROM "steelLogins" LIMIT 0;';
  if (neon) await client.query(batch);
  else await client.unsafe(batch).simple();
  console.log("Verified encrypted routine and Steel sign-in storage.");
} catch (error) {
  console.error("Private sign-in storage migration failed.", error.code ?? "Check database access.");
  process.exitCode = 1;
} finally { await client.end(); }
