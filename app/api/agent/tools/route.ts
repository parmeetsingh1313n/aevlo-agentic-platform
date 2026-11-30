import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentToolsForUser, listToolCatalog, setAgentToolkit } from "@/db/tools";
import { createAgentToolsHandlers } from "@/lib/agent-tools-api";
import { getAgentToolSession, disconnectAgentToolAccount, readAgentToolConnections, ComposioError } from "@/lib/composio";
import { AgentChatError } from "@/lib/agent-chat-validation";

export const runtime = "nodejs";
export const maxDuration = 60;
const handlers = createAgentToolsHandlers({
  getSession: () => getServerSession(authOptions), get: getAgentToolsForUser, list: listToolCatalog, update: setAgentToolkit,
  configured: () => Boolean(process.env.COMPOSIO_API_KEY?.trim()),
  callbackOrigin: () => process.env.NEXTAUTH_URL,
  allowLocalCallback: process.env.NODE_ENV !== "production",
  status: async (agent, email, signal) => {
    const session = await getAgentToolSession(agent, email, signal);
    return readAgentToolConnections(session, agent.tools, signal);
  },
  connect: async (agent, email, slug, signal, callbackUrl) => {
    try {
      const session = await getAgentToolSession(agent, email, signal);
      const connection = await session.authorize(slug, { callbackUrl }, { signal });
      if (!connection.redirectUrl) throw new AgentChatError("This service did not provide an authorization link. Check its Composio authentication setup.", 502);
      return connection.redirectUrl;
    } catch (error) {
      if (error instanceof ComposioError) throw new AgentChatError(error.message, error.status);
      throw error;
    }
  },
  disconnect: async (agent, email, slug, signal) => {
    try {
      const session = await getAgentToolSession(agent, email, signal);
      return await disconnectAgentToolAccount(session, email, slug, signal);
    } catch (error) {
      if (error instanceof ComposioError) throw new AgentChatError(error.message, error.status);
      throw error;
    }
  },
});
export const GET = handlers.GET;
export const PUT = handlers.PUT;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
