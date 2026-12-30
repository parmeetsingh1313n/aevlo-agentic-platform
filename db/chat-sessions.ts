import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { agentChatArchive, agentChatCheckpoints, agentChatHistory, agentMemoryProfiles, db } from "@/db";
import { AgentChatError } from "@/lib/agent-chat-validation";
import { redactConversationDetails } from "@/lib/agent-memory-context";
import type { ChatSessionPage } from "@/lib/agent-chat-history";

const titleFrom = (text: string | null | undefined) => {
  const safe = redactConversationDetails(text ?? "", { omitCredentialClauses: true }).replace(/\s+/g, " ").trim();
  return safe.length > 80 ? safe.slice(0, 79).trimEnd() + "…" : safe;
};

/** A page contains labels only. The archive and internal cumulative memory
 * are never serialized into the tab list or the browser's storage. */
export async function listAgentChatSessions(email: string, agentId: string, before?: number,
  database: Pick<typeof db, "select" | "execute"> = db): Promise<ChatSessionPage> {
  const owner = email.trim().toLowerCase();
  const [current] = await database.select({
    id: agentChatHistory.sessionId, updatedAt: agentChatHistory.updatedAt,
    first: sql<string | null>`left(${agentChatHistory.messages}->0->>'text', 256)`,
    // Only a boolean goes to the header. Keep all profile text behind the
    // owner-scoped, on-demand manager endpoint.
    memoryReview: sql<boolean>`exists (select 1 from ${agentMemoryProfiles}
      where ${agentMemoryProfiles.agentId} = ${agentId} and ${agentMemoryProfiles.userEmail} = ${owner}
      and ${agentMemoryProfiles.data} @> '{"items":[{"status":"pending"}]}'::jsonb)`,
  }).from(agentChatHistory).where(and(eq(agentChatHistory.agentId, agentId), eq(agentChatHistory.userEmail, owner))).limit(1);
  if (!current) throw new AgentChatError("This conversation is unavailable.", 404, false);
  const size = 40;
  const result = await database.execute(sql`
    with grouped as (
      select "sessionId", max(id) as cursor, max("createdAt") as updated, min(id) as first
      from ${agentChatArchive}
      where "agentId" = ${agentId} and "userEmail" = ${owner} and "sessionId" is not null
      group by "sessionId"
    ), page as (
      select * from grouped where "sessionId" <> ${current.id}
      ${before === undefined ? sql`` : sql`and cursor < ${before}`}
      order by cursor desc limit ${size + 1}
    ), visible as (
      select * from page
      ${before === undefined ? sql`union all select ${current.id}::varchar, g.cursor, g.updated, g.first
        from (select 1) v left join grouped g on g."sessionId" = ${current.id}` : sql``}
    )
    select v."sessionId" as id, v.cursor, v.updated, left(a.content, 256) as fallback,
      coalesce(c.title, (
        select prior.title from ${agentChatCheckpoints} prior
        where prior."agentId" = ${agentId} and prior."userEmail" = ${owner}
          and prior."sessionId" = v."sessionId" and prior.title is not null
        order by prior.id desc limit 1
      )) as title, (c.id is not null and c.summary is null) as summarizing
    from visible v
    left join ${agentChatArchive} a on a.id = v.first and a."agentId" = ${agentId} and a."userEmail" = ${owner}
    left join lateral (
      select id, title, summary from ${agentChatCheckpoints}
      where "agentId" = ${agentId} and "userEmail" = ${owner} and "sessionId" = v."sessionId"
      order by id desc limit 1
    ) c on true
    order by (v."sessionId" = ${current.id}) desc, v.cursor desc`);
  const rows = result && typeof result === "object" && "rows" in result ? result.rows : result;
  if (!Array.isArray(rows)) throw new Error("Invalid conversation list.");
  const count = size + (before === undefined ? 1 : 0);
  const sessions = rows.slice(0, count).map(row => {
    const active = row.id === current.id;
    return {
      id: row.id, hasArchive: row.cursor !== null, summarizing: row.summarizing,
      title: titleFrom(row.title) || titleFrom(row.fallback ?? (active ? current.first : null)) || "New conversation",
      updatedAt: (active ? current.updatedAt : new Date(row.updated)).toISOString(),
    };
  });
  return { activeId: current.id, sessions, nextCursor: rows.length > count ? rows[count - 1].cursor : null,
    ...(current.memoryReview ? { memoryReview: true } : {}) };
}
