"use client";

import { useEffect, useState } from "react";
import { agentStarterSignature, type AgentStarter, type AgentStarterDetails } from "@/lib/agent-starters";
import { clearAgentStarters, prepareAgentStarters } from "@/lib/agent-starters-client";

export function useAgentStarters(agentId: string, details: AgentStarterDetails, enabled: boolean, started: boolean) {
  const { name, description } = details;
  const [attempt, setAttempt] = useState(0);
  const signature = enabled ? `${agentId}:${attempt}:${agentStarterSignature(details)}` : "";
  const [result, setResult] = useState<{ signature: string; starters: AgentStarter[] | null } | null>(null);
  if (result && result.signature !== signature) setResult(null);

  useEffect(() => {
    if (started) { clearAgentStarters(agentId); return; }
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Strict Mode may immediately unmount this instance. Wait until after cleanup.
    queueMicrotask(() => {
      if (signal.aborted) return;
      void prepareAgentStarters(agentId, { name, description }, { signal }).then(starters => {
        if (!signal.aborted) setResult({ signature, starters });
      }).catch(() => {
        if (!signal.aborted) setResult({ signature, starters: null });
      });
    });
    return () => controller.abort();
  }, [agentId, name, description, signature, enabled, started]);

  const current = result?.signature === signature ? result : null;
  return {
    starters: current?.starters ?? [],
    loading: enabled && !current,
    failed: enabled && current?.starters === null,
    retry: () => setAttempt(previous => previous + 1),
  };
}
