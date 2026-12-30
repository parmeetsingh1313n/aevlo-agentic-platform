import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { parseKnowledge } from "@/lib/knowledge-parser";
import { embedKnowledge } from "@/lib/knowledge-embeddings";
import { deleteKnowledgeDocument, ingestKnowledgeDocument, listKnowledgeDocuments, searchKnowledge } from "@/db/agent-knowledge";
import { createKnowledgeHandlers } from "@/lib/agent-knowledge-api";

export const runtime = "nodejs";
export const maxDuration = 300;
const handlers = createKnowledgeHandlers({
  getSession: () => getServerSession(authOptions),
  owns: async (email, agentId) => Boolean(await getAgentForUser(email, agentId)),
  embed: process.env.KNOWLEDGE_VECTOR_SEARCH === "1" ? embedKnowledge : undefined,
  parse: parseKnowledge, list: listKnowledgeDocuments, ingest: ingestKnowledgeDocument,
  search: searchKnowledge, remove: deleteKnowledgeDocument,
});
export const GET = handlers.GET;
export const PATCH = handlers.PATCH;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
