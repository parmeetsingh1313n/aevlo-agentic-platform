import "server-only";

import { AgentChatError } from "./agent-chat-validation";

export type AiServiceOptions = {
  url?: string;
  token?: string;
  fetch?: typeof fetch;
};

export function configuredAiServiceOptions(): AiServiceOptions {
  return {
    url: process.env.AI_SERVICE_URL,
    token: process.env.AEVLO_AI_TOKEN,
  };
}

function trustedServiceUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    return url;
  } catch { return null; }
}

const timeouts = { "/v1/assessments": 300_000, "/v1/monitor/evaluate": 60_000,
  "/v1/knowledge/ingest": 90_000, "/v1/knowledge/embed": 30_000, "/v1/knowledge/answer": 45_000,
  "/v1/knowledge/local-embed": 60_000,
  "/v1/workflows/run": 60_000, "/v1/workflows/resume": 60_000,
} as const;
type Endpoint = keyof typeof timeouts;

function serviceError(status: number) {
  if (status === 429) return new AgentChatError("The model provider is busy or its quota is reached. Try again shortly.", 429);
  if (status === 504) return new AgentChatError("The AI service took too long. Retry your request.", 504);
  if (status === 503) return new AgentChatError("The AI service is unavailable. Check the service and provider configuration.", 503);
  return new AgentChatError("The AI service could not complete this request. Try again shortly.", 502);
}

export function createAiServiceClient(options: AiServiceOptions) {
  return async function request<T>(path: Endpoint, payload: unknown, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new AgentChatError("The AI request was stopped.", 499);
    const base = typeof options.url === "string" ? trustedServiceUrl(options.url) : null;
    const token = options.token?.trim();
    if (!base || !token || token.length < 32 || !Object.hasOwn(timeouts, path)) {
      throw new AgentChatError("The Python AI service is not configured safely.", 503);
    }
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeouts[path]);
    const combined = AbortSignal.any([signal, deadline.signal]);
    try {
      const response = await (options.fetch ?? fetch)(new URL(path, base), {
        method: "POST", redirect: "error", cache: "no-store", signal: combined,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      });
      if (path === "/v1/knowledge/ingest" && [413, 422].includes(response.status)) {
        throw new AgentChatError("Could not read this document.", response.status);
      }
      if (path.startsWith("/v1/workflows/") && response.status === 409) {
        throw new AgentChatError("The reviewed sources changed.", 409);
      }
      if (path !== "/v1/knowledge/ingest" && response.status === 422 && path.startsWith("/v1/knowledge/")) {
        throw new AgentChatError("Check the question and sources for sensitive content.", 422);
      }
      if (!response.ok) throw serviceError(response.status);
      const result = await response.json() as T;
      combined.throwIfAborted();
      return result;
    } catch (error) {
      if (signal.aborted) throw new AgentChatError("The AI request was stopped.", 499);
      if (deadline.signal.aborted) throw serviceError(504);
      if (error instanceof AgentChatError) throw error;
      throw serviceError(error instanceof SyntaxError ? 502 : 503);
    } finally {
      clearTimeout(timer);
    }
  };
}
