"use client";

import { useEffect, useState } from "react";
import { DEFAULT_AGENT_STARTERS, agentStarterSignature, type AgentStarter, type AgentStarterDetails } from "@/lib/agent-starters";
import { prepareAgentStarters } from "@/lib/agent-starters-client";

export function useAgentStarters(agentId: string, details: AgentStarterDetails, enabled = true): AgentStarter[] {
  const { name, description } = details;
  const signature = `${agentId}:${agentStarterSignature(details)}`;
  const [ready, setReady] = useState<{ signature: string; starters: AgentStarter[] } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void prepareAgentStarters(agentId, { name, description }, { signal: controller.signal }).then((starters) => {
      if (!controller.signal.aborted) setReady({ signature, starters });
    }).catch(() => { /* Unmounting or switching workspaces cancels preparation. */ });
    return () => controller.abort();
  }, [agentId, name, description, signature, enabled]);
  return enabled && ready?.signature === signature ? ready.starters : DEFAULT_AGENT_STARTERS;
}
