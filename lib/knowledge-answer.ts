import "server-only";
import { z } from "zod";
import { configuredAiServiceOptions, createAiServiceClient } from "./ai-service";
import { AgentChatError } from "./agent-chat-validation";
import type { searchKnowledge } from "@/db/agent-knowledge";

const schema = z.object({
  answer: z.string().trim().max(3000),
  citations: z.array(z.object({ index: z.number().int().nonnegative(), quote: z.string().min(1).max(400).regex(/\S/) }).strict()).max(8),
}).strict();

export async function answerKnowledge(question: string, rows: Awaited<ReturnType<typeof searchKnowledge>>, signal: AbortSignal) {
  if (!rows.length) return { answer: "", citations: [] };
  const request = createAiServiceClient(configuredAiServiceOptions());
  return verifyKnowledgeAnswer(await request("/v1/knowledge/answer", {
    question, passages: rows.map(row => row.content),
  }, signal), rows);
}

export function verifyKnowledgeAnswer(raw: unknown, rows: Awaited<ReturnType<typeof searchKnowledge>>) {
  const result = schema.safeParse(raw);
  const invalid = () => new AgentChatError("Could not verify the sources.", 502);
  if (!result.success || Boolean(result.data.answer) !== Boolean(result.data.citations.length)) throw invalid();
  const seen = new Set<number>();
  const citations = result.data.citations.map(({ index, quote }) => {
    const source = rows[index];
    if (!source || seen.has(index) || !source.content.includes(quote)) throw invalid();
    seen.add(index);
    const startChar = source.metadata.startChar + Array.from(source.content.slice(0, source.content.indexOf(quote))).length;
    return { documentId: source.documentId, title: source.title, page: source.metadata.page,
      chunkIndex: source.chunkIndex, quote, startChar, endChar: startChar + Array.from(quote).length };
  });
  return { answer: result.data.answer, citations };
}
