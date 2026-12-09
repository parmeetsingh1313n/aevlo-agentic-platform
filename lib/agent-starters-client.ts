import { isAgentId } from "./agent-validation";
import {
  DEFAULT_AGENT_STARTERS, agentStarterSignature, hasAgentStarterContext, parseAgentStarters,
  type AgentStarter, type AgentStarterDetails,
} from "./agent-starters";

type StarterStorage = Pick<Storage, "getItem" | "setItem">;
type StarterOptions = { signal?: AbortSignal; fetch?: typeof fetch; storage?: StarterStorage | null };
const cacheKey = (agentId: string) => `agent-starters:v1:${agentId}`;

function browserStorage(): StarterStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

export function readCachedAgentStarters(
  agentId: string, details: AgentStarterDetails, storage: StarterStorage | null = browserStorage(),
): AgentStarter[] | null {
  if (!isAgentId(agentId)) return null;
  try {
    const raw = storage?.getItem(cacheKey(agentId));
    if (!raw) return null;
    const cached = JSON.parse(raw);
    if (cached?.expiresAt !== undefined && (!Number.isFinite(cached.expiresAt) || cached.expiresAt <= Date.now())) return null;
    return cached?.signature === agentStarterSignature(details) ? parseAgentStarters(cached.starters) : null;
  } catch { return null; }
}

/** Optional personalization must never turn a successful agent save into a failed save. */
export async function prepareAgentStarters(
  agentId: string, details: AgentStarterDetails, options: StarterOptions = {},
): Promise<AgentStarter[]> {
  options.signal?.throwIfAborted();
  if (!isAgentId(agentId)) return DEFAULT_AGENT_STARTERS;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const cached = readCachedAgentStarters(agentId, details, storage);
  if (cached) return cached;
  let starters = DEFAULT_AGENT_STARTERS;
  let temporaryFallback = hasAgentStarterContext(details);
  if (temporaryFallback) {
    try {
      const deadline = AbortSignal.timeout(35_000);
      const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
      const response = await (options.fetch ?? fetch)("/api/agent/starters", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId }), signal, cache: "no-store",
      });
      if (response.ok) {
        const result = await response.json();
        const generated = result?.source === "model" ? parseAgentStarters(result?.starters) : null;
        if (generated) { starters = generated; temporaryFallback = false; }
      }
    } catch {
      options.signal?.throwIfAborted();
    }
  }
  options.signal?.throwIfAborted();
  try {
    storage?.setItem(cacheKey(agentId), JSON.stringify({ signature: agentStarterSignature(details), starters,
      ...(temporaryFallback ? { expiresAt: Date.now() + 60_000 } : {}) }));
  } catch { /* Browser storage can be disabled or full; the suggestions remain usable. */ }
  return starters;
}
