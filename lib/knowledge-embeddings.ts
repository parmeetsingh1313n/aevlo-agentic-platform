import "server-only";
import { z } from "zod";
import { AgentChatError } from "./agent-chat-validation";
import { configuredAiServiceOptions, createAiServiceClient } from "./ai-service";

const vector = z.array(z.number().finite().min(-1).max(1)).length(512).refine(row => row.some(n => n !== 0));

export async function embedKnowledge(texts: string[], signal: AbortSignal) {
  const client = createAiServiceClient(configuredAiServiceOptions());
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += 32) {
    const batch = texts.slice(start, start + 32);
    const response = await client<unknown>("/v1/knowledge/embed", { texts: batch }, signal);
    const parsed = z.object({ model: z.literal("text-embedding-3-small"), vectors: z.array(vector).length(batch.length) })
      .strict().safeParse(response);
    if (!parsed.success) throw new AgentChatError("Invalid embedding batch.", 502);
    vectors.push(...parsed.data.vectors);
  }
  return vectors;
}
