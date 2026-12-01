import type { ToolCatalogItem } from "./tool-catalog";

export type AgentToolConnection = { slug: string; connected: boolean; status: string };
export type AgentToolReadiness = {
  slug: string;
  enabled: boolean;
  connection: "ready" | "not_connected" | "unavailable" | "not_enabled";
};

const disconnected = new Set(["NOT_CONNECTED", "INITIATED", "INITIALIZING", "INACTIVE", "EXPIRED", "FAILED", "REVOKED"]);

export function agentToolConnectionState(state?: AgentToolConnection): "ready" | "not_connected" | "unavailable" {
  if (state?.connected === true && ["ACTIVE", "NO_AUTH"].includes(state.status)) return "ready";
  if (state?.connected === false && disconnected.has(state.status)) return "not_connected";
  return "unavailable";
}

/** Missing, duplicate, or contradictory provider states never establish consent. */
export function resolveAgentToolReadiness(
  catalog: ToolCatalogItem[], selected: string[], states: AgentToolConnection[] | null,
): AgentToolReadiness[] {
  return catalog.filter((tool) => tool.isActive).map(({ slug }) => {
    if (!selected.includes(slug)) return { slug, enabled: false, connection: "not_enabled" };
    const matches = states?.filter((state) => state.slug === slug) ?? [];
    const state = matches.length === 1 ? matches[0] : undefined;
    const connection = agentToolConnectionState(state);
    return { slug, enabled: true, connection };
  });
}
