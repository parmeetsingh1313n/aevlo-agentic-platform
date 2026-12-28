"use client";

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { browserUserMessage, navigateBrowser, requestBrowser } from "@/lib/browser-client";
import type { BrowserProvider as Provider, BrowserSession } from "@/lib/browser-types";
import type { PreviewMessage } from "@/lib/agent-preview";
import { BROWSER_PROVIDERS } from "@/lib/browser-types";

type BrowserOperation = "reconnect" | "close" | "reset" | "heartbeat";
type ProviderState = { session: BrowserSession | null; loading: boolean; busy: string; error: string; frame: number; url: string };
type BrowserContextValue = {
  agentId: string; agentName: string; provider: Provider; states: Record<Provider, ProviderState>;
  browser: BrowserSession | null; loading: boolean; busy: string; error: string; frame: number; url: string; open: boolean;
  setOpen: (open: boolean) => void; inspect: (provider: Provider) => void;
  refresh: (provider?: Provider, background?: boolean) => Promise<BrowserSession | null>; act: (action: BrowserOperation, provider?: Provider, expectedId?: string) => Promise<boolean>;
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
  const refresh = useCallback(async (target: Provider = provider, background = false) => {
    if (pending.current[target] || (background && controllers.current[target])) return null;
    controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    try {
      const session = await requestBrowser(agentId, target, "GET", undefined, controller.signal);
      if (!controller.signal.aborted) update(target, { session, loading: false, error: "", frame: Date.now() });
      return controller.signal.aborted ? null : session;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { loading: false, error: browserUserMessage(failure instanceof Error ? failure.message : "Browser status is unavailable. Refresh to try again.") });
      return null;
    } finally { if (controllers.current[target] === controller) delete controllers.current[target]; }
  }, [agentId, provider, update]);
  const act = useCallback(async (action: BrowserOperation, target: Provider = provider, expectedId?: string) => {
    const displayed = states[target].session;
    if (expectedId && expectedId !== displayed?.sessionId) return false;
    const closePending = displayed?.status === "error" && Boolean(displayed.sessionId);
    if (pending.current[target] || (closePending && action !== "close")) return false;
    if (action === "close" && (!displayed?.sessionId || displayed.status !== "running" && !closePending)) return false;
    if (action === "reset" && (!displayed || displayed.status === "starting")) return false;
    pending.current[target] = true; controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    update(target, { busy: action, error: "" });
    try {
      const session = await requestBrowser(agentId, target, "PATCH", action, controller.signal, expectedId ?? displayed?.sessionId);
      if (controller.signal.aborted) return false;
      if (action === "close" && (session.status !== "stopped" || session.sessionId || session.viewerUrl))
        throw new Error("The browser is still running. Check its status and try closing it again.");
      update(target, { session, frame: Date.now(), ...(action === "reset" ? { url: "" } : {}) });
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { error: browserUserMessage(failure instanceof Error ? failure.message : "The browser request could not complete. Refresh to try again.") });
      return false;
    } finally { pending.current[target] = false; delete controllers.current[target]; if (!controller.signal.aborted) update(target, { busy: "", loading: false }); }
  }, [agentId, provider, states, update]);
  const navigate = useCallback(async (url: string) => {
    const target = provider;
    const displayed = states[target].session;
    if (pending.current[target] || displayed?.status !== "running" || !displayed.sessionId) return false;
    pending.current[target] = true; controllers.current[target]?.abort();
    const controller = new AbortController(); controllers.current[target] = controller;
    update(target, { busy: "navigate", error: "" });
    try {
      const result = await navigateBrowser(agentId, target, url, displayed.sessionId, controller.signal);
      if (controller.signal.aborted) return false;
      update(target, { session: result.session, url: result.url ?? url, frame: Date.now() });
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) update(target, { error: browserUserMessage(failure instanceof Error ? failure.message : "The page could not open. Check the address and try again.") });
      return false;
    } finally { pending.current[target] = false; delete controllers.current[target]; if (!controller.signal.aborted) update(target, { busy: "", loading: false }); }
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
    const visible = () => {
      if (document.visibilityState === "visible") for (const target of BROWSER_PROVIDERS) void refresh(target, true);
    };
    const interval = window.setInterval(visible, open ? 6_000 : 25_000);
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", visible); };
  }, [open, refresh]);
  const current = states[provider];
  return <BrowserContext.Provider value={{ agentId, agentName, provider, states, browser: current.session, loading: current.loading,
    busy: current.busy, error: current.error, frame: current.frame, url: current.url, open, setOpen, inspect, refresh, act, navigate }}>{children}</BrowserContext.Provider>;
}

export function useBrowser() { return useContext(BrowserContext); }

/** Watch both providers while routing is unresolved, including automatic selection.
 * This only reads status. It must never start a browser or keep an idle one alive. */
export function BrowserChatLifecycleRefresh({ messages, pending, error, disabled = false, onActivity }: {
  messages: PreviewMessage[]; pending: boolean; error: string; disabled?: boolean;
  onActivity?: (activity: { provider: Provider; sessionId: string; turnId: number }) => void;
}) {
  const browser = useBrowser();
  const refresh = browser?.refresh;
  const local = browser?.states.playwright.session;
  const cloud = browser?.states.steel.session;
  const previous = useRef<Partial<Record<Provider, BrowserSession | null>>>({});
  const activeTurn = useRef<number | null>(null);
  const turnStarted = useRef(0);
  const finalCheck = useRef(new Set<Provider>());
  const opened = useRef<string | null>(null);
  const user = messages.findLast(message => message.role === "user" && !message.example);
  const show = useEffectEvent((provider: Provider, sessionId: string, turnId?: number) => {
    if (!browser) return;
    if (turnId !== undefined) onActivity?.({ provider, sessionId, turnId });
    if (browser.provider !== provider) browser.inspect(provider);
    browser.setOpen(true);
  });
  const hide = useEffectEvent((provider: Provider) => {
    if (browser?.provider === provider) browser.setOpen(false);
  });
  useEffect(() => {
    if (!refresh || disabled) return;
    const poll = () => {
      if (document.visibilityState === "visible") for (const target of BROWSER_PROVIDERS) void refresh(target, true);
    };
    if (!pending) {
      if (activeTurn.current !== null) {
        // A quick task may have reused a running browser between two polls.
        // Check the final status once per provider, not future idle updates.
        finalCheck.current = new Set(BROWSER_PROVIDERS);
        poll();
      }
      activeTurn.current = null;
      return;
    }
    if (activeTurn.current !== (user?.id ?? 0)) turnStarted.current = Date.now();
    activeTurn.current = user?.id ?? 0;
    finalCheck.current.clear();
    poll();
    const timer = window.setInterval(poll, 2_000);
    return () => window.clearInterval(timer);
  }, [disabled, pending, user?.id, refresh, error]);
  useEffect(() => {
    for (const session of [local, cloud]) {
      if (!session) continue;
      const prior = previous.current[session.provider];
      previous.current[session.provider] = session;
      if (prior === session) continue;
      const completing = finalCheck.current.delete(session.provider);
      if (prior?.status === "running" && (session.status === "stopped" || session.status === "expired")) {
        hide(session.provider);
        continue;
      }
      if (disabled || session.status !== "running" || !session.sessionId) continue;
      const newSession = prior && prior.sessionId !== session.sessionId;
      // A command came from an already displayed session. Honor Minimize
      // through its remaining activity and the final status refresh.
      if (user?.browserTarget && (pending || completing)) continue;
      const launch = user && (completing || pending && activeTurn.current === user.id) &&
        (prior ? prior.lastActivityAt !== session.lastActivityAt :
          Date.parse(session.startedAt ?? "") >= (user.createdAt ? Date.parse(user.createdAt) : turnStarted.current));
      const key = [session.provider, session.sessionId, user?.id].join("/");
      if ((newSession || launch) && opened.current !== key) {
        opened.current = key;
        // A new window can also come from another tab or a scheduled run.
        // Only attach the chat turn when we observed activity during that turn.
        show(session.provider, session.sessionId, launch ? user?.id : undefined);
      }
    }
    if (disabled) { activeTurn.current = null; opened.current = null; finalCheck.current.clear(); }
  }, [local, cloud, disabled, pending, user]);
  return null;
}
