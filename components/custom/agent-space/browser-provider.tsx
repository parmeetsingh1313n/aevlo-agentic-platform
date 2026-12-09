"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { browserUserMessage, navigateBrowser, requestBrowser } from "@/lib/browser-client";
import type { BrowserProvider as Provider, BrowserSession } from "@/lib/browser-types";
import type { PreviewMessage } from "@/lib/agent-preview";
import { explicitBrowserCloseRequest } from "@/lib/browser-lifecycle-intent";

type BrowserOperation = "reconnect" | "close" | "reset" | "heartbeat";
type ProviderState = { session: BrowserSession | null; loading: boolean; busy: string; error: string; frame: number; url: string };
type BrowserContextValue = {
  agentId: string; agentName: string; provider: Provider; states: Record<Provider, ProviderState>;
  browser: BrowserSession | null; loading: boolean; busy: string; error: string; frame: number; url: string; open: boolean;
  setOpen: (open: boolean) => void; inspect: (provider: Provider) => void;
  refresh: (provider?: Provider) => Promise<BrowserSession | null>; act: (action: BrowserOperation, provider?: Provider) => Promise<boolean>;
  navigate: (url: string) => Promise<boolean>;
};
const BrowserContext = createContext<BrowserContextValue | null>(null);
const initialState = (): ProviderState => ({ session: null, loading: true, busy: "", error: "", frame: 0, url: "" });

export function BrowserProvider({ agentId, agentName, children }: { agentId: string; agentName: string; children: ReactNode }) {
  const [provider, setProvider] = useState<Provider>("playwright");
  const [states, setStates] = useState<Record<Provider, ProviderState>>({ playwright: initialState(), steel: initialState() });
  const [open, setOpen] = useState(false);
  const mounted = useRef(true);
  const pending = useRef<Record<Provider, boolean>>({ playwright: false, steel: false });
  const controllers = useRef<Partial<Record<Provider, AbortController>>>({});
  const update = useCallback((target: Provider, changes: Partial<ProviderState>) => {
    if (mounted.current) setStates((current) => ({ ...current, [target]: { ...current[target], ...changes } }));
  }, []);
  const refresh = useCallback(async (target: Provider = provider) => {
    if (pending.current[target]) return null;
    controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    try {
      const session = await requestBrowser(agentId, target, "GET", undefined, controller.signal);
      if (!controller.signal.aborted) update(target, { session, loading: false, error: "", frame: Date.now() });
      return controller.signal.aborted ? null : session;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { loading: false, error: browserUserMessage(failure instanceof Error ? failure.message : "Browser status is unavailable. Refresh to try again.") });
      return null;
    }
  }, [agentId, provider, update]);
  const act = useCallback(async (action: BrowserOperation, target: Provider = provider) => {
    const session = states[target].session;
    const closePending = session?.status === "error" && Boolean(session.sessionId);
    if (pending.current[target] || (closePending && action !== "close")) return false;
    if (action === "close" && session?.status !== "running" && !closePending) return false;
    pending.current[target] = true; controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    update(target, { busy: action, error: "" });
    try {
      const session = await requestBrowser(agentId, target, "PATCH", action, controller.signal);
      if (controller.signal.aborted) return false;
      update(target, { session, frame: Date.now(), ...(action === "reset" ? { url: "" } : {}) });
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { error: browserUserMessage(failure instanceof Error ? failure.message : "The browser request could not complete. Refresh to try again.") });
      return false;
    } finally { pending.current[target] = false; if (!controller.signal.aborted) update(target, { busy: "", loading: false }); }
  }, [agentId, provider, states, update]);
  const navigate = useCallback(async (url: string) => {
    const target = provider;
    if (pending.current[target] || states[target].session?.status !== "running") return false;
    pending.current[target] = true; controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    update(target, { busy: "navigate", error: "" });
    try {
      const result = await navigateBrowser(agentId, target, url, controller.signal);
      if (controller.signal.aborted) return false;
      update(target, { session: result.session, url: result.url ?? url, frame: Date.now() });
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { error: browserUserMessage(failure instanceof Error ? failure.message : "The page could not open. Check the address and try again.") });
      return false;
    } finally { pending.current[target] = false; if (!controller.signal.aborted) update(target, { busy: "", loading: false }); }
  }, [agentId, provider, states, update]);
  const inspect = useCallback((target: Provider) => { setProvider(target); void refresh(target); }, [refresh]);
  useEffect(() => {
    mounted.current = true;
    const initial = window.setTimeout(() => { void refresh("playwright"); void refresh("steel"); }, 0);
    const activeControllers = controllers.current;
    return () => { mounted.current = false; window.clearTimeout(initial); Object.values(activeControllers).forEach((controller) => controller?.abort()); };
    // The first check is per agent, not per selected provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);
  useEffect(() => {
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, open ? 15_000 : 30_000);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", visible); };
  }, [open, refresh]);
  const current = states[provider];
  return <BrowserContext.Provider value={{ agentId, agentName, provider, states, browser: current.session, loading: current.loading,
    busy: current.busy, error: current.error, frame: current.frame, url: current.url, open, setOpen, inspect, refresh, act, navigate }}>{children}</BrowserContext.Provider>;
}

export function useBrowser() { return useContext(BrowserContext); }

/** Refresh actual status once after a close turn, including an uncertain reply. */
export function BrowserChatLifecycleRefresh({ messages, pending, error, disabled = false }: {
  messages: PreviewMessage[]; pending: boolean; error: string; disabled?: boolean;
}) {
  const browser = useBrowser();
  const refresh = browser?.refresh;
  const agentId = browser?.agentId;
  const refreshed = useRef<string | null>(null);
  useEffect(() => {
    if (!refresh || !agentId || disabled || pending) return;
    const userIndex = messages.findLastIndex(message => message.role === "user" && !message.example && !message.source && !message.automatic);
    const user = messages[userIndex];
    if (!user || !explicitBrowserCloseRequest(user.text) || !error &&
      !messages.slice(userIndex + 1).some(message => message.role === "assistant" && !message.source && !message.example)) return;
    const identity = `${agentId}:${user.id}`;
    if (refreshed.current === identity) return;
    refreshed.current = identity;
    void refresh("playwright"); void refresh("steel");
  }, [agentId, refresh, messages, pending, error, disabled]);
  return null;
}
