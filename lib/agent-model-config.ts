import "server-only";

export type AgentModelConfig = { model: string; baseURL: string; api: "responses" | "chat_completions" };

export const DEFAULT_AGENT_MODEL = "gpt-6.1-sol";
export const DEFAULT_AGENT_BASE_URL = "https://freegg.app/v1";

/** Read server configuration at request time; keys remain in their existing private fields. */
export function getAgentModelConfig(): AgentModelConfig {
  const api = process.env.AGENT_MODEL_API?.trim() || "responses";
  if (api !== "responses" && api !== "chat_completions") {
    throw new Error("AGENT_MODEL_API must be responses or chat_completions.");
  }
  const configuredURL = process.env.AGENT_BASE_URL?.trim() || DEFAULT_AGENT_BASE_URL;
  // Accept the endpoint copied from a provider's curl example as well as its base URL.
  const baseURL = configuredURL.replace(/\/(?:responses|chat\/completions)\/?$/, "").replace(/\/$/, "");
  const url = new URL(baseURL);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("AGENT_BASE_URL must be an HTTP(S) API base URL without credentials or query parameters.");
  }
  return { model: process.env.AGENT_MODEL?.trim() || DEFAULT_AGENT_MODEL, baseURL, api };
}
