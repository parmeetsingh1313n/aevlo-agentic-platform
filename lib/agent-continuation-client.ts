import { isAgentId } from "./agent-validation";
import { agentToolConnectionState } from "./agent-tool-readiness";
import type { ToolSuggestion } from "./agent-routine";
import type { ToolsSnapshot } from "./agent-tools-client";

export type AgentContinuation = { id: string; requiredTools: string[] };

/** Only the authenticated chat endpoint can arm a task; a suggestion alone cannot. */
export function parseAgentContinuation(value: unknown, suggestions?: ToolSuggestion[]): AgentContinuation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!isAgentId(item.id) || !Array.isArray(item.requiredTools) || !suggestions?.length ||
    item.requiredTools.length !== suggestions.length || new Set(item.requiredTools).size !== item.requiredTools.length ||
    item.requiredTools.some((slug) => typeof slug !== "string" || !suggestions.some((tool) => tool.slug === slug))) return null;
  return { id: item.id, requiredTools: [...item.requiredTools] as string[] };
}

export function continuationToolsReady(task: AgentContinuation, snapshot: ToolsSnapshot): boolean {
  if (snapshot.loading || snapshot.refreshing || snapshot.busy || snapshot.error || !snapshot.state.configured) return false;
  return task.requiredTools.every((slug) => {
    const matches = snapshot.state.tools.filter((tool) => tool.slug === slug);
    const tool = matches.length === 1 ? matches[0] : undefined;
    return Boolean(tool?.isActive && tool.enabled && agentToolConnectionState({ slug, connected: tool.connected, status: tool.connectionStatus }) === "ready");
  });
}
