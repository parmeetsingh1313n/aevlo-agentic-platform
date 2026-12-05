"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { createAgentToolsController, INITIAL_TOOLS_SNAPSHOT, type ToolAction } from "@/lib/agent-tools-client";
import { createAgentToolsRegistry } from "@/lib/agent-tools-registry";

type Controller = ReturnType<typeof createAgentToolsController>;
const registry = createAgentToolsRegistry((agentId) => {
    const controller = createAgentToolsController(agentId, fetch, {
      openAuthorizationWindow: () => {
        const tab = window.open("about:blank", "_blank");
        if (!tab) return null;
        // Remove reverse access before navigating to the provider's consent page.
        try {
          tab.opener = null;
          tab.document.title = "Connect account";
          tab.document.body.textContent = "Preparing your secure account authorization…";
        } catch { tab.close(); return null; }
        return {
          navigate: (url) => { if (!tab.closed) tab.location.replace(url); },
          close: () => { if (!tab.closed) tab.close(); },
        };
      },
    });
    let lastRefreshAt = 0;
    const refreshVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastRefreshAt < 1_500) return;
      lastRefreshAt = Date.now();
      void controller.refresh();
    };
    let pendingUrl = "";
    let pendingSince = 0;
    let timer: number | null = null;
    const poll = () => {
      const url = controller.getSnapshot().authorization?.url ?? "";
      if (url !== pendingUrl) { pendingUrl = url; pendingSince = Date.now(); }
      // OAuth completion never proves readiness. Revalidate quietly while
      // consent is pending, and once a minute while this agent is visible.
      if ((url && Date.now() - pendingSince < 120_000) || Date.now() - lastRefreshAt >= 60_000) refreshVisible();
    };
    return { controller, start: () => {
      window.addEventListener("focus", refreshVisible);
      window.addEventListener("pageshow", refreshVisible);
      document.addEventListener("visibilitychange", refreshVisible);
      timer = window.setInterval(poll, 3_000);
      lastRefreshAt = Date.now();
      void controller.refresh();
    }, stop: () => {
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("pageshow", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    } };
});

export function useAgentTools(agentId?: string) {
  const router = useRouter();
  const { data: session, status } = useSession();
  const owner = status === "authenticated" ? session.user?.email?.trim().toLowerCase() ?? "" : "";
  const [observed, setObserved] = useState(() => ({ agentId, owner, snapshot: registry.peek(owner, agentId)?.getSnapshot() ?? INITIAL_TOOLS_SNAPSHOT }));
  const snapshot = observed.agentId === agentId && observed.owner === owner ? observed.snapshot : registry.peek(owner, agentId)?.getSnapshot() ?? INITIAL_TOOLS_SNAPSHOT;
  const current = useRef<Controller | null>(null);
  useEffect(() => {
    if (!agentId || !owner) {
      if (status === "unauthenticated") registry.clear();
      return;
    }
    const handle = registry.acquire(owner, agentId);
    current.current = handle.controller;
    const unsubscribe = handle.controller.subscribe((next) => setObserved({ agentId, owner, snapshot: next }));
    return () => { current.current = null; unsubscribe(); handle.release(); };
  }, [agentId, owner, status]);
  const refresh = useCallback(() => current.current?.refresh(), []);
  const change = useCallback(async (slug: string, action: ToolAction, enabled = true) => {
    const controller = current.current;
    if (await controller?.change(slug, action, enabled)) {
      if (current.current === controller) router.refresh();
    }
  }, [router]);
  return { ...snapshot, loading: Boolean(agentId) && snapshot.loading, refresh, change };
}
