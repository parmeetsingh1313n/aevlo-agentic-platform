import type { MonitorConfig, MonitorSnapshot } from "./website-monitor";
import type { BrowserSession } from "./browser-types";
import type { BrowserTaskLeaseOptions } from "./browser-task-lease";

export type MonitorCollectionScope = { userEmail: string; agentId: string; config: MonitorConfig; signal: AbortSignal; authorize?: () => Promise<boolean> };
type SessionIdentity = Pick<BrowserSession, "status" | "sessionId" | "closedSessionId">;
type Dependencies = {
  withLease: <T>(options: BrowserTaskLeaseOptions, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  get: (email: string, agentId: string, provider: MonitorConfig["provider"], signal: AbortSignal) => Promise<SessionIdentity>;
  start: Dependencies["get"];
  close: Dependencies["get"];
  observe: (email: string, agentId: string, config: MonitorConfig, sessionId: string, signal: AbortSignal) => Promise<unknown>;
};
export class MonitorCollectionError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = "MonitorCollectionError"; }
}
const cancelled = () => new MonitorCollectionError("The monitor changed or was stopped before this read.", "MONITOR_CANCELLED");
const cleanupFailed = () => new MonitorCollectionError("The observation browser could not be confirmed closed. Its baseline was preserved.", "MONITOR_CLEANUP_UNCONFIRMED");

export function createMonitorCollector(deps: Dependencies) {
  return async (scope: MonitorCollectionScope): Promise<MonitorSnapshot> => {
    const { userEmail, agentId, config } = scope;
    let owned: string | undefined;
    let startAttempted = false;
    const authorize = async (signal: AbortSignal) => {
      if (signal.aborted || scope.signal.aborted || scope.authorize && !await scope.authorize() || signal.aborted) throw cancelled();
    };
    await authorize(scope.signal);
    return deps.withLease({ ownerEmail: userEmail, agentId, provider: config.provider, signal: scope.signal,
      cleanup: async signal => {
        if (!owned && !startAttempted) return;
        const current = await deps.get(userEmail, agentId, config.provider, signal);
        // No session existed on entry and the exclusive task lease remains held.
        // A start response can be lost after its identity was durably saved.
        if (!owned) {
          if (!current.sessionId && ["stopped", "expired"].includes(current.status)) return;
          if (!current.sessionId && current.status === "starting") {
            const closed = await deps.close(userEmail, agentId, config.provider, signal);
            if (closed.status !== "stopped" || closed.sessionId || !closed.closedSessionId) throw cleanupFailed();
            return;
          }
          if (current.status !== "running" || !current.sessionId) throw cleanupFailed();
          owned = current.sessionId;
        }
        if (!current.sessionId && current.closedSessionId === owned && ["stopped", "expired"].includes(current.status)) return;
        if (current.sessionId !== owned) throw cleanupFailed();
        const closed = await deps.close(userEmail, agentId, config.provider, signal);
        if (closed.sessionId || closed.status !== "stopped" || closed.closedSessionId !== owned) throw cleanupFailed();
      },
    }, async signal => {
      const existing = await deps.get(userEmail, agentId, config.provider, signal);
      if (existing.sessionId || !["stopped", "expired"].includes(existing.status)) throw new MonitorCollectionError("Close this agent's interactive browser before checking the monitor.", "BROWSER_BUSY");
      await authorize(signal);
      startAttempted = true;
      const session = await deps.start(userEmail, agentId, config.provider, signal);
      if (session.status !== "running" || !session.sessionId) throw new MonitorCollectionError("The selected browser could not start.", "MONITOR_BROWSER_UNAVAILABLE");
      owned = session.sessionId;
      await authorize(signal);
      const value = await deps.observe(userEmail, agentId, config, owned, signal);
      await authorize(signal);
      if (!value || typeof value !== "object" || (value as { authenticationVerified?: boolean }).authenticationVerified !== true)
        throw new MonitorCollectionError("Reconnect this website before checking again.", "MONITOR_RECONNECTION_REQUIRED");
      if ((value as { complete?: boolean }).complete !== true) throw new MonitorCollectionError("The reviewed extraction was incomplete. Its baseline was preserved.", "MONITOR_INCOMPLETE");
      return value as MonitorSnapshot;
    });
  };
}

/** Lazy imports keep the testable collector independent of database/provider initialization. */
export async function collectMonitorSnapshot(scope: MonitorCollectionScope): Promise<MonitorSnapshot> {
  const [{ withBrowserTaskLease }, runtime] = await Promise.all([import("./browser-task-lease"), import("./browser-runtime")]);
  const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(scope.config.limits.timeoutSeconds * 1000)]);
  return createMonitorCollector({ withLease: withBrowserTaskLease, get: runtime.getBrowserSession,
    start: runtime.startBrowserSession, close: runtime.closeBrowserSession, observe: runtime.observeMonitorPage })({ ...scope, signal });
}
