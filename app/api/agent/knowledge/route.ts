import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { parseKnowledge } from "@/lib/knowledge-parser";
import { configuredKnowledgeEmbedding } from "@/lib/knowledge-embeddings";
import { deleteKnowledgeDocument, ingestKnowledgeDocument, listKnowledgeDocuments, searchKnowledge } from "@/db/agent-knowledge";
import { createKnowledgeHandlers } from "@/lib/agent-knowledge-api";
import { createKnowledgeWorkflow } from "@/lib/agent-workflow";

export const runtime = "nodejs";
export const maxDuration = 300;
const handlers = createKnowledgeHandlers({
  getSession: () => getServerSession(authOptions),
  workflow: process.env.KNOWLEDGE_WORKFLOW_REVIEW === "1" ? createKnowledgeWorkflow() : undefined,
  owns: async (email, agentId) => Boolean(await getAgentForUser(email, agentId)),
  embed: configuredKnowledgeEmbedding(),
  parse: parseKnowledge, list: listKnowledgeDocuments, ingest: ingestKnowledgeDocument,
  search: searchKnowledge, remove: deleteKnowledgeDocument,
});
export const GET = handlers.GET;
export const PATCH = handlers.PATCH;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
