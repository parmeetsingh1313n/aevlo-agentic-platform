import "server-only";
import { z } from "zod";
import { AgentChatError } from "./agent-chat-validation";
import { configuredAiServiceOptions, createAiServiceClient } from "./ai-service";

const vector = z.array(z.number().finite().min(-1).max(1)).length(512).refine(row => row.some(n => n !== 0));

export async function embedKnowledge(texts: string[], signal: AbortSignal) {
  return embed(texts,signal,false);
}

export async function embedLocalKnowledge(texts: string[], signal: AbortSignal) {
  try {
    return await embed(texts,signal,true);
  } catch (error) {
    if (signal.aborted || !(error instanceof AgentChatError) || ![502,503,504].includes(error.status)) throw error;
    // A missing local model should not block text ingestion or keyword search.
    return undefined;
  }
}

export function configuredKnowledgeEmbedding() {
  if (process.env.KNOWLEDGE_VECTOR_SEARCH === "1") return embedKnowledge;
  return process.env.KNOWLEDGE_LOCAL_SEARCH === "1" ? embedLocalKnowledge : undefined;
}

async function embed(texts: string[], signal: AbortSignal, local: boolean) {
  const client = createAiServiceClient(configuredAiServiceOptions());
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += 32) {
    const batch = texts.slice(start, start + 32);
    const response = await client<unknown>(local ? "/v1/knowledge/local-embed" : "/v1/knowledge/embed", { texts: batch }, signal);
    const shape = local ? z.array(z.number().finite().min(-1).max(1)).length(384).refine(row => row.some(n => n !== 0)) : vector;
    const parsed = z.object({ model: z.literal(local ? "multilingual-minilm-v1" : "text-embedding-3-small"), vectors: z.array(shape).length(batch.length) })
      .strict().safeParse(response);
    if (!parsed.success) throw new AgentChatError("Invalid embedding batch.", 502);
    vectors.push(...parsed.data.vectors);
  }
  return vectors;
}
