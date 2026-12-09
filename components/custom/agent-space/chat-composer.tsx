"use client";
import { useRef, useState } from "react";
import { ArrowUp, CornerDownLeft, LockKeyhole, MessageSquare, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_PREVIEW_MESSAGE_LENGTH } from "@/lib/agent-preview";
import type { AgentInteraction } from "@/lib/agent-interaction";
import type { ExecutionChoice, ExecutionMode } from "@/lib/agent-execution-choice";
import type { BrowserLoginChallenge } from "@/lib/browser-login-types";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { AgentQuestionCard } from "./agent-question-card";
import { ExecutionChoiceCard } from "./execution-choice-card";
import { BrowserLoginCard } from "./browser-login-card";
import styles from "./agent-space.module.css";
import dockStyles from "./chat-composer.module.css";
export function ChatComposer({
  active,
  pending,
  stopping = false,
  correctionAllowed = false,
  onStop,
  failed,
  dirty,
  capacityReached,
  historyLoading = false,
  historyUnavailable = false,
  draft,
  onDraft,
  onSend,
  interaction,
  executionChoice,
  browserLogin,
  onChooseExecution,
  onSubmitBrowserLogin,
  browserLoginResult,
  onContinueBrowserLogin,
}: {
  active: boolean;
  pending: boolean;
  stopping?: boolean;
  correctionAllowed?: boolean;
  onStop?: () => void;
  failed: boolean;
  dirty: boolean;
  capacityReached: boolean;
  historyLoading?: boolean;
  historyUnavailable?: boolean;
  draft: string;
  onDraft: (value: string) => void;
  onSend: (text: string) => boolean;
  interaction?: AgentInteraction;
  executionChoice?: ExecutionChoice;
  browserLogin?: BrowserLoginChallenge;
  onChooseExecution?: (choiceId: string, mode: ExecutionMode) => boolean;
  onSubmitBrowserLogin?: SubmitBrowserLogin;
  browserLoginResult?: BrowserLoginSubmission;
  onContinueBrowserLogin?: (id: string) => boolean;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [dismissedInputKey, setDismissedInputKey] = useState<string | null>(null);
  const inputId = browserLogin?.id ?? executionChoice?.id ?? interaction?.id;
  const inputKey = inputId ? `${browserLogin ? "login" : executionChoice ? "execution" : "questions"}:${inputId}` : null;
  const inputDismissed = Boolean(inputKey && inputKey === dismissedInputKey);
  const inputDisabled = !active || pending || stopping || failed || capacityReached || historyLoading || historyUnavailable;
  const dismissInput = () => {
    setDismissedInputKey(inputKey);
    textarea.current?.focus({ preventScroll: true });
  };
  const sendDisabled = !active || stopping || (pending && !correctionAllowed) || capacityReached || historyLoading || historyUnavailable || !draft.trim();
  const sendLabel = pending && correctionAllowed ? "Stop and send" : "Send message";
  function submit() {
    if (sendDisabled) return;
    if (!onSend(draft)) return;
    onDraft("");
    if (textarea.current) textarea.current.style.height = "auto";
  }
  return (
    <div className="shrink-0 px-4 pt-3 pb-4 sm:px-7">
      <div className={inputId ? dockStyles.withQuestions : undefined} data-agent-input-dock={inputId} data-agent-question-dock={interaction?.id}>
      {inputId && <>
        {inputDismissed && <button type="button" className={dockStyles.reopen} onClick={() => setDismissedInputKey(null)} aria-expanded={false}>
          <MessageSquare size={15} aria-hidden="true" /> {browserLogin ? "Show sign-in card" : executionChoice ? "Choose how to run this task" : "Answer the agent’s questions"}
        </button>}
        <div hidden={inputDismissed}>
          {browserLogin ? <BrowserLoginCard key={browserLogin.id} challenge={browserLogin} savedResult={browserLoginResult} docked disabled={inputDisabled || inputDismissed} onSubmit={onSubmitBrowserLogin} onContinue={onContinueBrowserLogin} onDismiss={dismissInput} />
            : executionChoice ? <ExecutionChoiceCard key={executionChoice.id} choice={executionChoice} docked disabled={inputDisabled || inputDismissed} onChoose={onChooseExecution} onDismiss={dismissInput} />
            : interaction && <AgentQuestionCard interaction={interaction} docked disabled={inputDisabled || inputDismissed} onSubmit={onSend} onDismiss={dismissInput} />}
        </div>
      </>}
      <form
        aria-label="Agent conversation"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className={`${styles.composer}${inputId ? ` ${dockStyles.joinedComposer}` : ""}`}
      >
        <label htmlFor="agent-message" className="sr-only">
          Message your agent
        </label>
        <textarea
          id="agent-message"
          ref={textarea}
          rows={2}
          value={draft}
          disabled={!active}
          maxLength={MAX_PREVIEW_MESSAGE_LENGTH}
          placeholder={
            active
              ? "Message your agent…"
              : "Resume the conversation to write a message"
          }
          aria-describedby="composer-help"
          onChange={(event) => {
            onDraft(event.target.value);
            event.target.style.height = "auto";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 144)}px`;
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
          className="max-h-36 min-h-12 w-full resize-none bg-transparent px-4 pt-3 text-base leading-7 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-3 pt-1 pb-3">
          <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LockKeyhole size={13} aria-hidden="true" />
            {stopping ? "Stopping…" : historyLoading ? "Loading saved history" : historyUnavailable ? "History needs a reload" : pending ? "Awaiting reply" : "Saved for 3 days"}
          </span>
          <div className="ml-auto flex items-center gap-3">
            {draft.length > 3200 && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {draft.length} / 4000
              </span>
            )}
            {(pending || stopping) && correctionAllowed && onStop && (
              <Button
                type="button"
                variant="outline"
                disabled={!active || stopping}
                onClick={onStop}
                className="min-h-11 gap-2 rounded-xl text-xs motion-reduce:transition-none"
              >
                <Square size={14} aria-hidden="true" /> Stop
              </Button>
            )}
            <Button
              type="submit"
              size="icon-lg"
              disabled={sendDisabled}
              aria-label={sendLabel}
              title={sendLabel}
              className="size-11 rounded-xl motion-reduce:transition-none"
            >
              <ArrowUp className="size-5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </form>
      </div>
      <div
        id="composer-help"
        className="mt-2.5 flex items-center justify-between gap-3 text-[11px] leading-4 text-muted-foreground"
      >
        <span>
          {dirty
            ? "Save your configuration changes to use them in replies."
            : "Replies use your saved instructions. Recent chat restores when you return."}
        </span>
        <span className="hidden shrink-0 items-center gap-1.5 md:flex">
          <CornerDownLeft size={12} aria-hidden="true" />
          Send <span className="mx-1">·</span> Shift + Enter for a new line
        </span>
      </div>
    </div>
  );
}
