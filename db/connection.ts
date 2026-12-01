import { Pool } from "@neondatabase/serverless";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-serverless";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import WebSocket from "ws";
import * as schema from "@/db/schema";

// The application uses Drizzle's shared PostgreSQL queries and transactions.
export type Database = PgDatabase<PgQueryResultHKT, typeof schema> & {
  $client: { end(): Promise<void> };
};

export function createDatabase(databaseUrl: string, { max = 10 }: { max?: number } = {}): Database {
  if (new URL(databaseUrl).hostname.endsWith(".neon.tech")) {
    // Neon supports PostgreSQL sessions over TLS WebSockets on port 443.
    // Keep interactive transactions and row locks when port 5432 is unreachable.
    const pool = new Pool({
      connectionString: databaseUrl,
      max,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 20_000,
    });
    pool.on("error", (error: unknown) => {
      const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
      console.error("An idle database connection failed.", { code });
    });
    return drizzleNeon({ client: pool, schema, ws: WebSocket });
  }

  const client = postgres(databaseUrl, { prepare: false, max });
  return drizzlePostgres({ client, schema });
}
