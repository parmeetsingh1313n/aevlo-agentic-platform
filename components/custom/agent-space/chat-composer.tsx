"use client";
import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, CornerDownLeft, History, LockKeyhole, MessageSquare, Square } from "lucide-react";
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
type PromptHistoryEntry = { id: number; text: string };
export function ChatComposer({
  browserSession = false,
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
  promptHistory = [],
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
  browserSession?: boolean;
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
  promptHistory?: readonly PromptHistoryEntry[];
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
  const messageId = browserSession ? "browser-agent-message" : "agent-message";
  const helpId = browserSession ? "browser-composer-help" : "composer-help";
  const textarea = useRef<HTMLTextAreaElement>(null);
  const promptNavigation = useRef<{ history: readonly PromptHistoryEntry[]; index: number; draft: string; value: string } | null>(null);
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
    promptNavigation.current = null;
    onDraft("");
    if (textarea.current) textarea.current.style.height = "auto";
  }
  function recallPrompt(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
      || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !active || historyLoading || historyUnavailable) return false;
    const input = event.currentTarget;
    if (input.selectionStart !== input.selectionEnd) return false;
    let navigation = promptNavigation.current;
    if (navigation && navigation.value !== draft) {
      promptNavigation.current = null;
      navigation = null;
    }
    // Quiet history refreshes can add or prune turns without replacing the unsent draft.
    if (navigation && (navigation.history.length !== promptHistory.length
      || navigation.history.some((entry, index) => entry.id !== promptHistory[index]?.id || entry.text !== promptHistory[index]?.text))) {
      const currentId = navigation.history[navigation.index]?.id;
      const index = promptHistory.findIndex(entry => entry.id === currentId);
      navigation = { ...navigation, history: promptHistory, index: index < 0 ? promptHistory.length : index };
      promptNavigation.current = navigation;
    }
    if ((!navigation && (!promptHistory.length || event.key === "ArrowDown" || draft.slice(0, input.selectionStart).includes("\n")))
      || (!promptHistory.length && event.key === "ArrowUp")) return false;
    navigation ??= { history: promptHistory, index: promptHistory.length, draft, value: draft };
    const index = event.key === "ArrowUp" ? Math.max(0, navigation.index - 1) : Math.min(promptHistory.length, navigation.index + 1);
    const value = index === promptHistory.length ? navigation.draft : promptHistory[index].text;
    promptNavigation.current = index === promptHistory.length ? null : { ...navigation, index, value };
    onDraft(value);
    requestAnimationFrame(() => {
      const current = textarea.current;
      if (!current || current.value !== value) return;
      current.setSelectionRange(value.length, value.length);
      current.style.height = "auto";
      current.style.height = `${Math.min(current.scrollHeight, 144)}px`;
    });
    return true;
  }
  return (
    <div className={dockStyles.wrap} data-live={browserSession}>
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
        aria-label={browserSession ? "Browser command" : "Agent conversation"}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className={`${styles.composer}${inputId ? ` ${dockStyles.joinedComposer}` : ""}`}
      >
        <label htmlFor={messageId} className="sr-only">
          {browserSession ? "Send a browser command" : "Message your agent"}
        </label>
        <textarea
          id={messageId}
          ref={textarea}
          rows={browserSession ? 1 : 2}
          value={draft}
          disabled={!active}
          maxLength={MAX_PREVIEW_MESSAGE_LENGTH}
          placeholder={
            active
              ? pending && correctionAllowed ? "Change the current task…" : browserSession ? "Give a browser instruction…" : "Message your agent…"
              : "Resume the conversation to write a message"
          }
          aria-describedby={helpId}
          onChange={(event) => {
            promptNavigation.current = null;
            onDraft(event.target.value);
            event.target.style.height = "auto";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 144)}px`;
          }}
          onKeyDown={(event) => {
            if (recallPrompt(event)) {
              event.preventDefault();
              return;
            }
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
        <div className={dockStyles.controls}>
          <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LockKeyhole size={13} aria-hidden="true" />
            {stopping ? "Stopping…" : historyLoading ? "Loading saved history" : historyUnavailable ? "History needs a reload" : pending ? "Awaiting reply" : browserSession ? "Session chat" : "Saved with this agent"}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {!draft && !pending && !stopping && promptHistory.length > 0 && <Button type="button" variant="ghost" size="icon"
              disabled={!active || historyLoading || historyUnavailable} title="Reuse last prompt" aria-label="Reuse last prompt"
              onClick={() => { onDraft(promptHistory[promptHistory.length - 1].text); textarea.current?.focus(); }}>
              <History size={16} aria-hidden="true" />
            </Button>}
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
              className={dockStyles.send}
            >
              <ArrowUp className="size-5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </form>
      </div>
      <div
        id={helpId}
        className={dockStyles.hint}
      >
        <span>
          {browserSession ? pending && correctionAllowed ? "A new instruction stops the current task first." : "Close the session to save a summary in chat." : dirty
            ? "Save your configuration changes to use them in replies."
            : "Replies use your saved instructions. Recent chat restores when you return."}
        </span>
        {!browserSession && <span className={dockStyles.keys}>
          <CornerDownLeft size={12} aria-hidden="true" />
          Send <span className="mx-1">·</span> ↑ / ↓ history <span className="mx-1">·</span> Shift + Enter for a new line
        </span>}
      </div>
    </div>
  );
}
