import type { AgentToolReadiness } from "./agent-tool-readiness";
import { parseAgentReply, type AgentReply } from "./agent-response";
import type { ToolCatalogItem } from "./tool-catalog";

function integrationName(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, "");
}

/** Only a complete request for one catalog integration bypasses the model. */
export function explicitConnectionReply(
  content: string,
  catalog: ToolCatalogItem[],
  readiness?: AgentToolReadiness[],
): AgentReply | null {
  // Keep task clauses, quoted source text, and multiple sentences in ordinary
  // chat. A request here only presents controls; it never changes access.
  const request = content.trim().toLowerCase().replace(/[ \t]+/g, " ");
  const match = request.match(/^(?:please )?(?:(?:can|could|would) you |i want to |i(?:'d| would) like to |i need to |help me )?(?:please )?(?:connect|link|authorize) (?:me )?(?:to )?(?:my )?([a-z][a-z0-9 _-]*?)(?: account| integration)?(?: please)?[.!?]?$/);
  if (!match) return null;
  const target = integrationName(match[1]);
  const matches = catalog.filter((tool) => tool.isActive &&
    [integrationName(tool.name), integrationName(tool.slug)].includes(target));
  if (matches.length !== 1) return null;
  const tool = matches[0];
  const states = readiness?.filter((state) => state.slug === tool.slug) ?? [];
  const state = states.length === 1 ? states[0] : undefined;
  if (state?.enabled && state.connection === "ready") {
    return { response: `${tool.name} is already enabled and ready to use for this agent.` };
  }

  let response: string;
  let reason: string;
  if (state?.enabled === false && state.connection === "not_enabled") {
    response = `Enable ${tool.name} for this agent using the card below.`;
    reason = `Enable ${tool.name} for this agent. The card will check whether your account also needs authorization.`;
  } else if (state?.enabled && state.connection === "not_connected") {
    response = `Connect ${tool.name} using the card below. Account authorization starts only when you choose Connect.`;
    reason = `${tool.name} is enabled for this agent and currently needs account authorization.`;
  } else {
    response = `${tool.name}'s current connection status could not be verified. Use the card below to refresh its status or choose Connect to authorize your account.`;
    reason = `Current access to ${tool.name} could not be confirmed. Refresh to check its status, or choose Connect to start account authorization.`;
  }
  return parseAgentReply(JSON.stringify({ response, suggestedTools: [{ slug: tool.slug, reason }] }), catalog);
}
