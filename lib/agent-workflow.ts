import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { agentConfig as agents, agentKnowledgeWorkflows as runs, agentKnowledgeChunks as chunks,
  agentKnowledgeDocuments as docs, db } from "@/db";
import type { searchKnowledge } from "@/db/agent-knowledge";
import { AgentChatError } from "./agent-chat-validation";
import { configuredAiServiceOptions, createAiServiceClient } from "./ai-service";
import { verifyKnowledgeAnswer } from "./knowledge-answer";

const version = "knowledge-readonly-v1";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const result = z.strictObject({
  requestId: z.uuid(), graphVersion: z.literal(version), scope: digest,
  status: z.enum(["waiting_approval", "succeeded", "failed"]),
  steps: z.array(z.enum(["validate", "retrieve", "approval", "answer", "verify"])).max(5),
  receipts: z.array(z.strictObject({ decision: z.enum(["allow", "block"]),
    code: z.enum(["READ_ONLY", "SECRET_PATTERN", "INSTRUCTION_OVERRIDE", "NO_EVIDENCE", "QUOTE_VERIFIED"]) })).min(1).max(3),
  answer: z.string().max(3000), citations: z.array(z.unknown()).max(8),
});
type Selection = Awaited<ReturnType<typeof searchKnowledge>>;
type Input = {agentId: string; question: string; runId?: string};
type Decision = Required<Input> & {action: "approve" | "cancel" | "status"; revision: number};
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Key = {userEmail: string; agentId: string; runId: string};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const owner = (key: Key) => and(eq(runs.userEmail, key.userEmail), eq(runs.agentId, key.agentId));
const owned = (key: Key) => and(owner(key), eq(runs.runId, key.runId));
const conflict = () => new AgentChatError("Review changed.", 409);
const invalid = () => new AgentChatError("Invalid workflow result.", 502);
const payload = (key: Key, question: string, rows: Selection) => ({
  requestId: key.runId, ownerRef: "opaque:" + hash([key.userEmail, key.agentId]),
  question, passages: rows.map(row => row.content),
});

async function context(tx: Tx, key: Key, question: string, sources: string[], scope: string) {
  const [agent] = await tx.select({ name: agents.name, instructions: agents.description, tools: agents.tools,
    avatar: agents.agentImage, account: agents.composioSessionId }).from(agents)
    .where(and(eq(agents.userEmail, key.userEmail), eq(agents.agentId, key.agentId))).for("share");
  if (!agent) throw conflict();
  const ids = z.array(z.uuid()).min(1).max(8).safeParse(sources);
  if (!ids.success || new Set(sources).size !== sources.length || !digest.safeParse(scope).success) throw conflict();
  const current = await tx.select({ chunkId: chunks.chunkId, documentId: docs.documentId, title: docs.title,
    chunkIndex: chunks.chunkIndex, metadata: chunks.metadata, content: chunks.content })
    .from(chunks).innerJoin(docs, and(eq(chunks.documentId, docs.documentId),
      eq(chunks.userEmail, docs.userEmail), eq(chunks.agentId, docs.agentId)))
    .where(and(inArray(chunks.chunkId, sources), eq(docs.agentId, key.agentId), eq(docs.userEmail, key.userEmail),
      eq(docs.status, "ready"))).for("share");
  if (current.length !== sources.length) throw conflict();
  const rows = sources.map(id => ({ ...current.find(row => row.chunkId === id)!, score: 0 }));
  return { rows, binding: hash([version, key, scope, agent, question, rows]) };
}

function review(run: typeof runs.$inferSelect, rows: Selection) {
  return { runId: run.runId, revision: run.revision, status: run.status, expiresAt: run.expiresAt,
    sources: rows.map(({title, chunkIndex, metadata}) => ({title, chunkIndex, page: metadata.page})) };
}

/** Only PostgreSQL can authorize dispatch. A crash after claim needs a new review.
 * The browser supplies the question again. Neither passages nor prompts are persisted here. */
export function createKnowledgeWorkflow(database: Pick<typeof db, "transaction" | "update"> = db,
  options = configuredAiServiceOptions()) {
  const request = createAiServiceClient(options);
  async function prepare(userEmail: string, input: Input, selected: Selection, signal: AbortSignal) {
    const key = { userEmail, agentId: input.agentId, runId: input.runId ?? randomUUID() };
    const reply = result.safeParse(await request("/v1/workflows/run", {
      ...payload(key, input.question, selected), requireApproval: true,
    }, signal));
    if (!reply.success || reply.data.requestId !== key.runId) throw invalid();
    const {status, scope, receipts, answer, citations} = reply.data;
    if (status === "failed" || receipts.some(r => r.decision === "block")) throw new AgentChatError("Policy blocked the request.", 422);
    if (status !== "waiting_approval" || answer || citations.length ||
      reply.data.steps.join(",") !== "validate,retrieve,approval" ||
      receipts.length !== 1 || receipts[0].code !== "READ_ONLY") throw invalid();
    return database.transaction(async tx => {
      const sources = selected.map(row => row.chunkId);
      const {rows, binding} = await context(tx, key, input.question, sources, scope);
      if (rows.some((r, i) => r.content !== selected[i].content)) throw conflict();
      await tx.delete(runs).where(and(owner(key), lt(runs.expiresAt, sql`now() - interval '1 day'`)));
      signal.throwIfAborted();
      const [saved] = await tx.insert(runs).values({ ...key, version, binding, sources, scope, status,
        revision: 0, expiresAt: sql`now() + interval '10 minutes'` }).onConflictDoNothing().returning();
      if (saved) return review(saved, rows);
      const [existing] = await tx.select().from(runs).where(and(owned(key), eq(runs.status,status),
        eq(runs.binding,binding), gt(runs.expiresAt, sql`now()`)));
      if (!existing) throw conflict();
      return review(existing, rows);
    });
  }

  async function transition(userEmail: string, input: Decision, signal: AbortSignal) {
    const {agentId, runId, revision, question, action} = input;
    const key = {userEmail, agentId, runId};
    const claim = await database.transaction(async tx => {
      const [run] = await tx.select().from(runs).where(and(owned(key), eq(runs.version,version),
        gt(runs.expiresAt, sql`clock_timestamp()`)));
      if (!run || revision !== 0 || run.revision < revision) throw conflict();
      const {rows, binding} = await context(tx, key, question, run.sources, run.scope);
      if (binding !== run.binding) throw conflict();
      if (action === "status" && run.status !== "waiting_approval") {
        if (!["running","uncertain","succeeded","cancelled","failed"].includes(run.status)) throw conflict();
        if (run.status === "running") {
          // A lost dispatch cannot be retried safely. Allow the 60s caller deadline plus grace.
          const [stalled] = await tx.update(runs)
            .set({status:"uncertain", revision:run.revision+1, updatedAt:sql`now()`})
            .where(and(owned(key), eq(runs.status,"running"), eq(runs.revision,run.revision),
              eq(runs.binding,binding), lt(runs.updatedAt,sql`clock_timestamp() - interval '90 seconds'`)))
            .returning();
          if (stalled) return {review: review(stalled,[])};
        }
        return {review: review(run,[])};
      }
      if (run.revision !== revision || run.status !== "waiting_approval") throw conflict();
      if (action === "status") return {review: review(run,rows)};
      signal.throwIfAborted();
      const status = action === "cancel" ? "cancelled" : "running";
      const [saved] = await tx.update(runs).set({status, revision:revision+1, updatedAt:sql`now()`})
        .where(and(owned(key),eq(runs.revision,revision),eq(runs.status,"waiting_approval"),
          eq(runs.binding,binding),gt(runs.expiresAt,sql`clock_timestamp()`))).returning();
      if (!saved) throw conflict();
      if (status === "cancelled") return {review: review(saved,[])};
      return {run:saved, rows};
    });
    if (claim.review) return claim.review;
    const {run, rows} = claim;
    const pending = and(owned(key), eq(runs.version,version), eq(runs.revision,run.revision),
      eq(runs.status,"running"),eq(runs.binding,run.binding));
    try {
      const reply = result.safeParse(await request("/v1/workflows/resume", {
        ...payload(key,question,rows), approvedScope: run.scope,
      }, signal));
      if (!reply.success || reply.data.requestId !== runId || reply.data.scope !== run.scope ||
        reply.data.status !== "succeeded" || reply.data.receipts.some(r => r.decision === "block")) throw invalid();
      const verified = verifyKnowledgeAnswer({answer:reply.data.answer, citations:reply.data.citations},rows);
      const codes = reply.data.receipts.map(item => item.code);
      if (reply.data.steps.join(",") !== "validate,retrieve,answer,verify" ||
        codes.join(",") !== (verified.citations.length ? "READ_ONLY,QUOTE_VERIFIED" : "READ_ONLY,NO_EVIDENCE")) throw invalid();
      return await database.transaction(async tx => {
        const {binding} = await context(tx,key,question,run.sources,run.scope);
        if (binding !== run.binding) throw conflict();
        signal.throwIfAborted();
        const [done] = await tx.update(runs).set({status:"succeeded",revision:run.revision+1, updatedAt:sql`now()`})
          .where(and(pending,gt(runs.expiresAt,sql`clock_timestamp()`))).returning();
        if (!done) throw conflict();
        return { ...verified, runId, revision:done.revision, status:done.status, receipts:reply.data.receipts };
      });
    } catch (error) {
      const unknown = signal.aborted || !(error instanceof AgentChatError) || [503,504].includes(error.status);
      await database.update(runs).set({status:unknown ? "uncertain" : "failed",
        revision:run.revision+1,updatedAt:sql`now()`}).where(pending);
      throw error;
    }
  }
  return { prepare, transition };
}
