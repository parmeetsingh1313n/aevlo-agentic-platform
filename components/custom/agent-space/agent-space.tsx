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
import type { RoutineProposal } from "@/lib/agent-routine";
import type { PrivateLogin } from "@/lib/private-login";
import { createManualRoutineDraft, routineSeed } from "@/lib/routine-draft";
import { liveBrowserMessages, sameBrowser } from "@/lib/browser-conversation";
import type { BrowserTarget } from "@/lib/browser-types";
import { useBrowserSummaries } from "@/hooks/use-browser-summaries";
import { useAgentChat } from "@/hooks/use-agent-chat";
import { useChatSessions } from "@/hooks/use-chat-sessions";
import { AgentConfiguration } from "./agent-configuration";
import { ChatHeader } from "./chat-header";
import { ChatPanel } from "./chat-panel";
import { ChatSessionTabs } from "./chat-session-tabs";
import styles from "./agent-space.module.css";
import { BrowserProvider, BrowserChatLifecycleRefresh, useBrowser } from "./browser-provider";
import { BrowserOverlay } from "./browser-panel";
import { AgentRoutineComposerDialog } from "./agent-routine-composer-dialog";
import type { BrowserRoutineCapture } from "@/lib/routine-capture";

function AgentSpaceContent() {
  const config = useAgentConfig();
  const chat = useAgentChat(config.agentId);
  const browser = useBrowser();
  const { conversation } = chat;
  const editRoutine = chat.editRoutine;
  const exitRoutineEdit = chat.exitRoutineEdit;
  const working = conversation.pending || conversation.stopping;
  const busy = working || conversation.browserLoginPending || conversation.historyLoading || Boolean(conversation.historyError);
  const saved = useBrowserSummaries(config.agentId, conversation.historyLoading, working, conversation.sessionId);
  const list = useChatSessions(config.agentId, conversation.sessionId, conversation.revision, busy);
  const [activity, setActivity] = useState<BrowserTarget & { turnId: number }>();
  const session = browser?.browser;
  const target = session?.status === "running" && session.sessionId
    ? { provider: session.provider, sessionId: session.sessionId } : undefined;
  const lastUser = conversation.messages.findLast(message => message.role === "user" && !message.example);
  const observed = session && sameBrowser(activity, session) && conversation.messages.some(item => item.id === activity?.turnId)
    ? activity?.turnId : undefined;
  const sessionWorking = Boolean(working && target && lastUser &&
    (lastUser.browserTarget ? sameBrowser(lastUser.browserTarget, target) : observed === lastUser.id));
  const [browserDrafts, setBrowserDrafts] = useState<Record<string, string>>({});
  const [wideChat, setWideChat] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const chatKey = conversation.sessionId ?? config.agentId;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [routineDraft, setRoutineDraft] = useState<RoutineProposal | null>(null);
  const takeRoutineLogin = useRef<(() => PrivateLogin | undefined) | null>(null);
  const [routineLogin, setRoutineLogin] = useState<PrivateLogin>();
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
      setRoutineLogin(undefined); setRoutineCapture(source?.routineCapture ?? null); setRoutineDraft(draft);
    } finally { captureBusy.current = false; setCapturePendingId(null); }
  };
  const composerDraft = drafts[chatKey] || conversation.recoveredDraft;
  const updateMessageDraft = (value: string) => {
    setDrafts(previous => ({ ...previous, [chatKey]: value }));
    chat.consumeRecoveredDraft();
  };
  const changeSession = async (id?: string) => {
    if (busy || capturePendingId !== null) return false;
    const changed = id ? await chat.switchSession(id) : await chat.newSession();
    if (changed) {
      setActivity(undefined);
      setBrowserDrafts({});
      setCaptureError(null);
      setRoutineCapture(null);
      setRoutineLogin(undefined);
      setRoutineDraft(null);
    }
    return changed;
  };
  const editFocusTimer = useRef<number | null>(null);
  useEffect(() => () => { if (editFocusTimer.current !== null) window.clearTimeout(editFocusTimer.current); }, []);
  useEffect(() => {
    const reveal = () => {
      if (window.location.hash !== "#routines") return;
      setWideChat(false);
      if (!window.matchMedia("(min-width: 1280px)").matches) setConfigOpen(true);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
  const displayedAgent = { ...config.draft, name: config.draft.name.trim() || config.state.saved.name };
  useEffect(() => {
    const reveal = () => {
      setWideChat(false);
      if (!window.matchMedia("(min-width: 1280px)").matches) setConfigOpen(true);
    };
    window.addEventListener("aevlo:config-invalid", reveal);
    return () => window.removeEventListener("aevlo:config-invalid", reveal);
  }, []);
  useEffect(() => {
    const edit = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId: string; routineId: string }>).detail;
      if (detail?.agentId === config.agentId && /^[0-9a-f-]{36}$/i.test(detail.routineId) && editRoutine(detail.routineId)) {
        setConfigOpen(false);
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
  const panel = (live?: BrowserTarget) => {
    const draftKey = live ? `${live.provider}:${live.sessionId}` : "";
    const otherTask = Boolean(live && working && !sessionWorking);
    const messages = live && session ? liveBrowserMessages(conversation.messages, session, observed) : conversation.messages;
    const showError = !live || messages.at(-1)?.id === conversation.messages.at(-1)?.id;
    return (
      <ChatPanel
        key={live ? draftKey : chatKey}
        agentId={config.agentId}
        archiveSessionId={!live && list.hasArchive ? conversation.sessionId : undefined}
        waitingForSession={!live && list.unresolved && !list.failed}
        sessionListFailed={!live && list.unresolved && list.failed}
        agent={displayedAgent}
        active={conversation.active}
        messages={messages}
        summaries={live ? undefined : saved.summaries}
        browserSession={Boolean(live)}
        example={conversation.example}
        pending={conversation.pending || conversation.browserLoginPending}
        stopping={conversation.stopping}
        correctionAllowed={!conversation.browserLoginPending && !otherTask}
        onStop={() => { void chat.stop(); }}
        error={showError ? conversation.error : ""}
        errorReason={conversation.errorReason}
        retryable={conversation.retryable}
        historyLoading={conversation.historyLoading}
        historyError={conversation.historyError}
        syncNotice={otherTask ? "Another task is running. You can draft a command here and send it when that task finishes." : conversation.syncNotice}
        onReloadHistory={() => { void chat.loadHistory(); }}
        dirty={config.dirty}
        capacityReached={conversation.capacityReached}
        draft={live ? browserDrafts[draftKey] || conversation.recoveredBrowserDrafts[draftKey] || "" : composerDraft}
        editRoutineId={conversation.editRoutineId}
        onExitRoutineEdit={exitRoutineEdit}
        waitingForTools={live ? undefined : conversation.waitingForTools}
        onCancelWaiting={chat.cancelWaiting}
        onDraft={live ? value => {
          setBrowserDrafts(drafts => ({ ...drafts, [draftKey]: value }));
          chat.consumeRecoveredDraft(live);
        } : updateMessageDraft}
        onSend={(text, documentIds, credentials) => !otherTask && chat.send(text, live, documentIds, credentials)}
        onChooseExecution={chat.chooseExecution}
        onSubmitBrowserLogin={chat.submitBrowserLogin}
        getBrowserLoginResult={chat.getBrowserLoginResult}
        getPrivateLogin={chat.getPrivateLogin}
        takeRoutineLoginRef={live ? undefined : takeRoutineLogin}
        onContinueBrowserLogin={chat.continueBrowserLogin}
        onCaptureRoutine={live ? undefined : (sourceMessageId) => { void captureRoutine(sourceMessageId); }}
        capturePendingId={capturePendingId}
        captureError={captureError}
        onRetry={chat.retry}
        onExample={chat.example}
        onNewConversation={() => {
          if (live) browser?.setOpen(false);
          void changeSession();
        }}
      />
    );
  };
  return (
    <section className={styles.workspace} data-wide-chat={wideChat} aria-label="Agent space">
      <BrowserChatLifecycleRefresh messages={conversation.messages} pending={conversation.pending || conversation.stopping || conversation.browserLoginPending}
        onActivity={setActivity}
        error={conversation.error} disabled={conversation.example || conversation.historyLoading || Boolean(conversation.editRoutineId)} />
      <div className="flex min-h-0 min-w-0 flex-col">
        <ChatHeader
          agentId={config.agentId}
          memoryReview={list.memoryReview}
          onMemoryReview={list.onMemoryReview}
          agent={displayedAgent}
          dirty={config.dirty}
          active={conversation.active}
          busy={busy || capturePendingId !== null}
          onToggle={chat.toggle}
          onSchedule={() => {
            const seed = routineSeed(conversation.messages, composerDraft);
            const login = takeRoutineLogin.current?.();
            const provider = seed.provider ?? (browser?.browser?.status === "running" ? browser.provider : login ? "steel" : undefined);
            if (login && (seed.text.includes(login.username) || seed.text.includes(login.password))) seed.text = "";
            setRoutineLogin(login);
            setRoutineCapture(null); setRoutineDraft(createManualRoutineDraft({ ...seed, provider }));
          }}
          onClear={() => void changeSession()}
          wideChat={wideChat}
          onConfigure={() => {
            if (window.matchMedia("(min-width: 1280px)").matches) setWideChat(value => !value);
            else setConfigOpen(true);
          }}
        />
        <ChatSessionTabs list={list} busy={busy || capturePendingId !== null || list.unresolved} onSelect={changeSession} />
        {saved.failed && <div role="alert" className="flex items-center justify-center gap-2 p-2 text-xs">
          Browser summaries are unavailable. <button type="button" onClick={saved.reload} className="underline">Try again</button>
        </div>}
        {saved.saving && !saved.failed && <p role="status" className="p-2 text-center text-xs text-muted-foreground">Saving browser summary…</p>}
        {panel()}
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
      <BrowserOverlay
        key={`${browser?.provider}:${session?.sessionId ?? ""}`}
        working={sessionWorking}
        signingIn={conversation.browserLoginPending}
        onStop={chat.stop}
      >
        {browser?.open && target &&
          (conversation.editRoutineId ? <p className="p-5">Exit routine editing to send browser commands.</p> : panel(target))}
      </BrowserOverlay>
      <AgentRoutineComposerDialog agentId={config.agentId} draft={routineDraft} capture={routineCapture} onDraftChange={setRoutineDraft}
        initialPrivateLogin={routineLogin} onClearLogin={() => setRoutineLogin(undefined)}
        onOpenChange={(open) => { if (!open) { setRoutineDraft(null); setRoutineCapture(null); setRoutineLogin(undefined); } }} />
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
