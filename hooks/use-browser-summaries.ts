"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserProvider } from "@/lib/browser-types";
import type { BrowserSessionSummary } from "@/lib/browser-session-summary";
import { useBrowser } from "@/components/custom/agent-space/browser-provider";

export function useBrowserSummaries(agentId: string, loading: boolean, working: boolean, chatId?: string) {
  const browser = useBrowser();
  const local = browser?.states.playwright.session?.closedSessionId;
  const cloud = browser?.states.steel.session?.closedSessionId;
  const runningLocal = browser?.states.playwright.session?.sessionId;
  const runningCloud = browser?.states.steel.session?.sessionId;
  const observed = useRef<Partial<Record<BrowserProvider, string>>>({});
  const awaitingCard = useRef<Partial<Record<BrowserProvider, string>>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ chatId?: string; summaries: BrowserSessionSummary[] }>({ summaries: [] });
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const reload = useCallback(() => refresh(value => value + 1), []);
  useEffect(() => {
    // A different tab can close one browser and start another between polls.
    // Keep the previous identity until its card arrives, even when the new
    // session has already cleared the provider's closedSessionId.
    for (const provider of ["playwright", "steel"] as const) {
      const previous = observed.current[provider];
      const current = provider === "playwright" ? runningLocal : runningCloud;
      const closed = provider === "playwright" ? local : cloud;
      if (previous && (closed === previous || current && current !== previous)) {
        awaitingCard.current[provider] = previous;
        delete observed.current[provider];
      }
      if (current) observed.current[provider] = current;
    }
  }, [runningLocal, runningCloud, local, cloud]);
  // A native window may close while its last result still owns the browser
  // lease. Read once more on release even if the bounded retries ran out.
  const awaitingRelease = saving && working;
  useEffect(() => {
    if (loading) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function read(attempt = 0) {
      try {
        const response = await fetch("/api/agent/browser/summaries?agentId=" + encodeURIComponent(agentId),
          { cache: "no-store", credentials: "same-origin", signal: controller.signal });
        if (!response.ok) throw new Error();
        const body = await response.json();
        const cards: BrowserSessionSummary[] = body.summaries;
        if (!Array.isArray(cards)) throw new Error();
        if (!controller.signal.aborted) {
          setSaved({ chatId, summaries: cards });
          // Only wait for sessions seen live here. An old closedSessionId can
          // still be reported after New conversation archived the card.
          const missing = (["playwright", "steel"] as const).some(provider => {
            const closed = awaitingCard.current[provider];
            if (!closed) return false;
            if (!cards.some(card => card.provider === provider && card.sessionId === closed)) return true;
            delete awaitingCard.current[provider];
            return false;
          });
          setSaving(missing);
          setFailed(missing && attempt >= 4 && !awaitingRelease);
          if (missing && attempt < 4) {
            timer = window.setTimeout(() => void read(attempt + 1), 1000 * (attempt + 1));
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        if (attempt < 2) timer = window.setTimeout(() => void read(attempt + 1), 1500 * (attempt + 1));
        else setFailed(true);
      }
    }
    void read();
    window.addEventListener("focus", reload);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", reload);
    };
  }, [agentId, chatId, local, cloud, runningLocal, runningCloud, loading, revision, reload, awaitingRelease]);
  return { summaries: saved.chatId === chatId ? saved.summaries : undefined, failed, saving, reload };
}
