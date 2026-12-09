"use client";
import { CalendarClock, Globe, PanelRight, Play, Plus } from "lucide-react";
import { useBrowser } from "./browser-provider";
import { Button } from "@/components/ui/button";
import type { AgentDraft } from "@/lib/agent-preview";
import { AgentAvatar } from "./agent-avatar";
export function ChatHeader({
  agent,
  dirty,
  active,
  onToggle,
  onClear,
  onConfigure,
  onSchedule,
  busy = false,
}: {
  agent: AgentDraft;
  dirty: boolean;
  active: boolean;
  onToggle: () => void;
  onClear: () => void;
  onConfigure: () => void;
  onSchedule: () => void;
  busy?: boolean;
}) {
  const browser = useBrowser();
  return (
    <header className="flex min-h-20 shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-7">
      <div className="flex min-w-0 items-center gap-3">
        <AgentAvatar src={agent.agentImage} />
        <div className="min-w-0">
          <h1
            className="truncate font-heading text-xl font-semibold tracking-[-0.02em] sm:text-[22px]"
            title={agent.name}
          >
            {agent.name}
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {dirty ? "Unsaved profile changes" : "Saved agent"}{" "}
            <span aria-hidden="true" className="mx-1">
              ·
            </span>{" "}
            Conversation
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        {browser && <Button variant="ghost" size="icon-lg" onClick={() => browser.setOpen(true)} aria-label="Open agent browser" title="Open agent browser"><Globe /></Button>}
        {!active && <Button variant="ghost" size="icon-lg" onClick={onToggle} disabled={busy} aria-label="Resume chat" title="Resume chat"><Play /></Button>}
        <Button variant="outline" size="sm" onClick={onSchedule} aria-label="Schedule routine" className="gap-1.5">
          <CalendarClock aria-hidden="true" /><span>Schedule routine</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={onClear}
          disabled={busy}
          aria-label="New conversation"
          title="New conversation — clears this agent’s saved chat"
        >
          <Plus />
        </Button>
        <Button
          variant="outline"
          size="icon-lg"
          onClick={onConfigure}
          className="xl:hidden"
          aria-label="Open agent configuration"
        >
          <PanelRight />
        </Button>
      </div>
    </header>
  );
}
