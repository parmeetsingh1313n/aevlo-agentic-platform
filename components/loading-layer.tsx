"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useOptimistic, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { BrandLoader } from "./brand-loader";

type Register = (label: string) => () => void;
const LoadingContext = createContext<Register | null>(null);

function subscribeToDocument(ready: () => void) {
  document.addEventListener("DOMContentLoaded", ready);
  return () => document.removeEventListener("DOMContentLoaded", ready);
}

/** Share one backdrop across overlapping requests, outside any filtered panels. */
export function LoadingLayer({ children }: { children: ReactNode }) {
  // Keep the very same SVG mounted from the first streamed HTML through hydration.
  const starting = useSyncExternalStore(subscribeToDocument, () => document.readyState === "loading", () => true);
  const pathname = usePathname();
  const [navigating, setNavigating] = useOptimistic(false);
  const [requests, setRequests] = useState<{ label: string }[]>([]);
  const register = useCallback<Register>((label) => {
    const request = { label };
    setRequests(current => [...current, request]);
    return () => setRequests(current => current.filter(item => item !== request));
  }, []);

  useEffect(() => {
    // The optimistic update expires with the router transition, even if
    // interrupted or redirected. Hash links and background refreshes stay quiet.
    function onNavigate(event: Event) {
      if ((event as CustomEvent<string>).detail !== pathname) setNavigating(true);
    }
    window.addEventListener("aevlo:navigate", onNavigate);
    return () => window.removeEventListener("aevlo:navigate", onNavigate);
  }, [pathname, setNavigating]);

  const pending = starting || navigating || requests.length > 0;
  const { ref, visible } = useLoadingCycle(pending);
  return (
    <LoadingContext.Provider value={register}>
      {children}
      {visible && <BrandLoader ref={ref} variant="screen" label={requests.at(-1)?.label ?? "Loading Aevlo"} />}
    </LoadingContext.Provider>
  );
}

/** Mount only for a foreground wait. Unmounting releases this request alone. */
export function ScreenLoading({ label }: { label: string }) {
  const register = useContext(LoadingContext);
  useLayoutEffect(() => register?.(label), [label, register]);
  return register ? null : <BrandLoader variant="screen" label={label} />;
}
