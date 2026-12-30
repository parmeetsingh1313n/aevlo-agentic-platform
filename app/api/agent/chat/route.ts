import { getServerSession } from "next-auth";
import { getAgentForUser } from "@/db/agents";
import { createAgentChatHandler } from "@/lib/agent-chat-api";
import { createChatKnowledge } from "@/lib/chat-knowledge";
import { executeAgentChat } from "@/lib/agent-sdk";
import { authOptions } from "@/lib/auth";
import { getAgentToolsForUser, listToolCatalog } from "@/db/tools";
import { adaptSessionTools, ComposioError, getAgentToolSession, readAgentToolConnections } from "@/lib/composio";
import { AgentChatError } from "@/lib/agent-chat-validation";
import { createAgentChatToolsLoader } from "@/lib/agent-chat-tools";
import { getRoutineForUser } from "@/db/routines";
import { saveAgentContinuation, getAgentContinuation, takeAgentContinuation, discardAgentContinuation, revokeAgentContinuations } from "@/db/agent-continuations";
import { reserveAgentChatTurn, finishAgentChatTurn, failAgentChatTurn, cancelAgentChatTurn, updateAgentChatContext, getAgentExecutionChoice, getAgentActiveExecution, recordAgentChatExecution } from "@/db/agent-chat-history";
import { assessAgentTask } from "@/lib/agent-task-assessment";
import { readAgentMemory } from "@/db/agent-memories";
import { loadAgentChatMemory } from "@/lib/agent-chat-memory";
import { loadCheckpointContext } from "@/lib/chat-checkpoints";
import { scheduleCheckpoint } from "./checkpoint";
import { browserProviderConfigured, getBrowserSession, closeBrowserSession } from "@/lib/browser-runtime";
import { loadBrowserTools } from "@/lib/browser-tools";
import type { BrowserProvider } from "@/lib/browser-types";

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
// Vercel Hobby functions are limited to 300 seconds.
export const maxDuration = 300;
export const POST = createAgentChatHandler({
  answerFromKnowledge: createChatKnowledge(),
  getSession: () => getServerSession(authOptions),
  get: getAgentForUser,
  execute: executeAgentChat,
  getCatalog: listToolCatalog,
  getTools: loadChatTools,
  assessTask: assessAgentTask,
  loadProfile: readAgentMemory,
  loadMemory: loadAgentChatMemory,
  loadCheckpoint: loadCheckpointContext,
  getExecutionChoice: getAgentExecutionChoice,
  getActiveExecution: getAgentActiveExecution,
  browserConfigured: browserProviderConfigured,
  getBrowserSession,
  closeBrowserSession,
  getBrowserTools: async (email, agentId, mode, signal, memory, expectedSessionId, timezone) => {
    if (mode !== "automatic") return loadBrowserTools(email, agentId, { provider: mode, signal, memory, expectedSessionId, timezone });
    const providers: BrowserProvider[] = ["playwright", "steel"];
    const results = await Promise.all(providers.filter(browserProviderConfigured).map(async provider => {
      const tools = await loadBrowserTools(email, agentId, { provider, signal, memory, timezone });
      return tools.map(tool => tool.type === "function" ? { ...tool,
        name: provider === "playwright" ? "local_browser_task" : "cloud_browser_task",
        description: `${provider === "playwright" ? "Local Playwright on the app server" : "Cloud Steel"}: ${tool.description}`,
      } : tool);
    }));
    return results.flat();
  },
  // Edit targets come from the owner's database, never from model-authored text.
  getRoutine: getRoutineForUser,
  saveContinuation: saveAgentContinuation,
  getContinuation: getAgentContinuation,
  takeContinuation: takeAgentContinuation,
  discardContinuation: discardAgentContinuation,
  revokeContinuations: revokeAgentContinuations,
  reserveHistory: reserveAgentChatTurn,
  recordExecution: recordAgentChatExecution,
  finishHistory: (email, agentId, requestId, reply, now, database, continuation) =>
    finishAgentChatTurn(email, agentId, requestId, reply, now, database, continuation, head => scheduleCheckpoint(email, agentId, head)),
  failHistory: failAgentChatTurn,
  cancelHistory: cancelAgentChatTurn,
  updateHistory: updateAgentChatContext,
});
