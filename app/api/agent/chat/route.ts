import { getServerSession } from "next-auth";
import { getAgentForUser } from "@/db/agents";
import { createAgentChatHandler } from "@/lib/agent-chat-api";
import { executeAgentChat } from "@/lib/agent-sdk";
import { authOptions } from "@/lib/auth";
import { getAgentToolsForUser, listToolCatalog } from "@/db/tools";
import { adaptSessionTools, ComposioError, getAgentToolSession, readAgentToolConnections } from "@/lib/composio";
import { AgentChatError } from "@/lib/agent-chat-validation";
import { createAgentChatToolsLoader } from "@/lib/agent-chat-tools";
import { getRoutineForUser } from "@/db/routines";
import { saveAgentContinuation, getAgentContinuation, takeAgentContinuation, discardAgentContinuation, revokeAgentContinuations } from "@/db/agent-continuations";
import { reserveAgentChatTurn, finishAgentChatTurn, failAgentChatTurn, updateAgentChatContext } from "@/db/agent-chat-history";

async function providerRequest<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof ComposioError) throw new AgentChatError(error.message, error.status);
    throw error;
  }
}

const loadChatTools = createAgentChatToolsLoader({
  get: getAgentToolsForUser,
  list: listToolCatalog,
  configured: () => Boolean(process.env.COMPOSIO_API_KEY?.trim()),
  session: (agent, email, signal) => providerRequest(() => getAgentToolSession(agent, email, signal)),
  status: (session, selected, signal) => providerRequest(() => readAgentToolConnections(session, selected, signal)),
  adapt: (session, signal) => providerRequest(() => adaptSessionTools(session, signal)),
});

export const runtime = "nodejs";
export const maxDuration = 180;
export const POST = createAgentChatHandler({
  getSession: () => getServerSession(authOptions),
  get: getAgentForUser,
  execute: executeAgentChat,
  getCatalog: listToolCatalog,
  getTools: loadChatTools,
  // Edit targets come from the owner's database, never from model-authored text.
  getRoutine: getRoutineForUser,
  saveContinuation: saveAgentContinuation,
  getContinuation: getAgentContinuation,
  takeContinuation: takeAgentContinuation,
  discardContinuation: discardAgentContinuation,
  revokeContinuations: revokeAgentContinuations,
  reserveHistory: reserveAgentChatTurn,
  finishHistory: finishAgentChatTurn,
  failHistory: failAgentChatTurn,
  updateHistory: updateAgentChatContext,
});
