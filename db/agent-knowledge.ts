import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db, agentConfig, agentKnowledgeChunks as chunks, agentKnowledgeDocuments as documents } from "@/db";
import type { KnowledgeDocumentMetadata } from "@/lib/knowledge-ingestion";
import type { ParsedKnowledge } from "@/lib/knowledge-parser";

type Database = Pick<typeof db, "select" | "delete" | "transaction">;
type Input = ParsedKnowledge & { title: string; metadata: KnowledgeDocumentMetadata; vectors?: number[][] };
const owned = (email: string, id: string) => and(eq(agentConfig.userEmail, email), eq(agentConfig.agentId, id));
const scope = (email: string, id: string) => and(eq(documents.userEmail, email), eq(documents.agentId, id));
const relation = and(eq(chunks.documentId, documents.documentId), eq(chunks.agentId, documents.agentId),
  eq(chunks.userEmail, documents.userEmail));
const unavailable = () => Object.assign(new Error("This agent or document is unavailable."), { status: 404 });

export async function listKnowledgeDocuments(email: string, agentId: string, database: Pick<Database, "select"> = db) {
  const userEmail = email.trim().toLowerCase();
  const [agent] = await database.select({ id: agentConfig.agentId }).from(agentConfig).where(owned(userEmail, agentId)).limit(1);
  if (!agent) throw unavailable();
  return database.select({
    documentId: documents.documentId, title: documents.title, sourceType: documents.sourceType,
    status: documents.status, metadata: documents.metadata, createdAt: documents.createdAt,
    updatedAt: documents.updatedAt, chunkCount: count(chunks.chunkId),
  }).from(documents).leftJoin(chunks, relation).where(scope(userEmail, agentId))
    .groupBy(documents.documentId).orderBy(desc(documents.updatedAt));
}

export async function ingestKnowledgeDocument(email: string, agentId: string, input: Input, database: Database = db) {
  const userEmail = email.trim().toLowerCase();
  const { title, metadata, sourceType, contentHash } = input;
  return database.transaction(async tx => {
    const [agent] = await tx.select({ id: agentConfig.agentId }).from(agentConfig)
      .where(owned(userEmail, agentId)).limit(1).for("no key update");
    if (!agent) throw unavailable();
    const documentId = randomUUID();
    const [inserted] = await tx.insert(documents).values({
      documentId, agentId, userEmail, title, sourceType, contentHash, metadata, status: "ready",
    }).onConflictDoNothing({ target: [documents.agentId, documents.userEmail, documents.contentHash] })
      .returning({ documentId: documents.documentId });
    if (!inserted) {
      const [winner] = await tx.select({ documentId: documents.documentId, chunks: count(chunks.chunkId) })
        .from(documents).innerJoin(chunks, relation)
        .where(and(scope(userEmail, agentId), eq(documents.contentHash, contentHash), eq(documents.status, "ready")))
        .groupBy(documents.documentId);
      if (!winner) throw new Error("Concurrent document ingestion could not be verified.");
      return { ...winner, created: false };
    }
    const rows = input.chunks.map((chunk, chunkIndex) => ({
      ...chunk, chunkId: randomUUID(), documentId, agentId, userEmail, chunkIndex,
    }));
    await tx.insert(chunks).values(rows);
    if (input.vectors) {
      if (input.vectors.length !== rows.length) throw new Error("Incomplete embedding batch.");
      const values = input.vectors.map((vector, i) => sql`(${rows[i].chunkId}, ${JSON.stringify(vector)}::public.vector(512))`);
      await tx.execute(sql`insert into public."agentKnowledgeVectors" ("chunkId", "embedding") values ${sql.join(values, sql`, `)}`);
    }
    return { documentId, created: true, chunks: input.chunks.length };
  });
}

export async function searchKnowledge(email: string, agentId: string, query: string, limit = 8,
  database: Pick<Database, "select"> = db, vector?: number[]) {
  const terms = [...new Set(query.normalize("NFKC").toLowerCase().split(/\s+/).filter(word => word.length >= 2))].slice(0, 8);
  if ((!terms.length && !vector) || query.length > 500) return [];
  const matching = terms.map(term => ilike(chunks.content, `%${term.replace(/[\\%_]/g, "\\$&")}%`));
  const lexical = matching.length ? sql.join(matching.map(condition => sql`case when ${condition} then 1 else 0 end`), sql` + `) : sql`0`;
  const similarity = vector
    ? sql`(1 - (v.embedding OPERATOR(public.<=>) ${JSON.stringify(vector)}::public.vector(512)))` : sql`0`;
  const score = vector
    ? sql<number>`0.4 * (${lexical}) / ${Math.max(1, terms.length)} + 0.6 * coalesce(${similarity}, 0)`.mapWith(Number).as("score")
    : sql<number>`${lexical}`.as("score");
  const selection = database.select({
    chunkId: chunks.chunkId, documentId: chunks.documentId, title: documents.title, content: chunks.content,
    chunkIndex: chunks.chunkIndex, metadata: chunks.metadata, score,
  }).from(chunks).innerJoin(documents, relation).$dynamic();
  if (vector) selection.leftJoin(sql`public."agentKnowledgeVectors" v`, sql`v."chunkId" = ${chunks.chunkId}`);
  return selection.where(and(scope(email.trim().toLowerCase(), agentId), eq(documents.status, "ready"),
      or(...matching, vector ? sql`${similarity} >= 0.35` : undefined)))
    .orderBy(desc(score), asc(chunks.documentId), asc(chunks.chunkIndex)).limit(Math.max(1, Math.min(20, limit)));
}

export async function deleteKnowledgeDocument(email: string, agentId: string, documentId: string, database: Pick<Database, "delete"> = db) {
  const [deleted] = await database.delete(documents)
    .where(and(scope(email.trim().toLowerCase(), agentId), eq(documents.documentId, documentId)))
    .returning({ documentId: documents.documentId });
  if (!deleted) throw unavailable();
  return deleted;
}
