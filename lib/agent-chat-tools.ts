import "server-only";
import type { Tool } from "@openai/agents";
import type { AgentToolConfiguration, ComposioSession, ToolExecutionPolicy } from "./composio";
import type { ToolCatalogItem } from "./tool-catalog";
import { AgentChatError } from "./agent-chat-validation";
import { resolveAgentToolReadiness, type AgentToolConnection, type AgentToolReadiness } from "./agent-tool-readiness";

export type AgentChatTools = { tools: Tool[]; readiness: AgentToolReadiness[] };
type Dependencies = {
  get: (email: string, agentId: string) => Promise<AgentToolConfiguration | null>;
  list: () => Promise<ToolCatalogItem[]>;
  configured: () => boolean;
  session: (agent: AgentToolConfiguration, email: string, signal: AbortSignal) => Promise<ComposioSession>;
  status: (session: ComposioSession, selected: string[], signal: AbortSignal) => Promise<AgentToolConnection[]>;
  adapt: (session: ComposioSession, signal: AbortSignal, policy?: ToolExecutionPolicy) => Promise<Tool[]>;
};

/** Read saved selection and current provider consent for every new chat request. */
export function createAgentChatToolsLoader(deps: Dependencies) {
  return async (email: string, agentId: string, signal: AbortSignal, policy?: ToolExecutionPolicy): Promise<AgentChatTools> => {
    const agent = await deps.get(email, agentId);
    if (!agent) throw new AgentChatError("This agent is unavailable.", 404);
    const catalog = await deps.list();
    const unavailable = () => ({ tools: [], readiness: resolveAgentToolReadiness(catalog, agent.tools, null) });
    if (!agent.tools.length || !deps.configured() ||
      agent.tools.some((slug) => !catalog.some((tool) => tool.slug === slug && tool.isActive))) return unavailable();
    try {
      const session = await deps.session(agent, email, signal);
      const states = await deps.status(session, agent.tools, signal);
      const readiness = resolveAgentToolReadiness(catalog, agent.tools, states);
      const tools = readiness.some((tool) => tool.connection === "ready") ? await deps.adapt(session, signal, policy) : [];
      // Session discovery can outlive a selection change in another tab.
      // Never let that older policy become this request's executable access.
      const current = await deps.get(email, agentId);
      if (!current) throw new AgentChatError("This agent is unavailable.", 404);
      if (current.composioSessionId !== session.sessionId || current.tools.length !== agent.tools.length ||
        agent.tools.some((slug) => !current.tools.includes(slug))) {
        throw new AgentChatError("Your tool selection changed. Refresh the Tools tab before continuing.", 409);
      }
      if (signal.aborted) throw new AgentChatError("The tool request was stopped.", 499);
      return { tools, readiness };
    } catch (error) {
      if (signal.aborted) throw new AgentChatError("The tool request was stopped.", 499);
      // Plain chat and drafts remain usable during a provider outage. An outage
      // is unavailable status, never a reason to request fresh account consent.
      if (error instanceof AgentChatError && [429, 502, 503, 504].includes(error.status)) return unavailable();
      throw error;
    }
  };
}
