import "server-only";

export type AgentModelConfig = { model: string; baseURL: string; api: "responses" };

export const DEFAULT_AGENT_MODEL = "gpt-6.3-astra";
export const DEFAULT_AGENT_BASE_URL = "https://sub.omniai.cc/v1";

/** Vision overrides accept a base URL or a full Responses endpoint. */
export function normalizeResponsesBaseURL(value: string): string {
  const invalid = new Error("Expected an HTTP(S) Responses base URL without credentials, query or fragment.");
  if (!URL.canParse(value)) throw invalid;
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) throw invalid;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/responses$/i, "").replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(path)) throw invalid;
  return url.origin + path;
}

/** The agent always uses Omni Responses, including on retries and tool follow-ups. */
export function getAgentModelConfig(): AgentModelConfig {
  if (process.env.AGENT_MODEL_API?.trim() && process.env.AGENT_MODEL_API.trim() !== "responses") {
    throw new Error("AGENT_MODEL_API must be responses.");
  }
  return { model: DEFAULT_AGENT_MODEL, baseURL: DEFAULT_AGENT_BASE_URL, api: "responses" };
}

/** Keep secrets out of config objects and bind each key to its own exact endpoint. */
export function getAgentApiKey(config: AgentModelConfig): string | undefined {
  if (config.baseURL === DEFAULT_AGENT_BASE_URL) return process.env.OMNI_API_KEY?.trim() || undefined;
  return undefined;
}
