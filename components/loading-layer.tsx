"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useOptimistic, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { BrandLoader } from "./brand-loader";
import styles from "./brand-loader.module.css";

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
      {visible && <LoadingScreen ref={ref} pending={pending} label={requests.at(-1)?.label ?? "Loading Aevlo"} />}
    </LoadingContext.Provider>
  );
}

function LoadingScreen({ label, pending, ref }: { label: string; pending: boolean; ref: Ref<HTMLDivElement> }) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (dismissed) return;
    // Reveal keyboard focus immediately if the user continues navigating.
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" || event.key === "Tab") setDismissed(true);
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [dismissed]);

  if (dismissed) return <span role="status" className="sr-only">{label}</span>;
  return (
    <>
      <BrandLoader ref={ref} variant="screen" label={label} />
      {pending && <button type="button" className={styles.dismiss} onClick={() => setDismissed(true)}>
        Hide loading screen
      </button>}
    </>
  );
}

/** Mount only for a foreground wait. Unmounting releases this request alone. */
export function ScreenLoading({ label }: { label: string }) {
  const register = useContext(LoadingContext);
  useLayoutEffect(() => register?.(label), [label, register]);
  return register ? null : <BrandLoader variant="screen" label={label} />;
}
