"use client";

import { useEffect, useRef, useState } from "react";
import { isAgentId } from "@/lib/agent-validation";
import type { ChatSessionPage } from "@/lib/agent-chat-history";

const delays = [1800, 3500, 7000, 14000, 25000];
const key = (agentId: string) => `agent-chat-tabs:v1:${agentId}`;

function readTabs(agentId: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key(agentId)) ?? "null");
    if (Array.isArray(value)) return Array.from(new Set(value.filter(isAgentId))).slice(-40);
  } catch { /* Tab visibility works in memory when storage is blocked. */ }
  return null;
}

async function getPage(agentId: string, activeId: string, signal: AbortSignal, before?: number) {
  const query = new URLSearchParams({ agentId, sessions: "1" });
  if (before) query.set("before", String(before));
  const response = await fetch("/api/agent/chat/history?" + query, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), cache: "no-store",
  });
  if (!response.ok) throw new Error();
  const page: ChatSessionPage = (await response.json()).page;
  if (page?.activeId !== activeId || !Array.isArray(page.sessions) ||
    (!before && page.sessions[0]?.id !== activeId) ||
    !page.sessions.every(item => isAgentId(item?.id) && typeof item.title === "string" &&
      typeof item.hasArchive === "boolean" && Number.isFinite(Date.parse(item.updatedAt))) ||
    (page.nextCursor !== null && (!Number.isSafeInteger(page.nextCursor) || page.nextCursor < 1))) throw new Error();
  return page;
}

// AgentSpace is keyed by the owning agent. Only IDs persist locally. Load all
// titles, including the active session's archive status, from the owned list.
export function useChatSessions(agentId: string, sessionId: string | undefined, revision: string | undefined, busy: boolean) {
  const [page, setPage] = useState<ChatSessionPage>();
  const [ids, setIds] = useState<string[] | null>(null);
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const current = page?.activeId === sessionId ? page : undefined;

  useEffect(() => {
    if (!sessionId || busy) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    let timer: number | undefined;
    const load = async (poll: number) => {
      try {
        const incoming = await getPage(agentId, sessionId, signal);
        if (signal.aborted) return;
        setFailed(undefined);
        setPage(previous => {
          if (!previous || !incoming.nextCursor) return incoming;
          const seen = new Set(incoming.sessions.map(item => item.id));
          const older = previous.sessions.filter(item => item.hasArchive && !seen.has(item.id));
          return older.length ? { ...incoming, sessions: incoming.sessions.concat(older),
            nextCursor: previous.activeId === sessionId ? previous.nextCursor : incoming.nextCursor } : incoming;
        });
        const saved = readTabs(agentId);
        setIds(previous => {
          const prior = previous ?? saved ?? incoming.sessions.slice(0, 2).reverse().map(item => item.id);
          const opened = prior.filter(id => incoming.nextCursor || incoming.sessions.some(item => item.id === id));
          return opened.includes(sessionId) ? opened : [...opened.slice(-39), sessionId];
        });
        if (incoming.sessions.some(item => item.summarizing) && poll < delays.length)
          timer = window.setTimeout(() => void load(poll + 1), delays[poll]);
      } catch {
        if (!signal.aborted && !poll) setFailed(sessionId);
      } finally {
        if (!signal.aborted && !poll) { setLoadingMore(false); setMoreError(false); }
      }
    };
    queueMicrotask(() => { if (!signal.aborted) void load(0); });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [agentId, sessionId, revision, busy, attempt]);

  useEffect(() => {
    if (ids) try { localStorage.setItem(key(agentId), JSON.stringify(ids)); } catch { /* Optional preference. */ }
  }, [agentId, ids]);

  async function loadMore() {
    const signal = request.current?.signal;
    if (!current?.nextCursor || !sessionId || !signal || signal.aborted || loadingMore) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const next = await getPage(agentId, sessionId, signal, current.nextCursor);
      if (signal.aborted) return;
      setPage(previous => {
        if (!previous || previous.activeId !== sessionId) return previous;
        const seen = new Set(previous.sessions.map(item => item.id));
        return { ...next, sessions: previous.sessions.concat(next.sessions.filter(item => !seen.has(item.id))) };
      });
    } catch { if (!signal.aborted) setMoreError(true); }
    finally { if (!signal.aborted) setLoadingMore(false); }
  }

  // Keep the strip in place during a switch. A previously inactive session
  // already has a transcript, so it can start fetching immediately.
  const sessions = page?.sessions ?? [];
  const active = sessions.find(item => item.id === sessionId);
  const tabs = (ids ?? []).flatMap(id => sessions.find(item => item.id === id) ?? []);
  return {
    tabs, sessions, activeId: sessionId, hasArchive: Boolean(active?.hasArchive),
    memoryReview: page?.memoryReview === true,
    onMemoryReview: (memoryReview: boolean) => setPage(previous => previous && Boolean(previous.memoryReview) !== memoryReview
      ? { ...previous, memoryReview } : previous),
    unresolved: Boolean(sessionId && !current), failed: Boolean(sessionId && sessionId === failed),
    hide: (id: string) => setIds(previous => previous?.filter(item => item !== id) ?? null),
    retry: () => setAttempt(value => value + 1),
    hasMore: Boolean(current?.nextCursor), loadMore, loadingMore, moreError,
  };
}

export type ConversationTabs = ReturnType<typeof useChatSessions>;
