"use client";
import { useEffect, useRef, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AgentConfigProvider,
  useAgentConfig,
} from "@/context/agent-config-context";
import type { PreviewAgent } from "@/lib/agent-preview";
import { useAgentChat } from "@/hooks/use-agent-chat";
import { AgentConfiguration } from "./agent-configuration";
import { ChatHeader } from "./chat-header";
import { ChatPanel } from "./chat-panel";
import styles from "./agent-space.module.css";
import { BrowserProvider } from "./browser-provider";
import { BrowserOverlay } from "./browser-panel";

function AgentSpaceContent() {
  const config = useAgentConfig();
  const chat = useAgentChat(config.agentId);
  const { conversation } = chat;
  const editRoutine = chat.editRoutine;
  const exitRoutineEdit = chat.exitRoutineEdit;
  const [configOpen, setConfigOpen] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const composerDraft = messageDraft || conversation.recoveredDraft;
  const updateMessageDraft = (value: string) => { setMessageDraft(value); chat.consumeRecoveredDraft(); };
  const editFocusTimer = useRef<number | null>(null);
  useEffect(() => () => { if (editFocusTimer.current !== null) window.clearTimeout(editFocusTimer.current); }, []);
  const displayedAgent = { ...config.draft, name: config.draft.name.trim() || config.state.saved.name };
  useEffect(() => {
    const reveal = () => {
      if (!window.matchMedia("(min-width: 1280px)").matches)
        setConfigOpen(true);
    };
    window.addEventListener("aevlo:config-invalid", reveal);
    return () => window.removeEventListener("aevlo:config-invalid", reveal);
  }, []);
  useEffect(() => {
    const edit = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId: string; routineId: string }>).detail;
      if (detail?.agentId === config.agentId && /^[0-9a-f-]{36}$/i.test(detail.routineId) && editRoutine(detail.routineId)) {
        setMessageDraft(""); setConfigOpen(false);
        // Wait for the sheet's focus restoration, then put the next answer in chat.
        if (editFocusTimer.current !== null) window.clearTimeout(editFocusTimer.current);
        editFocusTimer.current = window.setTimeout(() => { editFocusTimer.current = null; document.getElementById("agent-message")?.focus(); }, 250);
      }
    };
    window.addEventListener("aevlo:edit-routine", edit);
    return () => window.removeEventListener("aevlo:edit-routine", edit);
  }, [editRoutine, config.agentId]);
  useEffect(() => {
    const updated = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId: string; routineId: string }>).detail;
      if (detail?.agentId === config.agentId && detail.routineId === conversation.editRoutineId) exitRoutineEdit();
    };
    window.addEventListener("aevlo:routine-updated", updated);
    return () => window.removeEventListener("aevlo:routine-updated", updated);
  }, [config.agentId, conversation.editRoutineId, exitRoutineEdit]);
  return (
    <section className={styles.workspace} aria-label="Agent space">
      <div className="flex min-h-0 min-w-0 flex-col">
        <ChatHeader
          agent={displayedAgent}
          dirty={config.dirty}
          active={conversation.active}
          busy={conversation.pending || conversation.browserLoginPending || conversation.stopping || conversation.historyLoading || Boolean(conversation.historyError)}
          onToggle={chat.toggle}
          onClear={() => {
            chat.clear();
            setMessageDraft("");
          }}
          onConfigure={() => setConfigOpen(true)}
        />
        <ChatPanel
          agentId={config.agentId}
          agent={displayedAgent}
          active={conversation.active}
          messages={conversation.messages}
          example={conversation.example}
          pending={conversation.pending || conversation.browserLoginPending}
          stopping={conversation.stopping}
          correctionAllowed={!conversation.browserLoginPending}
          onStop={() => { void chat.stop(); }}
          error={conversation.error}
          errorReason={conversation.errorReason}
          retryable={conversation.retryable}
          historyLoading={conversation.historyLoading}
          historyError={conversation.historyError}
          syncNotice={conversation.syncNotice}
          onReloadHistory={() => { void chat.loadHistory(); }}
          dirty={config.dirty}
          capacityReached={conversation.capacityReached}
          draft={composerDraft}
          editRoutineId={conversation.editRoutineId}
          onExitRoutineEdit={exitRoutineEdit}
          waitingForTools={conversation.waitingForTools}
          onCancelWaiting={chat.cancelWaiting}
          onDraft={updateMessageDraft}
          onSend={chat.send}
          onChooseExecution={chat.chooseExecution}
          onSubmitBrowserLogin={chat.submitBrowserLogin}
          onContinueBrowserLogin={chat.continueBrowserLogin}
          onRetry={chat.retry}
          onExample={chat.example}
          onNewConversation={() => {
            chat.clear();
            setMessageDraft("");
          }}
        />
        <p role="status" aria-live="polite" className="sr-only">
          {conversation.notice}
        </p>
      </div>
      <aside
        aria-label="Agent configuration"
        className="hidden min-h-0 border-l border-border bg-card xl:block"
      >
        <AgentConfiguration
          prefix="desktop-agent"
          active={conversation.active}
          pending={conversation.pending}
          onToggle={chat.toggle}
        />
      </aside>
      <Sheet open={configOpen} onOpenChange={setConfigOpen}>
        <SheetContent
          side="right"
          className="w-full! max-w-[390px]! gap-0 motion-reduce:transition-none"
          showCloseButton
        >
          <SheetTitle className="sr-only">Agent configuration</SheetTitle>
          <SheetDescription className="sr-only">
            Edit your agent’s profile and instructions. Save changes to keep
            them in your workspace.
          </SheetDescription>
          <AgentConfiguration
            prefix="drawer-agent"
            active={conversation.active}
            pending={conversation.pending}
            onToggle={chat.toggle}
          />
        </SheetContent>
      </Sheet>
      <BrowserOverlay />
    </section>
  );
}
export function AgentSpace({ agent }: { agent: PreviewAgent }) {
  return (
    <AgentConfigProvider key={agent.agentId} agent={agent}>
      <BrowserProvider agentId={agent.agentId} agentName={agent.name}>
        <AgentSpaceContent />
      </BrowserProvider>
    </AgentConfigProvider>
  );
}
