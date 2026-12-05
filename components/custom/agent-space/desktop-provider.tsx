"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { requestDesktop } from "@/lib/desktop-client";
import type { DesktopSession } from "@/lib/desktop-types";

type DesktopContextValue = {
  agentId: string; agentName: string; desktop: DesktopSession | null; loading: boolean; busy: string;
  error: string; open: boolean; frame: number;
  setOpen: (open: boolean) => void; refresh: () => Promise<void>;
  act: (action: "start" | "pause" | "reconnect" | "reset" | "heartbeat") => Promise<void>;
};
const DesktopContext = createContext<DesktopContextValue | null>(null);

export function DesktopProvider({ agentId, agentName, children }: { agentId: string; agentName: string; children: ReactNode }) {
  const [desktop, setDesktop] = useState<DesktopSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [frame, setFrame] = useState(0);
  const pending = useRef(false);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    try {
      const current = await requestDesktop(agentId, "GET", undefined, abort.signal);
      if (mounted.current && !abort.signal.aborted) { setDesktop(current); setError(""); setFrame(Date.now()); }
    } catch (failure) {
      if (mounted.current && !abort.signal.aborted) setError(failure instanceof Error ? failure.message : "Desktop status is unavailable. Refresh to try again.");
    } finally { if (mounted.current && !abort.signal.aborted) setLoading(false); }
  }, [agentId]);
  const act = useCallback(async (action: "start" | "pause" | "reconnect" | "reset" | "heartbeat") => {
    if (pending.current) return;
    pending.current = true; controller.current?.abort();
    if (action !== "heartbeat") setBusy(action);
    setError("");
    try {
      const current = await requestDesktop(agentId, action === "start" ? "POST" : action === "reset" ? "DELETE" : "PATCH", action);
      if (mounted.current) { setDesktop(current); setFrame(Date.now()); }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : "The desktop request could not complete. Refresh before trying again.");
    } finally { pending.current = false; if (mounted.current) { setBusy(""); setLoading(false); } }
  }, [agentId]);
  useEffect(() => {
    mounted.current = true;
    const initial = window.setTimeout(() => { void refresh(); }, 0);
    return () => { mounted.current = false; window.clearTimeout(initial); controller.current?.abort(); };
  }, [refresh]);
  useEffect(() => {
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, open ? 15_000 : 30_000);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", visible); };
  }, [open, refresh]);
  return <DesktopContext.Provider value={{ agentId, agentName, desktop, loading, busy, error, open, frame, setOpen, refresh, act }}>{children}</DesktopContext.Provider>;
}

export function useDesktop() { return useContext(DesktopContext); }
