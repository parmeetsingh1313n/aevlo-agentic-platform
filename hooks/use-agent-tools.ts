"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createAgentToolsController, INITIAL_TOOLS_SNAPSHOT, type ToolAction } from "@/lib/agent-tools-client";

type Controller = ReturnType<typeof createAgentToolsController>;
const active = new Map<string, { controller: Controller; users: number; stop: () => void }>();

function acquire(agentId: string) {
  let entry = active.get(agentId);
  if (!entry) {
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
    const refreshVisible = () => { if (document.visibilityState === "visible") void controller.refresh(); };
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("pageshow", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    let pendingUrl = "";
    let pendingSince = 0;
    // OAuth completion never proves readiness. Read the authenticated provider status.
    const timer = window.setInterval(() => {
      const url = controller.getSnapshot().authorization?.url ?? "";
      if (url !== pendingUrl) { pendingUrl = url; pendingSince = Date.now(); }
      if (url && Date.now() - pendingSince < 120_000) refreshVisible();
    }, 3_000);
    entry = { controller, users: 0, stop: () => {
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("pageshow", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.clearInterval(timer);
      controller.dispose();
    } };
    active.set(agentId, entry);
    void controller.refresh();
  }
  entry.users++;
  return { controller: entry.controller, release: () => {
    if (--entry.users === 0) { entry.stop(); active.delete(agentId); }
  } };
}

export function useAgentTools(agentId?: string) {
  const router = useRouter();
  const [observed, setObserved] = useState({ agentId, snapshot: INITIAL_TOOLS_SNAPSHOT });
  const snapshot = observed.agentId === agentId ? observed.snapshot : INITIAL_TOOLS_SNAPSHOT;
  const current = useRef<Controller | null>(null);
  useEffect(() => {
    if (!agentId) return;
    const handle = acquire(agentId);
    current.current = handle.controller;
    const unsubscribe = handle.controller.subscribe((next) => setObserved({ agentId, snapshot: next }));
    return () => { current.current = null; unsubscribe(); handle.release(); };
  }, [agentId]);
  const refresh = useCallback(() => current.current?.refresh(), []);
  const change = useCallback(async (slug: string, action: ToolAction, enabled = true) => {
    const controller = current.current;
    if (await controller?.change(slug, action, enabled)) {
      if (current.current === controller) router.refresh();
    }
  }, [router]);
  return { ...snapshot, loading: Boolean(agentId) && snapshot.loading, refresh, change };
}
