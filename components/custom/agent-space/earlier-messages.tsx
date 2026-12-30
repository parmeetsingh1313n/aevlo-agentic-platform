"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AgentDraft } from "@/lib/agent-preview";
import type { ChatArchivePage } from "@/lib/agent-chat-history";
import { AgentAvatar } from "./agent-avatar";
import { AgentMarkdown } from "./agent-markdown";
import styles from "./agent-space.module.css";

// Display archived text only. Reopening a session never recreates interactive
// sign-in cards, tool permissions, or a pending action from its transcript.
export function EarlierMessages({ agentId, agent, sessionId, region }: {
  agentId: string; agent: AgentDraft; sessionId: string; region: RefObject<HTMLDivElement | null>;
}) {
  const [page, setPage] = useState<ChatArchivePage>();
  const [request, setRequest] = useState<{ before?: number }>({});
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const position = useRef<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ agentId, sessionId, archive: "1" });
    if (request.before) query.set("before", String(request.before));
    async function read() {
      try {
        if (signal.aborted) return;
        const response = await fetch("/api/agent/chat/history?" + query, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const archive: ChatArchivePage = (await response.json()).archive;
        if (!Array.isArray(archive?.messages) || !archive.messages.every(item =>
          typeof item?.content === "string" && Number.isFinite(Date.parse(item.createdAt)))) throw new Error();
        if (signal.aborted) return;
        const scroll = region.current;
        if (request.before && scroll) position.current = scroll.scrollHeight - scroll.scrollTop;
        setPage(previous => ({ nextCursor: archive.nextCursor,
          messages: [...archive.messages].reverse().concat(previous?.messages ?? []) }));
      } catch { if (!signal.aborted) setError(true); }
      finally { if (!signal.aborted) setLoading(false); }
    }
    queueMicrotask(() => void read());
    return () => controller.abort();
  }, [agentId, sessionId, request, region]);
  useLayoutEffect(() => {
    const scroll = region.current;
    if (scroll && position.current !== null) scroll.scrollTo({ top: scroll.scrollHeight - position.current, behavior: "instant" });
    position.current = null;
  }, [page, region]);

  return <>
    {(loading || error || page?.nextCursor) && <div className="mb-5 text-center text-xs text-muted-foreground">
      {error && <span role="alert">Earlier messages are unavailable. </span>}
      {loading ? <span role="status">Loading earlier messages…</span> :
        <button type="button" className="min-h-10 px-3 underline underline-offset-4" onClick={() => {
          setError(false); setLoading(true); setRequest({ before: page?.nextCursor ?? undefined });
        }}>{error ? "Try again" : "Show earlier messages"}</button>}
    </div>}
    {Boolean(page?.messages.length) && <ol aria-label="Earlier messages" className={`${styles.messageList} space-y-6 pb-6`}>
      {page?.messages.map(item => <li key={item.id} data-author={item.role}
        className={item.role === "user" ? "flex justify-end" : "flex items-start gap-3"}>
        {item.role === "assistant" && <AgentAvatar src={agent.agentImage} size={30} className="mt-1 rounded-lg" />}
        <div className="min-w-0 max-w-[88%] sm:max-w-[82%]">
          {item.role === "assistant" ? <>
            <div className="mb-2 truncate text-sm font-semibold">{agent.name}</div>
            {item.routineName && <p className="mb-2 text-xs text-muted-foreground">Routine: {item.routineName}</p>}
            <div className={styles.assistantMessage}><AgentMarkdown text={item.content} /></div>
          </> : <div className={styles.userMessage}><span className="sr-only">You: </span>{item.content}</div>}
          <time className={styles.timestamp} dateTime={item.createdAt}>
            {new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(item.createdAt))}
          </time>
        </div>
      </li>)}
    </ol>}
  </>;
}
