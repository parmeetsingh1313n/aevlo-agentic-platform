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
import type { PreviewAgent, PreviewMessage } from "@/lib/agent-preview";
import type { RoutineProposal } from "@/lib/agent-routine";
import { createManualRoutineDraft } from "@/lib/routine-draft";
import { isBrowserResumeAcknowledgement } from "@/lib/agent-browser-resume";
import { useAgentChat } from "@/hooks/use-agent-chat";
import { AgentConfiguration } from "./agent-configuration";
import { ChatHeader } from "./chat-header";
import { ChatPanel } from "./chat-panel";
import styles from "./agent-space.module.css";
import { BrowserProvider, BrowserChatLifecycleRefresh, useBrowser } from "./browser-provider";
import { BrowserOverlay } from "./browser-panel";
import { AgentRoutineComposerDialog } from "./agent-routine-composer-dialog";
import type { BrowserRoutineCapture } from "@/lib/routine-capture";

function routineSeed(messages: PreviewMessage[], composer: string) {
  const real = messages.filter((message) => !message.example && !message.source && !message.automatic);
  const selected = [...real].reverse().find((message) => message.executionPreference || message.executionContext || message.executionTask || message.browserLogin);
  const mode = selected?.executionPreference ?? selected?.executionContext?.mode ?? selected?.executionTask?.mode ?? selected?.browserLogin?.provider;
  const task = [...real].reverse().find((message) => message.role === "user" && !isBrowserResumeAcknowledgement(message.text) && !/^(?:retry|ready|use (?:cloud steel|local playwright|act automatically) for my previous task)[.!\s]*$/i.test(message.text));
  return { text: composer.trim() || task?.text || selected?.executionContext?.summary || selected?.executionTask?.summary || "",
    provider: mode === "steel" || mode === "playwright" ? mode : undefined };
}

function AgentSpaceContent() {
  const config = useAgentConfig();
  const chat = useAgentChat(config.agentId);
  const browser = useBrowser();
  const { conversation } = chat;
  const editRoutine = chat.editRoutine;
  const exitRoutineEdit = chat.exitRoutineEdit;
  const [configOpen, setConfigOpen] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [routineDraft, setRoutineDraft] = useState<RoutineProposal | null>(null);
  const [routineCapture, setRoutineCapture] = useState<BrowserRoutineCapture | null>(null);
  const [capturePendingId, setCapturePendingId] = useState<number | null>(null);
  const [captureError, setCaptureError] = useState<{ sourceMessageId: number; message: string } | null>(null);
  const captureBusy = useRef(false);
  const captureRoutine = async (sourceMessageId: number) => {
    if (captureBusy.current) return;
    captureBusy.current = true; setCapturePendingId(sourceMessageId); setCaptureError(null);
    try {
      const draft = await chat.captureRoutine(sourceMessageId);
      if (!draft) { setCaptureError({ sourceMessageId, message: "This verified task could not be loaded. Reload history and try again." }); return; }
      const source = chat.getSnapshot().messages.find(message => message.id === sourceMessageId);
      setRoutineCapture(source?.routineCapture ?? null); setRoutineDraft(draft);
    } finally { captureBusy.current = false; setCapturePendingId(null); }
  };
  const composerDraft = messageDraft || conversation.recoveredDraft;
  const updateMessageDraft = (value: string) => { setMessageDraft(value); chat.consumeRecoveredDraft(); };
  const editFocusTimer = useRef<number | null>(null);
  useEffect(() => () => { if (editFocusTimer.current !== null) window.clearTimeout(editFocusTimer.current); }, []);
  useEffect(() => {
    const reveal = () => {
      if (window.location.hash === "#routines" && !window.matchMedia("(min-width: 1280px)").matches) setConfigOpen(true);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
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
      <BrowserChatLifecycleRefresh messages={conversation.messages} pending={conversation.pending || conversation.stopping || conversation.browserLoginPending}
        error={conversation.error} disabled={conversation.example || conversation.historyLoading || Boolean(conversation.editRoutineId)} />
      <div className="flex min-h-0 min-w-0 flex-col">
        <ChatHeader
          agent={displayedAgent}
          dirty={config.dirty}
          active={conversation.active}
          busy={conversation.pending || conversation.browserLoginPending || conversation.stopping || conversation.historyLoading || Boolean(conversation.historyError)}
          onToggle={chat.toggle}
          onSchedule={() => {
            const seed = routineSeed(conversation.messages, composerDraft);
            const provider = seed.provider ?? (browser?.browser?.status === "running" ? browser.provider : undefined);
            setRoutineCapture(null); setRoutineDraft(createManualRoutineDraft({ text: seed.text, provider }));
          }}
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
          getBrowserLoginResult={chat.getBrowserLoginResult}
          onContinueBrowserLogin={chat.continueBrowserLogin}
          onCaptureRoutine={(sourceMessageId) => { void captureRoutine(sourceMessageId); }}
          capturePendingId={capturePendingId}
          captureError={captureError}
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
      <AgentRoutineComposerDialog agentId={config.agentId} draft={routineDraft} capture={routineCapture} onDraftChange={setRoutineDraft}
        onOpenChange={(open) => { if (!open) { setRoutineDraft(null); setRoutineCapture(null); } }} />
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
