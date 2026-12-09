import { readAgentConfigResponse, type SavedAgentConfig } from "./agent-config-state";
import { isAgentId, MAX_AGENT_NAME_LENGTH } from "./agent-validation";

export type RenameAgentProfile = SavedAgentConfig & { agentId: string };

function checkId(agentId: string) {
  if (!isAgentId(agentId)) throw new Error("Choose a valid agent.");
}

async function responseBody(response: Response, fallback: string): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body && typeof body === "object" && "error" in body ? body.error : null;
    throw new Error(typeof error === "string" ? error : fallback);
  }
  return body;
}

export async function loadAgentForRename(agentId: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<RenameAgentProfile> {
  checkId(agentId);
  const message = "Couldn’t load the agent’s saved details. Try again.";
  const response = await fetcher(`/api/agent?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store", signal });
  const saved = readAgentConfigResponse(await responseBody(response, message), agentId);
  if (!saved) throw new Error(message);
  return saved;
}

export async function renameAgent(saved: RenameAgentProfile, value: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<RenameAgentProfile> {
  checkId(saved.agentId);
  const name = value.trim();
  if (!name || name.length > MAX_AGENT_NAME_LENGTH) throw new Error("Use an agent name between 1 and 80 characters.");
  const message = "Couldn’t rename this agent. Your name is still here; try again.";
  const response = await fetcher("/api/agent", { method: "PUT", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId: saved.agentId, name, description: saved.description, agentImage: saved.agentImage,
      expectedVersion: saved.version, expected: { name: saved.name, description: saved.description, agentImage: saved.agentImage } }) });
  const body = await responseBody(response, message);
  const result = readAgentConfigResponse(body && typeof body === "object" && "agent" in body ? body.agent : null, saved.agentId);
  if (!result) throw new Error(message);
  return result;
}

export async function removeAgent(agentId: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<void> {
  checkId(agentId);
  const response = await fetcher("/api/agent", { method: "DELETE", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId }) });
  const body = await responseBody(response, "Couldn’t delete this agent. Try again.");
  if (!body || typeof body !== "object" || !("deleted" in body) || body.deleted !== true || !("agentId" in body) || body.agentId !== agentId) {
    throw new Error("Couldn’t confirm this agent’s deletion. Refresh the workspace before trying again.");
  }
}
