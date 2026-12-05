import type { DesktopSession } from "./desktop-types";

const statuses = new Set(["not_configured", "stopped", "starting", "running", "paused", "expired", "error"]);

export function parseDesktopSession(value: unknown): DesktopSession | null {
  if (!value || typeof value !== "object") return null;
  const session = value as DesktopSession;
  if (session.provider !== "e2b" || !statuses.has(session.status) || typeof session.message !== "string" ||
    !Array.isArray(session.capabilities) || session.capabilities.some((item) => typeof item !== "string") ||
    ![session.sessionId, session.viewerUrl, session.startedAt, session.lastActivityAt].every((item) => item === null || typeof item === "string") ||
    session.idleTimeoutSeconds !== 120) return null;
  if (session.viewerUrl !== null) {
    try {
      const url = new URL(session.viewerUrl);
      if (url.protocol !== "https:" || url.username || url.password ||
        !["e2b.dev", "e2b.app"].some((host) => url.hostname === host || url.hostname.endsWith("." + host))) return null;
    } catch { return null; }
  }
  return session;
}

export async function requestDesktop(agentId: string, method: "GET" | "POST" | "PATCH" | "DELETE", action?: string, signal?: AbortSignal): Promise<DesktopSession> {
  const response = await fetch("/api/agent/desktop" + (method === "GET" ? `?agentId=${encodeURIComponent(agentId)}` : ""), {
    method, cache: "no-store", credentials: "same-origin", signal,
    ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId,
      ...(method === "PATCH" ? { action } : {}), ...(method === "DELETE" ? { confirmReset: true } : {}),
    }) }),
  });
  let body: { desktop?: unknown; error?: unknown };
  try { body = await response.json(); } catch { throw new Error("The desktop service returned an unreadable response. Refresh its status before trying again."); }
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "The desktop request could not complete. Refresh its status before trying again.");
  const desktop = parseDesktopSession(body.desktop);
  if (!desktop) throw new Error("The desktop status could not be verified. Refresh before trying again.");
  return desktop;
}
