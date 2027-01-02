"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ArrowDown,
  Cloud,
  Monitor,
  Globe,
  FileText,
  ListTodo,
  Lightbulb,
  MessageSquareText,
  RotateCcw,
} from "lucide-react";
import { LoadingMark } from "@/components/brand-loader";
import { ScreenLoading } from "@/components/loading-layer";
import { Button } from "@/components/ui/button";
import { isRetiredExecutionRetry, type AgentDraft, type PreviewMessage } from "@/lib/agent-preview";
import type { AgentContinuation } from "@/lib/agent-continuation-client";
import { executionLabels, isRetiredExecutionMode, type ExecutionMode } from "@/lib/agent-execution-choice";
import { getCurrentBrowserLoginMessage, type SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { INITIAL_TOOL_CATALOG } from "@/lib/tool-catalog";
import { useAgentStarters } from "@/hooks/use-agent-starters";
import { starterLoadError } from "@/lib/agent-starters";
import { AgentAvatar } from "./agent-avatar";
import { AgentResponseView } from "./agent-response-view";
import { BrowserLoginCard } from "./browser-login-card";
import { AgentMarkdown } from "./agent-markdown";
import { EarlierMessages } from "./earlier-messages";
import { ChatComposer, type RoutineLoginRef } from "./chat-composer";
import { getExecutionChoiceHistoryState, getExecutionSelectionMode } from "./execution-choice-history";
import styles from "./agent-space.module.css";
import type { BrowserSessionSummary } from "@/lib/browser-session-summary";
import type { BrowserCredentialPrefill } from "@/lib/credential-privacy";
import { browserTimeline } from "@/lib/browser-conversation";
import { restoreBrowserSummaryMarkdown } from "@/lib/browser-summary-format";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

function BrowserSummary({ summary, turns }: { summary: BrowserSessionSummary; turns: PreviewMessage[] }) {
  const Icon = summary.provider === "steel" ? Cloud : Monitor;
  const [chatOpen, setChatOpen] = useState(false);
  return <li className={styles.summary} data-browser-summary={summary.id}>
    <header>
      <Icon size={18} aria-hidden="true" />
      <strong>{summary.browserName}</strong>
      <time dateTime={summary.closedAt}>
        {new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(summary.closedAt))}
      </time>
    </header>
    <div>
      <h3>Session summary</h3>
      <AgentMarkdown text={restoreBrowserSummaryMarkdown(summary.summary)} copyable />
      {turns.length > 0 && <Dialog open={chatOpen} onOpenChange={setChatOpen}>
        <button type="button" className={styles.summaryDialogTrigger} onClick={() => setChatOpen(true)}>
          <MessageSquareText size={15} aria-hidden="true" />
          <span>View browser chat</span>
        </button>
        <DialogContent layout="viewport" showCloseButton={false} className={styles.summaryDialog} aria-describedby={`browser-summary-description-${summary.id}`}>
          <DialogHeader>
            <DialogTitle>Browser chat</DialogTitle>
            <DialogDescription id={`browser-summary-description-${summary.id}`}>The conversation captured during this browser session.</DialogDescription>
          </DialogHeader>
          <div className={styles.summaryDialogTurns} aria-label="Browser chat messages">
            {turns.map(turn => <section key={turn.id}>
              <h4>{turn.role === "user" ? "You" : "Agent"}</h4>
              {turn.role === "user" ? <p>{turn.text}</p> : <AgentMarkdown text={turn.text} />}
            </section>)}
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  </li>;
}

const starterIcons = [ListTodo, FileText, Lightbulb];
export function ChatPanel({
  agentId,
  archiveSessionId,
  waitingForSession = false,
  sessionListFailed = false,
  summaries,
  browserSession = false,
  agent,
  active,
  messages,
  example,
  pending,
  stopping = false,
  correctionAllowed = false,
  onStop,
  error,
  errorReason,
  retryable = true,
  dirty,
  capacityReached,
  draft,
  editRoutineId,
  onExitRoutineEdit,
  waitingForTools,
  onCancelWaiting,
  onDraft,
  takeRoutineLoginRef,
  onSend,
  onChooseExecution,
  onSubmitBrowserLogin,
  getBrowserLoginResult,
  getPrivateLogin,
  onContinueBrowserLogin,
  onCaptureRoutine,
  capturePendingId,
  captureError,
  onRetry,
  onNewConversation,
  historyLoading = false,
  historyError = "",
  onReloadHistory,
  syncNotice = "",
}: {
  agentId: string;
  archiveSessionId?: string;
  waitingForSession?: boolean;
  sessionListFailed?: boolean;
  summaries?: BrowserSessionSummary[];
  browserSession?: boolean;
  agent: AgentDraft;
  active: boolean;
  messages: PreviewMessage[];
  example: boolean;
  pending: boolean;
  stopping?: boolean;
  correctionAllowed?: boolean;
  onStop?: () => void;
  error: string;
  errorReason?: "execution-choice-unavailable";
  retryable?: boolean;
  dirty: boolean;
  capacityReached: boolean;
  draft: string;
  editRoutineId?: string;
  onExitRoutineEdit?: () => void;
  waitingForTools?: AgentContinuation;
  onCancelWaiting?: () => void;
  onDraft: (text: string) => void;
  takeRoutineLoginRef?: RoutineLoginRef;
  onSend: (text: string, documentIds?: string[], credentials?: BrowserCredentialPrefill) => boolean;
  onChooseExecution?: (choiceId: string, mode: ExecutionMode) => boolean;
  onSubmitBrowserLogin?: SubmitBrowserLogin;
  getBrowserLoginResult?: import("@/hooks/use-agent-chat").GetBrowserLoginResult;
  getPrivateLogin?: (id: string) => import("@/lib/private-login").PrivateLogin | undefined;
  onContinueBrowserLogin?: (id: string) => boolean;
  onCaptureRoutine?: (sourceMessageId: number) => void;
  capturePendingId?: number | null;
  captureError?: { sourceMessageId: number; message: string } | null;
  onExample: () => void;
  onRetry: () => boolean;
  onNewConversation: () => void;
  historyLoading?: boolean;
  historyError?: string;
  onReloadHistory?: () => void;
  syncNotice?: string;
}) {
  const scrollRegion = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [transition, setTransition] = useState<{ pending: boolean; fresh?: number }>({ pending });
  if (pending !== transition.pending) {
    const last = messages.findLast(message => !message.source);
    const fresh = !pending && !error && !historyLoading && last?.role === "assistant" && !last.example ? last.id : undefined;
    setTransition({ pending, fresh });
  }
  const timeline = useMemo(() => browserTimeline(messages, summaries ?? []), [messages, summaries]);
  const cardsAt = (position: number) => timeline.cards.get(position)?.map(card =>
    <BrowserSummary key={card.summary.id} {...card} />);
  const empty = messages.length === 0 && !summaries?.length && !archiveSessionId;
  const { starters, loading: loadingStarters, failed: startersFailed, retry: retryStarters } = useAgentStarters(
    agentId, agent, empty && !waitingForSession && !sessionListFailed && !browserSession && !dirty && !historyLoading && !historyError,
    !empty && !example && !historyLoading && !historyError && !browserSession,
  );
  // A later real user turn answers or supersedes the question. Automatic run
  // results may arrive in between and must not remove the outstanding question.
  const latestUserIndex = messages.findLastIndex((message) => message.role === "user" && !message.example);
  const retiredRetry = isRetiredExecutionRetry(messages);
  const currentLoginMessage = example ? undefined : getCurrentBrowserLoginMessage(messages);
  const inputIndex = example ? -1 : messages.findLastIndex((message, index) => index > latestUserIndex && message.role === "assistant" && !message.example && !message.source &&
    (message.interaction || message.executionChoice && !message.executionChoice.options.some(option => isRetiredExecutionMode(option.id)) && !message.executionChoice.retired || message.browserLogin && currentLoginMessage?.id === message.id && !getBrowserLoginResult?.(message.browserLogin.id)?.browserClosed));
  const pendingInput = messages[inputIndex];
  const inputMessage = pendingInput && (pendingInput.interaction || !messages.slice(inputIndex + 1).some((message) => !message.source && !message.example)) ? pendingInput : undefined;
  const inputChoice = inputMessage?.executionChoice;
  const inputLogin = inputMessage?.browserLogin;
  useEffect(() => {
    const region = scrollRegion.current;
    const content = region?.firstElementChild;
    if (!region || !content || example) return;
    const track = () => { followLatest.current = region.scrollHeight - region.scrollTop - region.clientHeight < 80; setShowJump(!followLatest.current); };
    const observer = new ResizeObserver(() => {
      if (followLatest.current) region.scrollTo({ top: region.scrollHeight, behavior: "instant" });
    });
    region.addEventListener("scroll", track, { passive: true });
    observer.observe(content);
    return () => { observer.disconnect(); region.removeEventListener("scroll", track); };
  }, [empty, example, historyLoading]);
  useEffect(() => {
    const region = scrollRegion.current;
    if (!region || example) return;
    const latest = messages.at(-1);
    if (latest?.role === "assistant" && !followLatest.current) return;
    const card = latest?.role === "assistant" && !latest.example
      ? region.querySelector<HTMLElement>("ol > li:last-child [data-agent-question-id], ol > li:last-child [data-agent-routine-id], ol > li:last-child [data-agent-tool-slug], ol > li:last-child [data-agent-execution-choice-id], ol > li:last-child [data-agent-browser-login-id]")
      : null;
    // Reveal the beginning of tall structured replies instead of their final line.
    const top = card
      ? region.scrollTop + card.getBoundingClientRect().top - region.getBoundingClientRect().top - 20
      : region.scrollHeight;
    region.scrollTo({ top, behavior: "instant" });
    followLatest.current = !card;
  }, [messages, summaries, example, pending, error]);
  return (
    <div className={styles.chatPanel} data-compact={browserSession}>
      {historyLoading && !pending && !stopping && <ScreenLoading label="Loading your saved conversation…" />}
      <div
        ref={scrollRegion}
        className={styles.conversation}
        aria-label={browserSession ? "Browser messages" : "Conversation messages"}
        tabIndex={0}
      >
        {empty && (historyLoading || sessionListFailed) ? null : empty && waitingForSession ? (
          <div role="status" className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
            <LoadingMark /> Loading conversation…
          </div>
        ) : empty && browserSession ? (
          <div className={styles.liveEmpty}>
            <Globe size={28} aria-hidden="true" />
            <h3>{pending ? "Working in your browser…" : "What’s next on this page?"}</h3>
            <p>Ask about the page, give an instruction or change the task as it runs.</p>
          </div>
        ) : empty ? (
          <div className={styles.welcome}>
            <div className={styles.signal} aria-hidden="true">
              <svg viewBox="0 0 440 112" preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor">
                {Array.from({ length: 15 }, (_, i) => {
                  const offset = (i - 7) * 9.5;
                  const crest = 56 - offset, trough = 56 + offset * .95;
                  return <path key={i} d={`M0 56 C70 56 118 ${trough} 148 56 C180 ${crest} 260 ${crest} 292 56 C322 ${trough} 370 56 440 56`} />;
                })}
              </svg>
              <AgentAvatar src={agent.agentImage} size={76} />
            </div>
            <h2>What would you like to work on?</h2>
            <p>Start with a task, a question, or a few rough notes.</p>
            {loadingStarters && <div role="status" className="flex min-h-11 items-center justify-center gap-2 text-sm text-muted-foreground">
              <LoadingMark /> Preparing conversation starters…
            </div>}
            {startersFailed && <div className="flex flex-col items-center gap-2 text-sm">
              <span role="alert" className="text-muted-foreground">{starterLoadError}</span>
              <Button type="button" className="min-h-11" variant="outline" onClick={retryStarters}>
                <RotateCcw size={14} aria-hidden="true" /> Retry starters
              </Button>
            </div>}
            {starters.length > 0 && <div className={styles.starters}>
              {starters.map(({ title, prompt }, index) => {
                const Icon = starterIcons[index];
                return (
                <button
                  key={title}
                  type="button"
                  disabled={!active || historyLoading || Boolean(historyError)}
                  onClick={() => { onDraft(prompt); document.getElementById("agent-message")?.focus(); }}
                  className="group flex items-center gap-3 rounded-xl px-3 py-3 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                >
                  <Icon
                    size={17}
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
                  <ArrowUpRight
                    size={15}
                    className="text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transform-none"
                    aria-hidden="true"
                  />
                </button>
                );
              })}
            </div>}
          </div>
        ) : (
          <div className={styles.transcript}>
            {archiveSessionId && <EarlierMessages key={`${archiveSessionId}:${messages[0]?.id ?? ""}`}
              agentId={agentId} agent={agent} sessionId={archiveSessionId} region={scrollRegion} />}
            {example && <p className="mb-6 text-center text-xs text-muted-foreground">Example conversation</p>}
            <ol
              className={`${styles.messageList} space-y-6`}
              aria-label={
                example ? "Illustrative messages" : "Your conversation messages"
              }
            >
              {cardsAt(0)}
              {messages.map((message, messageIndex) => {
                const cards = cardsAt(messageIndex + 1);
                if (timeline.folded.has(message.id)) return <Fragment key={message.id}>{cards}</Fragment>;
                const executionState = getExecutionChoiceHistoryState(messages, messageIndex);
                const selectedMode = getExecutionSelectionMode(messages, messageIndex);
                const toolContinuation = message.automatic && !message.routineEditFeedback && message.text === "Required tools are connected. Continue my previous request using the details already provided.";
                return (
                <Fragment key={message.id}>
                <li
                  data-author={message.role}
                  className={
                    message.automatic ? "flex justify-center" : message.role === "user"
                      ? "flex justify-end"
                      : "flex items-start gap-3"
                  }
                >
                  {message.automatic ? <p className="whitespace-pre-wrap text-center text-xs leading-5 text-muted-foreground" data-agent-execution-selection={selectedMode ?? undefined} data-agent-auto-continuation={toolContinuation ? true : undefined} data-agent-routine-feedback={message.routineEditFeedback ? true : undefined}>
                    {selectedMode ? `${executionLabels[selectedMode]} selected.` : toolContinuation ? "Tools connected. Continuing your request." : message.text}
                  </p> : <>
                  {message.role === "assistant" && (
                    <AgentAvatar
                      src={agent.agentImage}
                      size={30}
                      className="mt-1 rounded-lg"
                    />
                  )}
                  <div
                    className={
                      message.role === "user"
                        ? "max-w-[88%] sm:max-w-[82%]"
                        : "min-w-0 max-w-[88%]"
                    }
                  >
                    {message.role === "assistant" && (
                      <div className="mb-2 flex min-w-0 items-center gap-2 text-sm">
                        <span className="truncate font-semibold">
                          {agent.name}
                        </span>
                        {message.example && <span className="shrink-0 text-muted-foreground">Example</span>}
                      </div>
                    )}
                    {message.source && <p className="mb-2 text-xs leading-5 text-muted-foreground" data-routine-chat-result={message.source.runId}>Routine: {message.source.name}</p>}
                    {message.role === "user" && (
                      <span className="sr-only">You: </span>
                    )}
                    <div
                      className={
                        message.role === "user"
                          ? styles.userMessage
                          : styles.assistantMessage
                      }
                    >
                      {message.source ? <>
                        <AgentMarkdown text={message.text} />
                        {message.browserLogin && <BrowserLoginCard key={message.browserLogin.id} challenge={message.browserLogin} savedResult={getBrowserLoginResult?.(message.browserLogin.id)} signInOnly
                          superseded={currentLoginMessage?.id !== message.id}
                          disabled={!active || pending || stopping || capacityReached || historyLoading || Boolean(historyError)}
                          onSubmit={onSubmitBrowserLogin} onContinue={onContinueBrowserLogin} />}
                      </> : message.role === "assistant" && !message.example ? (
                        <AgentResponseView
                          initialPrivateLogin={getPrivateLogin?.(message.routine?.id ?? message.browserLogin?.id ?? "")}
                          agentId={agentId}
                          animate={transition.fresh === message.id && !historyLoading}
                          response={{ response: message.text, interaction: message.interaction, routine: message.routine, routineCapture: message.routineCapture, suggestedTools: message.suggestedTools, executionChoice: message.executionChoice, browserLogin: message.browserLogin }}
                          answered={messages.slice(messageIndex + 1).some((next) => next.role === "user" && !next.example)}
                          executionSelectedMode={executionState.selectedMode}
                          executionSuperseded={executionState.superseded}
                          browserLoginSuperseded={currentLoginMessage?.id !== message.id}
                          questionInComposer={Boolean(inputMessage?.interaction && message.id === inputMessage.id)}
                          executionInComposer={Boolean(inputMessage?.executionChoice && message.id === inputMessage.id)}
                          browserLoginInComposer={Boolean(inputMessage?.browserLogin && message.id === inputMessage.id)}
                          routineSuperseded={messages.slice(messageIndex + 1).some((next) => next.role === "assistant" && !next.example && Boolean(next.routine))}
                          disabled={!active || pending || stopping || Boolean(error) || capacityReached || historyLoading || Boolean(historyError)}
                          onSubmit={onSend}
                          onChooseExecution={onChooseExecution}
                          onSubmitBrowserLogin={onSubmitBrowserLogin}
                          browserLoginResult={message.browserLogin ? getBrowserLoginResult?.(message.browserLogin.id) : undefined}
                          onContinueBrowserLogin={onContinueBrowserLogin}
                          onCaptureRoutine={onCaptureRoutine && !editRoutineId ? () => onCaptureRoutine(message.id) : undefined}
                          capturePending={capturePendingId === message.id}
                          captureError={captureError?.sourceMessageId === message.id ? captureError.message : ""}
                        />
                      ) : message.role === "assistant" ? <AgentMarkdown text={message.text} /> : message.text}
                    </div>
                    {message.createdAt && <time dateTime={message.createdAt} className={styles.timestamp}>
                      {new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(message.createdAt))}
                    </time>}
                  </div>
                  </>}
                </li>
                {cards}
                </Fragment>
                );
              })}
            </ol>
            {example && (
              <p className="mt-7 text-center text-[11px] leading-5 text-muted-foreground">
                Illustrative messages. Sending starts a fresh conversation with your agent.
              </p>
            )}
            {(pending || stopping) && (
              <div className="mt-7 flex items-start gap-3 text-sm text-muted-foreground">
                <AgentAvatar
                  src={agent.agentImage}
                  size={30}
                  className="rounded-lg"
                />
                <p role="status" className="flex items-center gap-2 pt-1 leading-6">
                  <LoadingMark />
                  {stopping ? "Stopping…" : "Thinking…"}
                </p>
              </div>
            )}
            {error && (
              <div className="mt-6 rounded-xl border border-border px-4 py-3">
                <p role="alert" className="text-sm leading-6">{error}</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {retryable ? (
                    <>
                      <Button type="button" variant="outline" size="sm" disabled={!active || pending || stopping || retiredRetry} onClick={onRetry} className="gap-2 text-xs">
                        <RotateCcw size={13} aria-hidden="true" /> Retry message
                      </Button>
                      <span className="text-xs leading-5 text-muted-foreground">{retiredRetry ? "Send your task again to choose Cloud Steel or Local Playwright with a fresh method choice." : "You can also send a new message or correction."}</span>
                    </>
                  ) : (
                    <div className="flex flex-col items-start gap-2">
                      <p className="text-xs leading-5 text-muted-foreground">{errorReason === "execution-choice-unavailable"
                        ? "Resend your full task here, then choose an available method."
                        : "Check the connected app for actions that may have completed before repeating. Send a new message or correction to continue."}</p>
                      <Button type="button" variant="outline" size="sm" disabled={!active || pending || stopping} onClick={onNewConversation} className="text-xs">New conversation</Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {syncNotice && <p role="status" className="shrink-0 border-t border-border px-5 py-3 text-xs leading-5 text-muted-foreground sm:px-7">{syncNotice}</p>}
      {historyError && <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 sm:px-7">
        <p role="alert" className="min-w-0 flex-1 text-xs leading-5">{historyError}</p>
        {onReloadHistory && <Button type="button" variant="outline" disabled={historyLoading} onClick={onReloadHistory} className="min-h-11 text-xs">Reload history</Button>}
      </div>}
      {waitingForTools && <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 sm:px-7" data-agent-waiting-tools>
        <p role="status" className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
          {active ? "I’ll continue this request automatically when " : "This request is paused while waiting for "}
          {waitingForTools.requiredTools.map((slug) => INITIAL_TOOL_CATALOG.find((tool) => tool.slug === slug)?.name ?? slug).join(" and ")}
          {active ? waitingForTools.requiredTools.length === 1 ? " is ready." : " are ready." : "."}
        </p>
        {onCancelWaiting && <Button type="button" variant="outline" className="min-h-11 text-xs" onClick={onCancelWaiting}>Cancel waiting task</Button>}
      </div>}
      {capacityReached && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-5 pt-3 sm:px-7">
          <p className="text-xs leading-5 text-muted-foreground">
            This conversation is full. Start a new conversation to continue.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onNewConversation} className="text-xs">
            New conversation
          </Button>
        </div>
      )}
      {editRoutineId && <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-5 pt-3 sm:px-7">
        <p role="status" className="text-xs leading-5 text-muted-foreground">Editing a saved routine</p>
        {onExitRoutineEdit && <Button type="button" variant="outline" className="min-h-11 text-xs" disabled={pending} onClick={onExitRoutineEdit}>Exit edit</Button>}
      </div>}
      <div className={styles.dock}>
      {showJump && !empty && <button type="button" aria-label="Jump to latest message" className={styles.jump}
        onClick={() => { followLatest.current = true; scrollRegion.current?.scrollTo({ top: scrollRegion.current.scrollHeight, behavior: "instant" }); }}>
        <ArrowDown size={17} aria-hidden="true" />
      </button>}
      <ChatComposer
        agentId={agentId}
        allowUploads={!browserSession && !example && !editRoutineId}
        browserSession={browserSession}
        key={agentId}
        active={active}
        pending={pending}
        stopping={stopping}
        correctionAllowed={correctionAllowed}
        onStop={onStop}
        failed={Boolean(error)}
        dirty={dirty}
        capacityReached={capacityReached}
        historyLoading={historyLoading}
        historyUnavailable={Boolean(historyError)}
        promptHistory={example ? [] : messages.filter(message => message.role === "user" && !message.example && !message.automatic && !message.source &&
          (browserSession || !message.browserTarget) && message.text.trim()).map(message => ({ id: message.id, text: message.text }))}
        draft={draft}
        onDraft={onDraft}
        takeRoutineLoginRef={takeRoutineLoginRef}
        onSend={onSend}
        interaction={inputMessage?.interaction}
        executionChoice={inputChoice && !inputChoice.retired ? inputChoice : undefined}
        browserLogin={inputLogin && !inputLogin.retired ? inputLogin : undefined}
        initialPrivateLogin={inputLogin ? getPrivateLogin?.(inputLogin.id) : undefined}
        onChooseExecution={onChooseExecution}
        onSubmitBrowserLogin={onSubmitBrowserLogin}
        browserLoginResult={inputLogin ? getBrowserLoginResult?.(inputLogin.id) : undefined}
        onContinueBrowserLogin={onContinueBrowserLogin}
      />
      </div>
    </div>
  );
}
