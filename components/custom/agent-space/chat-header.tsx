"use client";
import { CalendarClock, Globe, PanelRight, PanelRightClose, Play, Plus } from "lucide-react";
import styles from "./agent-space.module.css";
import { useBrowser } from "./browser-provider";
import { Button } from "@/components/ui/button";
import type { AgentDraft } from "@/lib/agent-preview";
import { MemoryManager } from "./memory-manager";
import { KnowledgeManager } from "./knowledge-manager";
import { AgentAvatar } from "./agent-avatar";
export function ChatHeader({
  agent,
  agentId,
  memoryReview,
  onMemoryReview,
  dirty,
  active,
  onToggle,
  onClear,
  onConfigure,
  onSchedule,
  busy = false,
  wideChat = false,
}: {
  agent: AgentDraft;
  agentId?: string;
  memoryReview?: boolean;
  onMemoryReview?: (pending: boolean) => void;
  dirty: boolean;
  active: boolean;
  onToggle: () => void;
  onClear: () => void;
  onConfigure: () => void;
  onSchedule: () => void;
  busy?: boolean;
  wideChat?: boolean;
}) {
  const browser = useBrowser();
  const live = browser && (browser.browser?.status === "running" ? browser.provider :
    browser.states.steel.session?.status === "running" ? "steel" :
    browser.states.playwright.session?.status === "running" ? "playwright" : null);
  return (
    <header className={styles.chatHeader}>
      <div className="flex min-w-0 items-center gap-3">
        <AgentAvatar src={agent.agentImage} size={40} />
        <div className="min-w-0">
          <h1
            className="truncate font-heading text-xl font-semibold tracking-[-0.02em] sm:text-[22px]"
            title={agent.name}
          >
            {agent.name}
          </h1>
          <p className={styles.presence} data-active={active}>
            {dirty ? "Unsaved profile changes" : !active ? "Chat paused" : busy ? "Working…" : "Ready"}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        {agentId && <KnowledgeManager key={"knowledge-" + agentId} agentId={agentId} name={agent.name} />}
        {agentId && <MemoryManager key={agentId} agentId={agentId} name={agent.name} className={styles.memoryButton}
          pending={memoryReview} onReview={onMemoryReview} />}
        {browser && <Button variant="ghost" size="icon-lg" className={styles.browserLink} data-running={Boolean(live)} onClick={() => {
          if (live) browser.inspect(live);
          browser.setOpen(true);
        }} aria-label="Open agent browser" title={live ? "View live browser" : "Open agent browser"}><Globe /><span>{live ? "Live" : "Browser"}</span></Button>}
        {!active && <Button variant="ghost" size="icon-lg" onClick={onToggle} disabled={busy} aria-label="Resume chat" title="Resume chat"><Play /></Button>}
        <Button variant="outline" size="sm" onClick={onSchedule} aria-label="Schedule routine" title="Schedule routine" className={styles.scheduleButton}>
          <CalendarClock aria-hidden="true" /><span>Schedule routine</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={onClear}
          disabled={busy}
          aria-label="New conversation"
          title="New conversation — earlier chats stay available as context and in History"
        >
          <Plus />
        </Button>
        <Button
          variant="outline"
          size="icon-lg"
          onClick={onConfigure}
          className={styles.configureButton}
          title="Toggle agent configuration"
          aria-label="Open agent configuration"
        >
          {wideChat ? <PanelRight /> : <PanelRightClose />}
        </Button>
      </div>
    </header>
  );
}
