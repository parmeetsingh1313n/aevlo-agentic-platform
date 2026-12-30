import { isAgentId } from "./agent-validation";
import {
  agentStarterSignature, parseAgentStarters, parseGeneratedStarters, starterLoadError,
  type AgentStarter, type AgentStarterDetails,
} from "./agent-starters";

type StarterStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type StarterOptions = { signal?: AbortSignal; fetch?: typeof fetch; storage?: StarterStorage | null };
const cacheKey = (agentId: string) => `agent-starters:v2:${agentId}`;
const legacyKey = (agentId: string) => `agent-starters:v1:${agentId}`;
// Preserve the creation handoff during client navigation if storage is disabled.
const memory = new Map<string, string>();

function browserStorage(): StarterStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

export function clearAgentStarters(agentId: string, storage: StarterStorage | null = browserStorage()) {
  if (!isAgentId(agentId)) return;
  memory.delete(agentId);
  try {
    storage?.removeItem(cacheKey(agentId));
    storage?.removeItem(legacyKey(agentId));
  } catch { /* Storage may be disabled by the browser. */ }
}

export function cacheAgentStarters(
  agentId: string, details: AgentStarterDetails, value: unknown, storage: StarterStorage | null = browserStorage(),
): AgentStarter[] | null {
  const starters = parseAgentStarters(value);
  if (!isAgentId(agentId) || !starters) return null;
  const entry = JSON.stringify({ signature: agentStarterSignature(details), starters });
  clearAgentStarters(agentId, storage);
  try {
    if (storage) storage.setItem(cacheKey(agentId), entry);
    else if (typeof window !== "undefined") memory.set(agentId, entry);
  } catch {
    if (typeof window !== "undefined") memory.set(agentId, entry);
  }
  return starters;
}

export function readCachedAgentStarters(
  agentId: string, details: AgentStarterDetails, storage: StarterStorage | null = browserStorage(),
): AgentStarter[] | null {
  if (!isAgentId(agentId)) return null;
  // Version 1 can contain generic suggestions even when details match.
  try { storage?.removeItem(legacyKey(agentId)); } catch { /* Memory remains usable. */ }
  try {
    const raw = memory.get(agentId) ?? storage?.getItem(cacheKey(agentId));
    if (!raw) return null;
    const cached = JSON.parse(raw);
    const valid = cached?.signature === agentStarterSignature(details) && parseAgentStarters(cached.starters);
    if (valid) return valid;
  } catch { /* Discard malformed entries. */ }
  clearAgentStarters(agentId, storage);
  return null;
}

/** Only existing agents without a matching local batch need another generation. */
export async function prepareAgentStarters(
  agentId: string, details: AgentStarterDetails, options: StarterOptions = {},
): Promise<AgentStarter[]> {
  options.signal?.throwIfAborted();
  if (!isAgentId(agentId)) throw new Error(starterLoadError);
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const cached = readCachedAgentStarters(agentId, details, storage);
  if (cached) return cached;
  const deadline = AbortSignal.timeout(35_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const response = await (options.fetch ?? fetch)("/api/agent/starters", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId }), signal, cache: "no-store",
  });
  const result = response.ok ? parseGeneratedStarters(await response.json()) : null;
  signal.throwIfAborted();
  const starters = result && cacheAgentStarters(agentId, details, result, storage);
  if (!starters) throw new Error(starterLoadError);
  return starters;
}
