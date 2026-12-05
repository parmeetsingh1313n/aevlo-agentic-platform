import type { AgentToolStatus } from "./tool-catalog";
import { agentToolConnectionState } from "./agent-tool-readiness";

export type AgentToolsState = { tools: AgentToolStatus[]; configured: boolean; connectionError: string };

/** Readiness comes from the authenticated endpoint, never the model's proposal. */
export function parseAgentToolsState(value: unknown): AgentToolsState {
  const body = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (!Array.isArray(body.tools) || !body.tools.every((tool) => tool && typeof tool === "object" &&
    ["slug", "name", "description", "category", "connectionStatus"].every((key) => typeof tool[key] === "string") &&
    ["isActive", "enabled", "connected"].every((key) => typeof tool[key] === "boolean"))) {
    throw new Error("We couldn’t check your tools. Refresh to try again.");
  }
  const slugs = body.tools.map((tool) => tool.slug);
  if (new Set(slugs).size !== slugs.length) {
    throw new Error("We couldn’t check your tools. Refresh to try again.");
  }
  let connectionError = typeof body.connectionError === "string" ? body.connectionError : "";
  const tools = (body.tools as AgentToolStatus[]).map((tool) => {
    if (agentToolConnectionState({ slug: tool.slug, connected: tool.connected, status: tool.connectionStatus }) !== "unavailable") return tool;
    if (tool.enabled) connectionError ||= "Connection status is unavailable for one or more enabled tools. Refresh to check again.";
    return { ...tool, connected: false, connectionStatus: "UNKNOWN" };
  });
  return { tools, configured: body.configured === true, connectionError };
}

const eventName = "aevlo:tools-changed";
type ToolsChanged = { agentId: string; source: string; state: AgentToolsState };

export function publishAgentTools(agentId: string, source: string, state: AgentToolsState) {
  window.dispatchEvent(new CustomEvent<ToolsChanged>(eventName, { detail: { agentId, source, state } }));
}

export function subscribeAgentTools(agentId: string, source: string, receive: (state: AgentToolsState) => void) {
  const changed = (event: Event) => {
    const detail = (event as CustomEvent<ToolsChanged>).detail;
    if (detail?.agentId === agentId && detail.source !== source) receive(detail.state);
  };
  window.addEventListener(eventName, changed);
  return () => window.removeEventListener(eventName, changed);
}

export type ToolAction = "enable" | "connect" | "disconnect";
export type ToolsSnapshot = {
  state: AgentToolsState;
  loading: boolean;
  /** Revalidation is internal: keep the last verified rows visible. */
  refreshing: boolean;
  busy: { slug: string; action: ToolAction } | null;
  error: string;
  authorization: { slug: string; name: string; url: string } | null;
};
export const INITIAL_TOOLS_SNAPSHOT: ToolsSnapshot = {
  state: { tools: [], configured: false, connectionError: "" },
  loading: true, refreshing: false, busy: null, error: "", authorization: null,
};

export type AgentAuthorizationWindow = { navigate: (url: string) => void; close: () => void };
type ControllerOptions = { openAuthorizationWindow?: () => AgentAuthorizationWindow | null };

/** One request lifecycle per agent prevents an older card from overwriting a mutation. */
export function createAgentToolsController(agentId: string, fetcher: typeof fetch = fetch, options: ControllerOptions = {}) {
  let snapshot = INITIAL_TOOLS_SNAPSHOT;
  let request: AbortController | null = null;
  let pendingRefresh: Promise<void> | null = null;
  let loaded = false;
  let disposed = false;
  const listeners = new Set<(value: ToolsSnapshot) => void>();
  const emit = (next: ToolsSnapshot) => { snapshot = next; listeners.forEach((receive) => receive(snapshot)); };
  const apply = (state: AgentToolsState) => {
    loaded = true;
    const pending = snapshot.authorization;
    const tool = state.tools.find((item) => item.slug === pending?.slug);
    emit({ ...snapshot, state, loading: false, refreshing: false, error: "", authorization: tool?.enabled && tool.isActive && !tool.connected ? pending : null });
  };
  const failed = (error: unknown, preserveAuthorization = false) => {
    emit({ ...snapshot, state: { ...snapshot.state, tools: snapshot.state.tools.map((tool) => ({ ...tool, connected: false, connectionStatus: "UNKNOWN" })) },
      loading: false, refreshing: false, authorization: preserveAuthorization ? snapshot.authorization : null, error: error instanceof Error ? error.message : "We couldn’t check your tools. Refresh before trying again." });
  };
  const load = async (signal: AbortSignal) => {
    const response = await fetcher(`/api/agent/tools?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store", signal });
    const body = await response.json();
    if (!response.ok) throw new Error("We couldn’t check your tools. Refresh to try again.");
    return parseAgentToolsState(body);
  };
  const refresh = (): Promise<void> => {
    if (disposed || snapshot.busy) return Promise.resolve();
    if (request) return pendingRefresh ?? Promise.resolve();
    const controller = new AbortController(); request = controller;
    emit({ ...snapshot, loading: !loaded, refreshing: loaded, error: "" });
    const pending = (async () => {
      try {
        const state = await load(controller.signal);
        if (!controller.signal.aborted) apply(state);
      } catch (error) {
        if (!controller.signal.aborted) {
          // A failed read cannot prove that an account was disconnected. Keep
          // the last verified result, but block continuation through error.
          if (loaded) emit({ ...snapshot, loading: false, refreshing: false,
            error: "Connection refresh failed. Showing the last verified status. Refresh to try again." });
          else failed(error, true);
        }
      } finally {
        if (request === controller) {
          request = null;
          pendingRefresh = null;
        }
      }
    })();
    pendingRefresh = pending;
    return pending;
  };
  const change = async (slug: string, action: ToolAction, enabled = true): Promise<boolean> => {
    const tool = snapshot.state.tools.find((item) => item.slug === slug);
    if (disposed || snapshot.busy || !tool || (action !== "disconnect" && !tool.isActive && !(action === "enable" && !enabled)) ||
      (action === "connect" && (!tool.enabled || tool.connected || !snapshot.state.configured)) ||
      (action === "disconnect" && (!tool.connected || !snapshot.state.configured))) return false;
    request?.abort();
    pendingRefresh = null;
    const controller = new AbortController(); request = controller;
    emit({ ...snapshot, loading: false, refreshing: false, busy: { slug, action }, error: "", authorization: null });
    let authorizationWindow: AgentAuthorizationWindow | null = null;
    // Reserve the tab while the click still has browser user activation. Only
    // a validated server authorization URL is allowed to navigate it afterward.
    if (action === "connect") {
      try { authorizationWindow = options.openAuthorizationWindow?.() ?? null; } catch { /* The inline link remains available if popups are blocked. */ }
    }
    let authorizationOpened = false;
    try {
      const response = await fetcher("/api/agent/tools", {
        method: action === "enable" ? "PUT" : action === "connect" ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ agentId, slug, ...(action === "enable" ? { enabled } : {}) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "We couldn’t update this tool. Refresh before trying again.");
      if (controller.signal.aborted) return false;
      if (action === "connect") {
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("The authorization link is unavailable. Refresh before trying to connect again.");
        if (body.slug === slug && body.connected === true && ["ACTIVE", "NO_AUTH"].includes(body.connectionStatus) && !("redirectUrl" in body)) {
          // A stale Connect control may find an already-authorized account.
          // Reconcile both surfaces without opening consent or resuming chat.
          const state = await load(controller.signal);
          if (controller.signal.aborted) return false;
          apply(state);
        } else {
          if (typeof body.redirectUrl !== "string" || "connected" in body || "connectionStatus" in body) throw new Error("The authorization link is unavailable. Refresh before trying to connect again.");
          const url = new URL(body.redirectUrl);
          if (url.protocol !== "https:" || url.username || url.password) throw new Error("The authorization link is unavailable. Try connecting again.");
          emit({ ...snapshot, authorization: { slug, name: tool.name, url: url.href } });
          try {
            if (authorizationWindow) { authorizationWindow.navigate(url.href); authorizationOpened = true; }
          } catch { /* Retain the validated fallback link when the tab was closed. */ }
        }
      } else {
        const state = await load(controller.signal);
        if (controller.signal.aborted) return false;
        apply(state);
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        failed(error);
        // An ambiguous selection save must not leave old checkboxes looking authoritative.
        if (action === "enable") emit({ ...snapshot, state: { ...snapshot.state, tools: [] } });
      }
      return false;
    } finally {
      if (!authorizationOpened) {
        try { authorizationWindow?.close(); } catch { /* Closing a reserved tab must not affect the account result. */ }
      }
      if (request === controller) {
        request = null;
        emit({ ...snapshot, busy: null });
      }
    }
  };
  return {
    getSnapshot: () => snapshot, refresh, change,
    subscribe(receive: (value: ToolsSnapshot) => void) { listeners.add(receive); receive(snapshot); return () => { listeners.delete(receive); }; },
    dispose() { disposed = true; request?.abort(); request = null; pendingRefresh = null; listeners.clear(); },
  };
}
