import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AgentChatError } from "./agent-chat-validation";
import { configuredAiServiceOptions, createAiServiceClient, type AiServiceOptions } from "./ai-service";

export { MAX_UPLOAD_BYTES } from "./knowledge-files";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const page = z.number().int().min(1).max(200);
const offset = z.number().int().min(0).max(1_000_000);
const chunk = z.object({
  content: z.string().min(1).max(3600).regex(/\S/).refine(value => !/[\u0000\p{Cs}]/u.test(value)),
  contentHash: hash,
  tokenEstimate: z.number().int().min(1).max(450),
  metadata: z.object({ startChar: offset, endChar: offset, page: page.optional() }).strict(),
}).strict();
const resultSchema = z.object({
  sourceType: z.enum(["text", "markdown", "pdf"]),
  contentHash: hash,
  pageCount: page.nullable(),
  chunks: z.array(chunk).min(1).max(1600),
}).strict();

export type ParsedKnowledge = z.infer<typeof resultSchema>;
export type KnowledgeUpload = { filename: string; mediaType: string; data: string };

export function createKnowledgeParser(options?: AiServiceOptions) {
  return async (upload: KnowledgeUpload, signal: AbortSignal): Promise<ParsedKnowledge> => {
    const request = createAiServiceClient(options ?? configuredAiServiceOptions());
    const response = await request<unknown>("/v1/knowledge/ingest", upload, signal);
    const parsed = resultSchema.safeParse(response);
    const invalid = () => new AgentChatError("The document parser returned invalid data.", 502);
    if (!parsed.success) throw invalid();
    const doc = parsed.data;
    const expected = /\.pdf$/i.test(upload.filename) ? "pdf" : /\.md$|\.markdown$/i.test(upload.filename) ? "markdown" : "text";
    if (doc.sourceType !== expected || (doc.pageCount !== null) !== (expected === "pdf")) throw invalid();
    let lastEnd = 0, lastPage = 0;
    for (const { content, contentHash, metadata } of doc.chunks) {
      const { startChar, endChar, page } = metadata;
      const size = Array.from(content).length;
      if (size > 1800 || endChar - startChar !== size || endChar <= lastEnd ||
        (lastEnd === 0 && startChar !== 0) || startChar < lastEnd - 180 ||
        (doc.pageCount === null ? page !== undefined : !page || page > doc.pageCount || page < lastPage) ||
        createHash("sha256").update(content).digest("hex") !== contentHash) throw invalid();
      lastEnd = endChar;
      lastPage = page ?? 0;
    }
    return doc;
  };
}

export const parseKnowledge = createKnowledgeParser();
