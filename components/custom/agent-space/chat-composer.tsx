"use client";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, CornerDownLeft, FileText, History, LoaderCircle, MessageSquare, Plus, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_PREVIEW_MESSAGE_LENGTH } from "@/lib/agent-preview";
import type { AgentInteraction } from "@/lib/agent-interaction";
import type { ExecutionChoice, ExecutionMode } from "@/lib/agent-execution-choice";
import type { BrowserLoginChallenge } from "@/lib/browser-login-types";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { knowledgeAccept, MAX_CHAT_FILES, MAX_CHAT_UPLOAD_BYTES, MAX_DOCUMENT_QUESTION } from "@/lib/knowledge-files";
import { uploadKnowledgeFile } from "./knowledge-upload";
import { AgentQuestionCard } from "./agent-question-card";
import { ExecutionChoiceCard } from "./execution-choice-card";
import { BrowserLoginCard } from "./browser-login-card";
import styles from "./agent-space.module.css";
import dockStyles from "./chat-composer.module.css";
type PromptHistoryEntry = { id: number; text: string };

function fitDraft(input: HTMLTextAreaElement) {
  // Let the CSS max-height handle the cap, including short mobile viewports.
  const scroll = input.scrollTop;
  input.style.height = "auto";
  if (input.value) input.style.height = `${input.scrollHeight}px`;
  input.scrollTop = scroll;
}

export function ChatComposer({
  agentId,
  allowUploads = true,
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
  agentId: string;
  allowUploads?: boolean;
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
  onSend: (text: string, documentIds?: string[]) => boolean;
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
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadRequest = useRef<AbortController | null>(null);
  const promptNavigation = useRef<{ history: readonly PromptHistoryEntry[]; index: number; draft: string; value: string } | null>(null);
  const [dismissedInputKey, setDismissedInputKey] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<{ documentId: string; name: string; size: number }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ message: string; kind: "status" | "alert" } | null>(null);
  const inputId = browserLogin?.id ?? executionChoice?.id ?? interaction?.id;
  const inputKey = inputId ? `${browserLogin ? "login" : executionChoice ? "execution" : "questions"}:${inputId}` : null;
  const inputDismissed = Boolean(inputKey && inputKey === dismissedInputKey);
  const inputDisabled = !active || pending || stopping || failed || capacityReached || historyLoading || historyUnavailable;
  const canUpload = allowUploads && !browserSession && !!agentId;
  const uploadDisabled = !active || pending || stopping || capacityReached || historyLoading || historyUnavailable || uploading;
  const dismissInput = () => {
    setDismissedInputKey(inputKey);
    textarea.current?.focus({ preventScroll: true });
  };
  const text = draft.trim();
  const explicit = /^\/docs(?:\s|$)/i.test(text);
  const documents = uploadedFiles.length > 0 || (canUpload && explicit);
  const question = text.replace(/^\/docs(?:\s+|$)/i, "");
  const review = explicit && !uploadedFiles.length && /^(?:approve|cancel) [\da-f-]{36} /i.test(question);
  const limit = documents && !review ? MAX_DOCUMENT_QUESTION : MAX_PREVIEW_MESSAGE_LENGTH;
  const length = documents && !review ? question.length : draft.length;
  const sendDisabled = !active || stopping || uploading || (pending && !correctionAllowed) || capacityReached ||
    historyLoading || historyUnavailable || !text || length > limit || (uploadedFiles.length > 0 && pending);
  const sendLabel = pending && correctionAllowed ? "Stop and send" : "Send message";
  const progress = stopping ? "Stopping…" : historyLoading ? "Loading saved history" :
    historyUnavailable ? "History needs a reload" : pending ? "Awaiting reply" : "";

  useLayoutEffect(() => {
    if (textarea.current) fitDraft(textarea.current);
  }, [draft]);

  useEffect(() => {
    const input = textarea.current;
    if (!input) return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === input.clientWidth) return;
      width = input.clientWidth;
      fitDraft(input);
    });
    observer.observe(input);
    return () => {
      observer.disconnect();
      uploadRequest.current?.abort();
    };
  }, []);

  async function uploadFiles(files: File[]) {
    if (!canUpload || uploadDisabled || uploadRequest.current) return;
    if (files.length + uploadedFiles.length > MAX_CHAT_FILES) {
      setUploadStatus({ kind: "alert", message: `Attach up to ${MAX_CHAT_FILES} files per message.` });
      return;
    }
    if (files.reduce((total, file) => total + file.size, uploadedFiles.reduce((size, file) => size + file.size, 0)) > MAX_CHAT_UPLOAD_BYTES) {
      setUploadStatus({ kind: "alert", message: "Attachments can total up to 50 MB per message." });
      return;
    }
    const controller = new AbortController();
    uploadRequest.current = controller;
    setUploading(true);
    const errors: string[] = [];
    try {
      for (const [index, file] of files.entries()) {
        setUploadStatus({ kind: "status", message: `Uploading ${file.name} (${index + 1}/${files.length})…` });
        try {
          const { documentId } = await uploadKnowledgeFile(agentId, file, controller.signal);
          if (controller.signal.aborted) return;
          setUploadedFiles(current => current.some(item => item.documentId === documentId)
            ? current : [...current, { name: file.name, documentId, size: file.size }]);
        } catch (error) {
          if (controller.signal.aborted) return;
          errors.push(file.name + " — " + (error instanceof Error ? error.message : "Upload failed."));
        }
      }
      setUploadStatus(errors.length ? { kind: "alert", message: errors[0] +
        (errors.length > 1 ? ` (${errors.length} files failed)` : "") } : null);
    } finally {
      uploadRequest.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }

  function submit() {
    if (sendDisabled || uploadRequest.current) return;
    const message = documents && !explicit ? `/docs ${text}` : draft;
    const accepted = uploadedFiles.length ? onSend(message, uploadedFiles.map(file => file.documentId)) : onSend(message);
    if (!accepted) return;
    promptNavigation.current = null;
    setUploadedFiles([]);
    setUploadStatus(null);
    onDraft("");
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
    // Preserve native cursor movement inside long, soft-wrapped paragraphs.
    if (!navigation && input.selectionStart > 0) {
      const minHeight = parseFloat(getComputedStyle(input).minHeight);
      if (minHeight > 0 && input.scrollHeight > minHeight + 1) return false;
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
      current.scrollTop = current.scrollHeight;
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
        {canUpload && <input
          hidden
          ref={fileInput}
          type="file"
          multiple
          accept={knowledgeAccept}
          onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) void uploadFiles(files);
          }}
        />}
        {uploadedFiles.length > 0 && <ul className={dockStyles.attachments} aria-label="Files saved to Knowledge">
          {uploadedFiles.map(({ name, documentId }) => <li className={dockStyles.attachment} key={documentId}>
            <FileText size={16} aria-hidden="true" />
            <span title={name}>{name}</span>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${name} from message`}
              title="Remove from message and keep in Knowledge"
              onClick={() => {
                setUploadedFiles(current => current.filter(item => item.documentId !== documentId));
                textarea.current?.focus();
              }}>
              <X aria-hidden="true" />
            </Button>
          </li>)}
        </ul>}
        <div className={dockStyles.inputRow}>
          {canUpload && <Button type="button" variant="ghost" size="icon"
            disabled={uploadDisabled} title="Upload to Knowledge · PDF, Office, images or text · 25 MB each, 50 MB per message" aria-label="Upload file"
            onClick={() => fileInput.current?.click()}>
            {uploading ? <LoaderCircle className="size-5 animate-spin" aria-hidden="true" /> : <Plus className="size-5" aria-hidden="true" />}
          </Button>}
          <textarea
            id={messageId}
            ref={textarea}
            rows={1}
            value={draft}
            disabled={!active}
            maxLength={MAX_PREVIEW_MESSAGE_LENGTH}
            placeholder={
              active
                ? pending && correctionAllowed ? "Change the current task…" : browserSession ? "Give a browser instruction…" : "Message your agent…"
                : "Resume the conversation to write a message"
            }
            aria-describedby={helpId}
            aria-invalid={length > limit || undefined}
            onChange={(event) => {
              promptNavigation.current = null;
              onDraft(event.target.value);
              if (uploadStatus?.kind === "alert") setUploadStatus(null);
            }}
            onKeyDown={(event) => {
              if (recallPrompt(event)) {
                event.preventDefault();
                return;
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                submit();
              }
            }}
            className="bg-transparent text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          {!draft && !pending && !stopping && promptHistory.length > 0 && <Button type="button" variant="ghost" size="icon"
            disabled={!active || historyLoading || historyUnavailable} title="Reuse last prompt" aria-label="Reuse last prompt"
            onClick={() => { onDraft(promptHistory[promptHistory.length - 1].text); textarea.current?.focus(); }}>
            <History className="size-4" aria-hidden="true" />
          </Button>}
          {(pending || stopping) && correctionAllowed && onStop && (
            <Button type="button" variant="outline" size="icon" title="Stop" aria-label="Stop"
              disabled={!active || stopping} onClick={onStop}>
              <Square className="size-4 fill-current" aria-hidden="true" />
            </Button>
          )}
          <Button type="submit" size="icon-lg" disabled={sendDisabled}
            aria-label={sendLabel} title={sendLabel} className={dockStyles.send}>
            <ArrowUp className="size-5" aria-hidden="true" />
          </Button>
        </div>
      </form>
      </div>
      {progress && <p role="status" className={dockStyles.notice}>{progress}</p>}
      {uploadStatus && <p role={uploadStatus.kind} className={dockStyles.notice}>{uploadStatus.message}</p>}
      {length > limit * .8 && <p role={length > limit ? "alert" : "status"} className={dockStyles.notice}>
        {limit === MAX_DOCUMENT_QUESTION ? "Document question" : "Message"} · {length} / {limit}
      </p>}
      <div id={helpId} className={dockStyles.hint}>
        <span>
          {uploadedFiles.length ? "Saved to Knowledge. This question uses only the attached files." :
            browserSession ? pending && correctionAllowed ? "A new instruction stops the current task first." : "Close the session to save a summary in chat." : dirty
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
