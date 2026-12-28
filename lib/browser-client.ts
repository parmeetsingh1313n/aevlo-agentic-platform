import { BROWSER_IDLE_SECONDS, type BrowserActionResult, type BrowserProvider, type BrowserSession } from "./browser-types";

const statuses = new Set(["not_configured", "stopped", "starting", "running", "expired", "error"]);

export function browserUserMessage(message: string): string {
  return message;
}

export function parseBrowserSession(value: unknown): BrowserSession | null {
  if (!value || typeof value !== "object") return null;
  const session = value as BrowserSession;
  if (!["playwright", "steel"].includes(session.provider) || !statuses.has(session.status) ||
    typeof session.message !== "string" || !Array.isArray(session.capabilities) ||
    session.capabilities.some((item) => typeof item !== "string") ||
    ![session.sessionId, session.viewerUrl, session.startedAt, session.lastActivityAt].every((item) => item === null || typeof item === "string") ||
    session.idleTimeoutSeconds !== BROWSER_IDLE_SECONDS) return null;
  if (session.closedSessionId !== undefined || session.closeReason !== undefined) {
    if (!["stopped", "expired"].includes(session.status) || session.sessionId !== null || session.viewerUrl !== null ||
      typeof session.closedSessionId !== "string" || !session.closedSessionId.trim() || session.closedSessionId.length > 128 ||
      !["inactivity", "timeout", "closed", "unknown"].includes(session.closeReason ?? "")) return null;
  }
  if (session.viewerUrl !== null) {
    try {
      const url = new URL(session.viewerUrl);
      const player = /^\/v1\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/player\/[A-Za-z0-9._~-]+$/i.exec(url.pathname);
      if (session.provider !== "steel" || url.origin !== "https://api.steel.dev" || url.username || url.password ||
        !player || player[1] !== session.sessionId || url.search || url.hash || session.viewerUrl.length > 4096) return null;
    } catch { return null; }
  }
  return session;
}

async function readBrowserResponse(response: Response): Promise<Record<string, unknown>> {
  let body: Record<string, unknown>;
  try { body = await response.json(); } catch {
    throw new Error("The browser service returned an unreadable response. Refresh its status to try again.");
  }
  if (!response.ok) throw new Error(typeof body.error === "string" ? browserUserMessage(body.error) : "The browser request could not complete. Refresh its status to try again.");
  return body;
}

export async function requestBrowser(agentId: string, provider: BrowserProvider, method: "GET" | "POST" | "PATCH", action?: "reconnect" | "close" | "reset" | "heartbeat", signal?: AbortSignal, sessionId?: string | null): Promise<BrowserSession> {
  const response = await fetch("/api/agent/browser" + (method === "GET" ? `?agentId=${encodeURIComponent(agentId)}&provider=${provider}` : ""), {
    method, cache: "no-store", credentials: "same-origin", signal,
    ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, provider,
      ...(method === "PATCH" ? { action } : {}), ...(action === "reset" ? { confirmReset: true, expectedSessionId: sessionId } : {}),
      ...(action === "close" && sessionId ? { expectedSessionId: sessionId } : {}),
    }) }),
  });
  const body = await readBrowserResponse(response);
  const session = parseBrowserSession(body.browser);
  if (!session || session.provider !== provider) throw new Error("The browser status could not be verified. Refresh its status to try again.");
  return session;
}

export async function navigateBrowser(agentId: string, provider: BrowserProvider, url: string, expectedSessionId: string, signal?: AbortSignal): Promise<BrowserActionResult> {
  const response = await fetch("/api/agent/browser/action", {
    method: "POST", cache: "no-store", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, provider, expectedSessionId, action: { type: "open_url", url } }),
  });
  const body = await readBrowserResponse(response);
  const result = (body.result ?? body) as BrowserActionResult;
  const session = parseBrowserSession(result.session);
  if (result.type !== "open_url" || !session || session.provider !== provider || session.sessionId !== expectedSessionId || typeof result.message !== "string") {
    throw new Error("The navigation result could not be verified. Check the browser, then refresh its status.");
  }
  return { ...result, session };
}
