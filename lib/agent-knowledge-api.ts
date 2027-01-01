import type { Session } from "next-auth";
import { z } from "zod";
import type { deleteKnowledgeDocument, ingestKnowledgeDocument, listKnowledgeDocuments, searchKnowledge } from "@/db/agent-knowledge";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import { isAgentId } from "./agent-validation";
import { answerKnowledge } from "./knowledge-answer";
import type { createKnowledgeWorkflow } from "./agent-workflow";
import { knowledgeMetadata, knowledgeTitle } from "./knowledge-ingestion";
import { knowledgeMediaTypes, MAX_DOCUMENT_QUESTION } from "./knowledge-files";
import { documentOverview } from "./knowledge-query";
import { MAX_UPLOAD_BYTES, type parseKnowledge, type KnowledgeUpload } from "./knowledge-parser";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  owns: (email: string, id: string) => Promise<boolean>;
  parse: typeof parseKnowledge;
  embed?: (texts: string[], signal: AbortSignal) => Promise<number[][] | undefined>;
  list: typeof listKnowledgeDocuments;
  ingest: typeof ingestKnowledgeDocument;
  search: typeof searchKnowledge;
  remove: typeof deleteKnowledgeDocument;
  answer?: typeof answerKnowledge;
  workflow?: ReturnType<typeof createKnowledgeWorkflow>;
};
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
const id = z.string().uuid().toLowerCase();
const inline = z.object({
  agentId: id, title: z.string(), content: z.string().min(1).regex(/\S/).refine(s => !/\p{Cs}/u.test(s)),
  sourceType: z.enum(["text", "markdown"]),
  metadata: z.object({ language: z.string().optional(), sourceName: z.string().optional() }).strict().optional(),
}).strict();
const deletion = z.object({ agentId: id, documentId: id }).strict();
const question = z.string().trim().min(1).max(MAX_DOCUMENT_QUESTION).refine(s => !/[\p{Cs}\u0000]/u.test(s));
const ask = z.union([
  z.strictObject({ agentId: id, question, runId: id.optional() }),
  z.strictObject({ agentId: id, question, runId: id, revision: z.number().int().nonnegative(),
    action: z.enum(["approve", "cancel", "status"]) }),
]);

function agentIdFrom(request: Request) {
  const values = new URL(request.url).searchParams.getAll("agentId");
  return values.length === 1 && isAgentId(values[0]) ? values[0].toLowerCase() : null;
}

async function fileData(request: Request) {
  if (!request.body) throw new AgentChatError("Missing file", 400);
  if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES) throw new AgentChatError("Too large", 413);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_UPLOAD_BYTES) {
        await reader.cancel();
        throw new AgentChatError("Too large", 413);
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!size) throw new AgentChatError("Empty file", 400);
  return Buffer.concat(parts).toString("base64");
}

export function createKnowledgeHandlers(store: Dependencies) {
  async function handle(request: Request, method: "GET" | "POST" | "DELETE" | "PATCH") {
    try {
      const email = (await store.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return fail("Sign in to use agent knowledge.", 401);
      if (method !== "GET" && request.headers.get("sec-fetch-site") === "cross-site") return fail("Use the workspace to manage knowledge.", 403);
      const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (method === "GET") {
        const agentId = agentIdFrom(request);
        if (!agentId) return fail("Choose a valid agent.", 400);
        const query = new URL(request.url).searchParams.get("q")?.trim();
        if (query && (query.length > MAX_DOCUMENT_QUESTION || query.includes("\0"))) return fail("Check your search terms.", 400);
        if (!query) return Response.json(await store.list(email, agentId), { headers });
        if (!await store.owns(email, agentId)) return fail("This agent is unavailable.", 404);
        const vector = documentOverview(query) ? undefined : (await store.embed?.([query], request.signal))?.[0];
        return Response.json(await store.search(email, agentId, query, 8, undefined, vector), { headers });
      }
      if (method === "PATCH") {
        if (mediaType !== "application/json") return fail("Send a JSON request.", 415);
        const body = ask.safeParse(await readAgentChatBody(request));
        if (!body.success) return fail("Check the question.", 400);
        const { agentId, question } = body.data;
        if (!await store.owns(email, agentId)) return fail("This agent is unavailable.", 404);
        if ("action" in body.data) {
          if (!store.workflow) return fail("Review is unavailable. Ask again.", 409);
          return Response.json(await store.workflow.transition(email, body.data, request.signal), { headers });
        }
        const vector = documentOverview(question) ? undefined : (await store.embed?.([question], request.signal))?.[0];
        const results = await store.search(email, agentId, question, 8, undefined, vector);
        if (store.workflow && results.length) {
          return Response.json(await store.workflow.prepare(email, body.data, results, request.signal), { headers });
        }
        const answer = await (store.answer ?? answerKnowledge)(question, results, request.signal);
        if (answer.citations.length) {
          const current = await store.list(email, agentId);
          if (answer.citations.some(c => !current.some(doc => doc.documentId === c.documentId && doc.status === "ready"))) {
            return fail("Sources changed. Ask again.", 409);
          }
        }
        return Response.json(answer, { headers });
      }
      if (method === "DELETE") {
        if (mediaType !== "application/json") return fail("Send a JSON request.", 415);
        const body = deletion.safeParse(await readAgentChatBody(request));
        if (!body.success) return fail("Choose a valid document.", 400);
        return Response.json({ deleted: true, ...await store.remove(email, body.data.agentId, body.data.documentId) }, { headers });
      }

      let agentId: string, title: string, upload: KnowledgeUpload;
      let metadata: ReturnType<typeof knowledgeMetadata> = {};
      if (mediaType === "application/json") {
        const parsed = inline.safeParse(await readAgentChatBody(request));
        if (!parsed.success) return fail("Check the document details.", 400);
        const input = parsed.data;
        agentId = input.agentId;
        try {
          title = knowledgeTitle(input.title);
          metadata = knowledgeMetadata(input.metadata);
        } catch { return fail("Check the document details.", 400); }
        const md = input.sourceType === "markdown";
        upload = { filename: md ? "document.md" : "document.txt", mediaType: md ? "text/markdown" : "text/plain",
          data: Buffer.from(input.content).toString("base64") };
      } else {
        const target = agentIdFrom(request);
        if (!target) return fail("Choose a valid agent.", 400);
        agentId = target;
        if (!mediaType || !Array.from(knowledgeMediaTypes.values()).includes(mediaType)) return fail("Choose a supported document or image.", 415);
        try { title = knowledgeTitle(decodeURIComponent(request.headers.get("x-file-name") ?? "")); }
        catch { return fail("Check the filename.", 400); }
        metadata = { sourceName: title };
        upload = { filename: title, mediaType, data: "" };
      }
      if (!await store.owns(email, agentId)) return fail("This agent is unavailable.", 404);
      if (!upload.data) upload.data = await fileData(request);
      const parsed = await store.parse(upload, request.signal);
      if (request.signal.aborted) return fail("Upload stopped.", 499);
      if (parsed.pageCount !== null) metadata.pageCount = parsed.pageCount;
      const vectors = await store.embed?.(parsed.chunks.map(chunk => chunk.content), request.signal);
      if (request.signal.aborted) return fail("Upload stopped.", 499);
      const saved = await store.ingest(email, agentId, { ...parsed, title, metadata, vectors });
      return Response.json(saved, { status: saved.created ? 201 : 200, headers });
    } catch (error) {
      if (error instanceof AgentChatError) {
        if (method === "PATCH") {
          if (error.status === 409) return fail("This review changed or expired. Ask again.", 409);
          if (error.status === 422) return fail("Check your question and sources for sensitive data or instructions.", 422);
          if (error.status === 404) return fail("This review is unavailable.", 404);
          return fail("Could not verify the answer. Ask again.", error.status);
        }
        if (error.status === 413) return fail("The document exceeds the upload limit.", 413);
        if (error.status === 422 && request.headers.get("content-type")?.startsWith("image/")) {
          return fail("Could not read the image. Use a clear photo of text and check that OCR is available.", 422);
        }
        if (error.status === 422) return fail("Check the document for sensitive instructions, unreadable text, PDF encryption or the 200-page limit.", 422);
        return fail("Could not process this document.", error.status);
      }
      if (error && typeof error === "object" && "status" in error && error.status === 404) return fail("This agent or document is unavailable.", 404);
      return fail("Could not access agent knowledge.", 503);
    }
  }
  return { GET: (r: Request) => handle(r, "GET"), POST: (r: Request) => handle(r, "POST"),
    PATCH: (r: Request) => handle(r, "PATCH"), DELETE: (r: Request) => handle(r, "DELETE") };
}
