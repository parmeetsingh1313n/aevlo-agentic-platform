import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { agentBrowsers, agentChatArchive, browserSessionSummaries as summaries, db } from "@/db";
import { lockHistory } from "./agent-chat-history";
import { browserNames, type BrowserSessionSummary } from "@/lib/browser-session-summary";
import type { BrowserProvider } from "@/lib/browser-types";
import type { BrowserRecord } from "@/lib/browser-store";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const owner = (email: string, agentId: string) => and(
  eq(summaries.agentId, agentId), eq(summaries.userEmail, email.trim().toLowerCase()),
);
const current = (email: string, agentId: string) => and(
  owner(email, agentId), eq(summaries.archived, false), isNotNull(summaries.archiveId),
);
const identity = [summaries.agentId, summaries.provider, summaries.sessionId];
const visibleCount = 24;

/** Only a current, server-observed occurrence can add a result. The browser row
 * lock orders late task results, manual navigation, resets and provider close. */
export async function appendBrowserSessionNote(email: string, agentId: string, provider: BrowserProvider, sessionId: string,
  note: string, database: Pick<typeof db, "transaction"> = db) {
  const userEmail = email.trim().toLowerCase();
  await database.transaction(async transaction => {
    const [active] = await transaction.select({ startedAt: agentBrowsers.startedAt }).from(agentBrowsers)
      .where(and(eq(agentBrowsers.userEmail, userEmail), eq(agentBrowsers.agentId, agentId),
        eq(agentBrowsers.provider, provider), eq(agentBrowsers.sessionId, sessionId), eq(agentBrowsers.status, "running")))
      .limit(1).for("update");
    if (!active) return;
    const combined = sql`${summaries.summary} || E'\\n\\n' || excluded."summary"`;
    await transaction.insert(summaries).values({
      id: randomUUID(), userEmail, agentId, provider, sessionId, startedAt: active.startedAt, summary: note,
    }).onConflictDoUpdate({
      target: identity, setWhere: and(owner(userEmail, agentId), isNull(summaries.closedAt)),
      // Keep the original objective and most recent outcomes if a session is long.
      set: { summary: sql`case when length(${combined}) <= 6000 then ${combined}
        else left(${summaries.summary}, 600) || E'\\n…\\n' || right(${combined}, 5300) end` },
    });
  });
}

/** Runs in the terminal browser write's transaction. Use the same conversation
 * lock and sequence as normal archive writes so compaction cannot skip a late
 * commit or race a new chat. Never change an in-flight chat's request or revision. */
export async function finalizeBrowserSessionSummary(record: BrowserRecord, closedAt: Date, transaction: Transaction) {
  const { userEmail, agentId, provider, closedSessionId: sessionId, startedAt } = record;
  if (!sessionId) return;
  const closeReason = record.closeReason ?? "unknown";
  const conversation = await lockHistory(userEmail, agentId, transaction);
  const [finished] = await transaction.insert(summaries).values({
    id: randomUUID(), userEmail, agentId, provider, sessionId, startedAt, closedAt, closeReason,
    summary: "The browser closed without a recorded task result.",
  }).onConflictDoUpdate({
    target: identity, setWhere: and(owner(userEmail, agentId), isNull(summaries.closedAt)),
    set: { closedAt, closeReason },
  }).returning({ id: summaries.id, summary: summaries.summary });
  if (!finished) return;
  const [archive] = await transaction.insert(agentChatArchive).values({
    userEmail, agentId, sessionId: conversation.sessionId, role: "assistant", contextEligible: true, createdAt: closedAt,
    content: `${browserNames[provider]} session ended ${closedAt.toISOString()} (${closeReason})\n${finished.summary}`,
  }).returning({ id: agentChatArchive.id });
  await transaction.update(summaries).set({ archiveId: archive.id })
    .where(and(owner(userEmail, agentId), eq(summaries.id, finished.id)));
  const oldestVisible = transaction.select({ id: summaries.archiveId }).from(summaries)
    .where(current(userEmail, agentId)).orderBy(desc(summaries.archiveId)).limit(1).offset(visibleCount - 1);
  await transaction.update(summaries).set({ archived: true })
    .where(and(current(userEmail, agentId), lt(summaries.archiveId, oldestVisible)));
}

export async function listBrowserSessionSummaries(email: string, agentId: string,
  database: Pick<typeof db, "select"> = db): Promise<BrowserSessionSummary[]> {
  const { id, sessionId, provider, summary, startedAt, closedAt, closeReason } = summaries;
  const rows = await database.select({ id, sessionId, provider, summary, startedAt, closedAt, closeReason })
    .from(summaries).where(current(email, agentId)).orderBy(desc(summaries.archiveId)).limit(visibleCount);
  return rows.flatMap(row => row.closedAt ? [{
    ...row, browserName: browserNames[row.provider], startedAt: row.startedAt?.toISOString() ?? null,
    closedAt: row.closedAt.toISOString(), closeReason: row.closeReason ?? "unknown",
  }] : []);
}
