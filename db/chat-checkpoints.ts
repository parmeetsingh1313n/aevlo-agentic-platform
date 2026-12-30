import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { agentChatCheckpoints as checkpoints, db } from "@/db";
import type { MemorySuggestion } from "@/lib/agent-memory-profile";

export type ChatCheckpoint = Pick<typeof checkpoints.$inferSelect,
  "id" | "parentId" | "sessionId" | "requestId" | "throughMessageId" | "delta" | "summary" | "title">;
export type CheckpointSummary = { summary: string; title: string; suggestions?: MemorySuggestion[] };
export const CHECKPOINT_BATCH_SIZE = 4;

/** Only traverse ancestors of this request's snapshot. A resumed session can
 * fork from an older checkpoint, so a global "latest summary" is not correct.
 * Walk small identities until the first completed summary. Fetch text only
 * for that summary and a bounded window of pending turns. */
export async function readCheckpointChain(email: string, agentId: string, head: number,
  active?: { sessionId: string; firstActiveMessageId: number }, database: Pick<typeof db, "execute"> = db): Promise<ChatCheckpoint[]> {
  const owner = email.trim().toLowerCase();
  const owned = sql`c."userEmail" = ${owner} and c."agentId" = ${agentId}`;
  // Background processing needs the oldest pending turns. Foreground reads
  // need the most recent turns not already in the active transcript.
  const window = active
    ? sql`where ready or "sessionId" <> ${active.sessionId} or "throughMessageId" < ${active.firstActiveMessageId}::bigint
          order by ready desc, id desc limit 25`
    : sql`order by id asc limit ${CHECKPOINT_BATCH_SIZE + 1}`;
  const result = await database.execute<ChatCheckpoint>(sql`
    with recursive lineage as (
      select c.id, c."parentId", c."sessionId", c."throughMessageId", c.summary is not null as ready
      from ${checkpoints} c where c.id = ${head} and ${owned}
      union all
      select c.id, c."parentId", c."sessionId", c."throughMessageId", c.summary is not null
      from lineage child join ${checkpoints} c on c.id = child."parentId"
      where not child.ready and c.id < child.id and ${owned}
    ), selected as (select id from lineage ${window})
    select c.id, c."parentId", c."sessionId", c."requestId", c."throughMessageId", c.delta, c.summary, c.title
    from selected join ${checkpoints} c using (id) where ${owned} order by c.id asc`);
  const rows = result && typeof result === "object" && "rows" in result ? result.rows : result;
  if (!Array.isArray(rows)) throw new Error("Could not read conversation checkpoints.");
  return rows;
}

/** A late model result must never replace a winner or clear a changed delta. */
export async function completeChatCheckpoint(email: string, agentId: string, row: ChatCheckpoint, result: CheckpointSummary,
  database: Pick<typeof db, "update"> = db): Promise<boolean> {
  if (!row.delta || row.summary !== null) return false;
  const [saved] = await database.update(checkpoints).set({ summary: result.summary, title: result.title, delta: null })
    .where(and(eq(checkpoints.id, row.id), eq(checkpoints.userEmail, email.trim().toLowerCase()),
      eq(checkpoints.agentId, agentId), eq(checkpoints.sessionId, row.sessionId),
      eq(checkpoints.throughMessageId, row.throughMessageId), isNull(checkpoints.summary),
      row.parentId === null ? isNull(checkpoints.parentId) : eq(checkpoints.parentId, row.parentId),
      eq(checkpoints.delta, row.delta)))
    .returning({ id: checkpoints.id });
  return Boolean(saved);
}
