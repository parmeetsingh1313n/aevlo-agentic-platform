"use client";

import { useEffect, useRef, useState } from "react";
import { Check, List, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { ConversationTabs } from "@/hooks/use-chat-sessions";
import styles from "./chat-session-tabs.module.css";

export function ChatSessionTabs({ list, busy, onSelect }: {
  list: ConversationTabs;
  busy: boolean;
  onSelect: (id?: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const { tabs, activeId, sessions } = list;
  const activeIndex = tabs.findIndex(item => item.id === activeId);
  const activeTitle = tabs[activeIndex]?.title;
  useEffect(() => {
    strip.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, activeIndex, activeTitle]);

  const select = (id: string) => {
    setOpen(false);
    if (!busy && id !== activeId) void onSelect(id);
  };
  async function close(id: string) {
    if (busy) return;
    if (id === activeId) {
      const adjacent = tabs[activeIndex + 1] ?? tabs[activeIndex - 1];
      if (!await onSelect(adjacent?.id)) return;
    }
    list.hide(id);
    requestAnimationFrame(() => strip.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus());
  }
  if (list.failed) return <div role="alert" className="flex items-center justify-center gap-3 border-b py-2 text-xs">
    Conversations are unavailable.
    <button type="button" onClick={list.retry} className="underline">Try again</button>
  </div>;
  if (sessions.length < 2) return null;
  return (
    <nav className={styles.bar} aria-label="Conversation tabs">
      <div ref={strip} className={styles.strip}>
        {tabs.map(({ id, title }) => (
          <div key={id} data-current={id === activeId} className={styles.tab}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1) void close(id); }}>
            <button type="button" aria-current={id === activeId ? "page" : undefined} title={title}
              disabled={busy} onClick={() => select(id)} className={styles.label}
              onKeyDown={event => {
                if (event.key === "Delete") { event.preventDefault(); void close(id); return; }
                const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const index = tabs.findIndex(item => item.id === id);
                const target = (index + step + tabs.length) % tabs.length;
                strip.current?.querySelectorAll<HTMLButtonElement>("div > button:first-child")[target]?.focus();
              }}>
              {title}
            </button>
            <button type="button" aria-label={`Close ${title}`} title="Close tab" className={styles.close}
              disabled={busy} onClick={() => void close(id)}><X size={14} aria-hidden="true" /></button>
          </div>
        ))}
      </div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className={styles.history} aria-label="All conversations" title="All conversations">
          <List size={18} aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] gap-1 rounded-xl p-1.5">
          <PopoverTitle className="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground">All conversations</PopoverTitle>
          <div className={styles.historyList}>
            {sessions.map(item => (
              <button type="button" key={item.id} aria-label={item.title} disabled={busy}
                aria-current={item.id === activeId ? "page" : undefined} onClick={() => select(item.id)}>
                <span>
                  {item.title}
                  <time dateTime={item.updatedAt}>
                    {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.updatedAt))}
                  </time>
                </span>
                {item.id === activeId && <Check size={16} className="shrink-0" aria-hidden="true" />}
              </button>
            ))}
            {list.hasMore && <button type="button" disabled={busy || list.loadingMore} onClick={() => void list.loadMore()}>
              {list.moreError ? "Retry loading conversations" : list.loadingMore ? "Loading…" : "Show older conversations"}
            </button>}
          </div>
        </PopoverContent>
      </Popover>
    </nav>
  );
}
