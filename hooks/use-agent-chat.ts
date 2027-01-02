"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  agentPreviewReducer,
  createAgentPreview,
  getPreviewMessageContent,
  isRetiredExecutionRetry,
  MAX_ASSISTANT_MESSAGE_LENGTH,
  type AgentPreviewAction,
  type PreviewMessage,
} from "@/lib/agent-preview";
import { parseAgentInteraction } from "@/lib/agent-interaction";
import { parseRoutineProposal, parseDisplaySuggestions } from "@/lib/agent-routine";
import { browserTimezone } from "@/lib/routine-timezone";
import { continuationToolsReady, parseAgentContinuation, type AgentContinuation } from "@/lib/agent-continuation-client";
import type { ToolsSnapshot } from "@/lib/agent-tools-client";
import { parseRoutineFeedbackEvent, routineFeedbackDraft, ROUTINE_EDIT_FEEDBACK_EVENT, type RoutineFeedbackEvent } from "@/lib/agent-routine-feedback-client";
import { useAgentTools } from "./use-agent-tools";
import { EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, getFailedExecutionSelection, isExecutionChoiceExpired, parseChatHistorySnapshot, splitChatMessages, type ChatHistorySnapshot } from "@/lib/agent-chat-history";
import { parseExecutionChoice, executionSelectionText, isRetiredExecutionMode, type ExecutionMode } from "@/lib/agent-execution-choice";
import { parseBrowserLoginChallenge, parseBrowserLoginPage, type BrowserLoginPage, type HistoricalBrowserLoginChallenge } from "@/lib/browser-login-types";
import { parseBrowserSession } from "@/lib/browser-client";
import type { BrowserTarget } from "@/lib/browser-types";
import { useBrowser } from "@/components/custom/agent-space/browser-provider";
import { browserRoutineCaptureProposal, parseBrowserRoutineCapture } from "@/lib/routine-capture";
import { prepareCredentialSafeMessage, type BrowserCredentialPrefill } from "@/lib/credential-privacy";
import { parsePrivateLogin, type PrivateLogin } from "@/lib/private-login";

export type BrowserLoginSubmission = ({ ok: true; verificationRequired: boolean; continued: boolean; page?: BrowserLoginPage | null; message?: string } | { ok: false; error: string; unavailable?: boolean }) & { browserClosed?: string };
export type GetBrowserLoginResult = (id: string) => BrowserLoginSubmission | undefined;
export type SubmitBrowserLogin = (challenge: HistoricalBrowserLoginChallenge, username: string, password: string, clearCredentials: () => void, captcha?: string, rememberLogin?: boolean) => Promise<BrowserLoginSubmission>;
export const BROWSER_LOGIN_CONTINUE_TEXT = "Continue my original task using the selected browser and verify the current page.";

/** Routine sign-in cards grant no routine authority and retire after a new user turn. */
export function getCurrentBrowserLoginMessage(messages: PreviewMessage[]) {
  const index = messages.findLastIndex(message => !message.example && message.role === "assistant" && Boolean(message.browserLogin));
  const message = messages[index];
  if (!message?.browserLogin || isRetiredExecutionMode(message.browserLogin.provider) || message.browserLogin.retired) return undefined;
  if (messages.slice(index + 1).some(next => !next.example && !next.source && (!message.source || next.role === "user"))) return undefined;
  return message;
}

const replyError = "We couldn’t get a reply. Retry or send a new message.";
const unconfirmedResult = "We couldn’t confirm the result. Check any connected service for completed actions before repeating this task. You can send a new message.";
const browserDraftKey = (target: BrowserTarget) => `${target.provider}:${target.sessionId}`;

/** An immediate request lock also protects two sends before React has rendered pending state. */
export function createAgentChatSession(agentId: string, fetcher: typeof fetch = (...args) => fetch(...args), persistHistory = false) {
  let state: ReturnType<typeof createAgentPreview> & { sessionId?: string; revision?: string; editRoutineId?: string; waitingForTools?: AgentContinuation;
    historyLoading: boolean; historyError: string; recoveredDraft: string; recoveredBrowserDrafts: Record<string, string>;
    syncNotice: string; browserLoginPending: boolean; stopping: boolean; errorReason?: "execution-choice-unavailable" } = {
      ...createAgentPreview(), ...(persistHistory ? { messages: [], example: false } : {}),
      historyLoading: persistHistory, historyError: "", recoveredDraft: "", recoveredBrowserDrafts: {}, syncNotice: "", browserLoginPending: false, stopping: false,
    };
  let historyRevision: string | undefined;
  let historyRead: Promise<boolean> | null = null;
  let historyWrite = false;
  let historyGeneration = 0;
  let request: AbortController | null = null;
  // Never put sign-in values in the preview reducer, a history snapshot or
  // a pending request body. A method choice can span two HTTP requests.
  let pendingLogin: { value: PrivateLogin; target?: BrowserTarget; recipient?: string } | undefined;
  let loginExpiry: ReturnType<typeof setTimeout> | undefined;
  function clearPrivateLogin() {
    pendingLogin = undefined;
    clearTimeout(loginExpiry);
  }
  function holdLogin(value: PrivateLogin, target?: BrowserTarget) {
    clearPrivateLogin();
    pendingLogin = { value, target };
    loginExpiry = setTimeout(() => {
      clearPrivateLogin();
      state = { ...state }; publish();
    }, 300_000);
    loginExpiry.unref?.();
  }
  let activeRequestId: string | undefined;
  let stopRequest: Promise<boolean> | null = null;
  let loginRequest: AbortController | null = null;
  let captureRead: { sourceId: number; revision: string; promise: Promise<import("@/lib/agent-routine").RoutineProposal | null> } | null = null;
  const claimedLogins = new Set<string>();
  // Component remounts may move a submitted card into history. Keep only a
  // small per-session display cache; it is never serialized or sent to models.
  const loginResults = new Map<string, BrowserLoginSubmission>();
  function rememberLoginResult(id: string, result: BrowserLoginSubmission) {
    const closed = loginResults.get(id)?.browserClosed;
    loginResults.delete(id);
    loginResults.set(id, closed ? { ...result, browserClosed: closed } : result);
    if (loginResults.size > 8) loginResults.delete(loginResults.keys().next().value!);
  }
  let unavailableChoiceId: string | undefined;
  const claimedContinuations = new Set<string>();
  let waitForReadinessChange = false;
  let readinessAtResume: ToolsSnapshot["state"] | null = null;
  const reportedRoutineIssues = new Set<string>();
  let queuedRoutineFeedback: RoutineFeedbackEvent | undefined;
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach((listener) => listener());
  function recoverDraft(text: string, target?: BrowserTarget) {
    state = target
      ? { ...state, recoveredBrowserDrafts: { ...state.recoveredBrowserDrafts, [browserDraftKey(target)]: text } }
      : { ...state, recoveredDraft: text };
  }
  function consumeRecoveredDraft(target?: BrowserTarget) {
    if (target) {
      const key = browserDraftKey(target);
      if (!state.recoveredBrowserDrafts[key]) return;
      const recoveredBrowserDrafts = { ...state.recoveredBrowserDrafts };
      delete recoveredBrowserDrafts[key];
      state = { ...state, recoveredBrowserDrafts };
    } else {
      if (!state.recoveredDraft) return;
      state = { ...state, recoveredDraft: "" };
    }
    publish();
  }
  function currentExecutionChoice(messages: typeof state.messages) {
    const turns = messages.filter(message => !message.source && !message.example);
    const latest = turns.at(-1), previous = turns.at(-2);
    if (latest?.role === "assistant" && latest.executionChoice) return latest;
    if (latest?.role === "user" && latest.automatic && !latest.routineEditFeedback && previous?.role === "assistant" &&
      previous.executionChoice?.options.some(option => latest.text === executionSelectionText(option.id))) return previous;
  }
  function markChoiceUnavailable(choiceId: string) {
    unavailableChoiceId = choiceId;
    state = { ...state, pending: false, error: EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, retryable: false,
      errorReason: "execution-choice-unavailable", recoveredDraft: "", syncNotice: "", notice: EXECUTION_CHOICE_UNAVAILABLE_MESSAGE };
    publish();
  }
  function restore(history: ChatHistorySnapshot, notice = "", syncNotice = state.syncNotice) {
    if (history.sessionId && state.sessionId && history.sessionId !== state.sessionId) {
      clearPrivateLogin();
      unavailableChoiceId = undefined;
      loginResults.clear();
      queuedRoutineFeedback = undefined;
      reportedRoutineIssues.clear();
      state = { ...state, recoveredDraft: "", recoveredBrowserDrafts: {} };
    }
    historyRevision = history.revision;
    activeRequestId = history.pending ? history.pendingRequestId : undefined;
    const card = currentExecutionChoice(history.messages);
    // A newer authoritative execution takes precedence over a local rejection.
    // In particular, never hide uncertainty after another tab dispatched work.
    if (card?.executionChoice?.id !== unavailableChoiceId || history.pending ||
      history.error && !history.retryable || history.editRoutineId) unavailableChoiceId = undefined;
    const safelyFailedSelection = getFailedExecutionSelection(history);
    const latest = history.messages.findLast(message => !message.source && !message.example);
    if (!history.pending && history.error && history.retryable && !history.editRoutineId &&
      latest?.role === "user" && card?.executionChoice && (isExecutionChoiceExpired(card) || !safelyFailedSelection))
      unavailableChoiceId = card.executionChoice.id;
    const unavailable = !history.pending && Boolean(unavailableChoiceId && card?.executionChoice?.id === unavailableChoiceId);
    state = { ...state, sessionId: history.sessionId ?? state.sessionId, revision: history.revision,
      messages: history.messages, example: false, pending: history.pending,
      error: unavailable ? EXECUTION_CHOICE_UNAVAILABLE_MESSAGE : history.error, retryable: unavailable ? false : history.retryable,
      errorReason: unavailable ? "execution-choice-unavailable" : undefined, syncNotice, editRoutineId: history.editRoutineId,
      waitingForTools: history.waitingForTools, capacityReached: false,
      historyLoading: false, historyError: "", notice: notice || (history.pending ? "A saved request is still awaiting its result." : "Saved conversation loaded.") };
    publish();
  }
  async function loadHistory(quiet = false) {
    if (!persistHistory || request || loginRequest || stopRequest || historyRead || historyWrite) return historyRead ?? false;
    const generation = historyGeneration;
    if (!quiet) { state = { ...state, historyLoading: true, historyError: "" }; publish(); }
    historyRead = (async () => {
      try {
        const response = await fetcher(`/api/agent/chat/history?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store" });
        const body = await response.json();
        const history = parseChatHistorySnapshot(body?.history);
        if (generation !== historyGeneration || request || loginRequest || stopRequest) return false;
        if (!response.ok || !history) throw new Error("History is unavailable.");
        // Polling must leave an explicitly viewed example in place until a live send.
        if (quiet && state.example && !history.messages.length && history.sessionId === state.sessionId) { historyRevision = history.revision; return true; }
        if (quiet && !state.historyError && !state.historyLoading && history.revision === historyRevision && history.pending === state.pending && history.error === state.error) return true;
        restore(history);
        return true;
      } catch {
        if (generation === historyGeneration && !request) {
          state = { ...state, historyLoading: false, historyError: "Saved history could not be loaded. Reload history before sending to keep your conversation in sync." };
          publish();
        }
        return false;
      } finally { historyRead = null; }
    })();
    return historyRead;
  }
  async function changeHistory(method: "DELETE" | "PATCH", resumeSessionId?: string) {
    if (!persistHistory || request || loginRequest || stopRequest || historyWrite || state.historyLoading || !historyRevision) return false;
    if (resumeSessionId && (resumeSessionId === state.sessionId || state.pending || state.stopping || state.historyError)) return false;
    historyWrite = true;
    clearPrivateLogin();
    historyGeneration++;
    state = { ...state, historyLoading: true, historyError: "" }; publish();
    try {
      const response = await fetcher("/api/agent/chat/history", { method, cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, expectedRevision: historyRevision,
          ...(resumeSessionId ? { resumeSessionId } : method === "PATCH" ? { exitRoutineEdit: true } : {}) }) });
      const body = await response.json();
      const history = parseChatHistorySnapshot(body?.history);
      if (!history) throw new Error("History is unavailable.");
      if (response.ok && resumeSessionId && history.sessionId !== resumeSessionId) throw new Error("Unexpected conversation.");
      const notice = response.ok ? resumeSessionId ? "Saved conversation reopened." : method === "DELETE" ? "New conversation. Earlier chats stay available as context and in History." : "Routine editing ended." : "The saved conversation changed. Review the latest messages before continuing.";
      if (response.ok && method === "DELETE") {
        unavailableChoiceId = undefined;
        loginResults.clear();
        state = { ...state, recoveredDraft: "", recoveredBrowserDrafts: {} };
      }
      restore(history, notice, response.ok ? "" : notice);
      if (response.ok && method === "DELETE") { queuedRoutineFeedback = undefined; reportedRoutineIssues.clear(); }
      return response.ok;
    } catch {
      state = { ...state, historyLoading: false, historyError: "This change could not be confirmed. Reload history before continuing." }; publish();
      return false;
    } finally { historyWrite = false; }
  }
  function update(action: AgentPreviewAction, continuation?: AgentContinuation) {
    const next = agentPreviewReducer(state, action, persistHistory);
    if (next === state) return false;
    if (action.type === "clear" || action.type === "example") { unavailableChoiceId = undefined; loginResults.clear(); }
    state = { ...state, ...next, errorReason: action.type === "toggle" ? state.errorReason : undefined,
      syncNotice: action.type === "toggle" ? state.syncNotice : "", waitingForTools: action.type === "reply" ? continuation :
      ["clear", "example", "fail"].includes(action.type) ? undefined : state.waitingForTools };
    if (action.type === "reply") { waitForReadinessChange = false; readinessAtResume = null; }
    listeners.forEach((listener) => listener());
    return true;
  }
  async function execute(controller: AbortController, requestId: string, continuationId?: string, selection?: { choiceId: string; mode: ExecutionMode }, steeringRequestId?: string) {
    let confirmed = false;
    // Routine edit requests only collect details and produce drafts. They never
    // dispatch connected actions, so a lost reply can be retried safely.
    const editingRoutineId = continuationId ? undefined : state.editRoutineId;
    const failUnconfirmed = () => update({ type: "fail",
      error: editingRoutineId ? "We couldn’t read the routine edit reply. Retry to continue editing." : unconfirmedResult,
      retryable: Boolean(editingRoutineId) });
    // Example text is display-only and never forms part of the actual prompt.
    const context = persistHistory ? splitChatMessages(state.messages, true).active : state.messages;
    const messages = context.filter((message) => !message.example && !message.source)
      .map((message) => ({ role: message.role, content: getPreviewMessageContent(message) }));
    try {
      const timezone = browserTimezone();
      const { browserTarget, documentIds } = context.findLast(message => !message.source) ?? {};
      const response = await fetcher("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(selection ? { agentId, executionChoiceId: selection.choiceId, executionMode: selection.mode } : continuationId ? { agentId, continuationId } : { agentId, messages, timezone,
          ...(browserTarget ? { browserTarget } : {}),
          ...(documentIds ? { documentIds } : {}),
          ...(state.editRoutineId ? { editRoutineId: state.editRoutineId } : {}), ...(steeringRequestId && !state.editRoutineId ? { steeringRequestId } : {}),
          ...(state.messages.at(-1)?.routineEditFeedback ? { routineEditFeedback: state.messages.at(-1)?.routineEditFeedback } : {}) }),
          requestId, ...(persistHistory ? { historyRevision } : {}) }),
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json();
      if (request !== controller) return;
      const result = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const history = persistHistory ? parseChatHistorySnapshot(result.history) : null;
      // Gateways can return 5xx while the original handler is still running.
      // Keep its ID for an explicit Stop unless saved history confirms exit.
      if (history || response.status < 500) activeRequestId = undefined;
      if (result.code === "EXECUTION_CHOICE_UNAVAILABLE" && selection) {
        unavailableChoiceId = selection.choiceId;
        if (history) {
          const currentChoice = currentExecutionChoice(history.messages)?.executionChoice;
          const replaced = currentChoice?.id !== selection.choiceId;
          const notice = replaced ? "The saved conversation changed. The previous method choice was not started. Review the latest messages before continuing." : EXECUTION_CHOICE_UNAVAILABLE_MESSAGE;
          restore(history, notice, replaced ? notice : "");
        }
        else markChoiceUnavailable(selection.choiceId);
        return;
      }
      if (persistHistory && result.code === "CHAT_HISTORY_CONFLICT" && history) {
        const last = state.messages.findLast(message => !message.source && !message.example);
        const rejected = !selection && !continuationId && last?.role === "user" && !last.automatic ? last.text : "";
        if (rejected) recoverDraft(rejected, last?.browserTarget);
        const notice = rejected ? "The saved conversation changed. Your message was not sent. Review the latest messages and resend your draft." : "The saved conversation changed. This request was not started. Review the latest messages before continuing.";
        restore(history, notice, notice);
        return;
      }
      if (persistHistory && history && result.code !== "CONNECTION_PENDING") {
        restore(history, response.ok ? "Reply saved with this agent." : typeof result.error === "string" ? result.error : "Your saved request needs review.", "");
        confirmed = response.ok && !history.pending && !history.error;
        return;
      }
      if (persistHistory && response.ok && !history) { failUnconfirmed(); state = { ...state, historyError: "The reply's saved history could not be verified. Reload history before continuing." }; publish(); return; }
      if (!response.ok) {
        if (continuationId && result.code === "CONNECTION_PENDING") {
          const previous = state.messages.at(-2)?.suggestedTools;
          const waiting = parseAgentContinuation(result.continuation, previous);
          if (waiting?.id === continuationId) {
            claimedContinuations.delete(continuationId);
            waitForReadinessChange = true;
            state = { ...state, messages: state.messages.slice(0, -1), waitingForTools: waiting, pending: false,
              error: "", notice: "Waiting for verified tool access. Your request will continue when it is ready." };
            listeners.forEach((listener) => listener());
            return;
          }
        }
        update({ type: "fail", error: typeof result.error === "string" && result.error.trim() && result.error.length <= 240 ? result.error.trim() : replyError, retryable: !continuationId && result.retryable !== false });
      } else if (typeof result.response === "string") {
        const interaction = result.interaction === undefined ? undefined : parseAgentInteraction(result.interaction);
        const routine = result.routine === undefined ? undefined : parseRoutineProposal(result.routine);
        const routineCapture = result.routineCapture === undefined ? undefined : parseBrowserRoutineCapture(result.routineCapture);
        const suggestedTools = result.suggestedTools === undefined ? undefined : parseDisplaySuggestions(result.suggestedTools);
        const continuation = result.continuation === undefined ? undefined : parseAgentContinuation(result.continuation, suggestedTools ?? undefined);
        const executionChoice = result.executionChoice === undefined ? undefined : parseExecutionChoice(result.executionChoice);
        const browserLogin = result.browserLogin === undefined ? undefined : parseBrowserLoginChallenge(result.browserLogin);
        const metadata = { ...(interaction ? { interaction } : {}), ...(routine ? { routine } : {}), ...(routineCapture ? { routineCapture } : {}), ...(suggestedTools ? { suggestedTools } : {}), ...(executionChoice ? { executionChoice } : {}), ...(browserLogin ? { browserLogin } : {}) };
        if (interaction === null || routine === null || routineCapture === null || suggestedTools === null || continuation === null || executionChoice === null || browserLogin === null || routineCapture && (interaction || routine || suggestedTools || continuation || executionChoice || browserLogin || editingRoutineId) || browserLogin && (interaction || routine || suggestedTools || continuation || executionChoice || editingRoutineId) || executionChoice && (interaction || routine || suggestedTools || continuation) || (continuation && (interaction || routine)) || (interaction && (routine || suggestedTools)) || (editingRoutineId && (executionChoice || continuation || routine && routine.edit?.routineId !== editingRoutineId)) || !result.response.trim() || getPreviewMessageContent({ role: "assistant", text: result.response, ...metadata }).length > MAX_ASSISTANT_MESSAGE_LENGTH)
          failUnconfirmed();
        else confirmed = update({ type: "reply", text: result.response, ...metadata }, continuation && !claimedContinuations.has(continuation.id) ? continuation : undefined);
      } else {
        failUnconfirmed();
      }
    } catch {
      if (request === controller) failUnconfirmed();
    } finally {
      if (request === controller) {
        request = null;
        if (pendingLogin) {
          const latest = state.messages.findLast(message => !message.example && !message.source);
          if (!confirmed || latest?.role !== "assistant") clearPrivateLogin();
          else if (latest.browserLogin && !latest.browserLogin.retired) {
            if (!applyPendingLogin(latest.browserLogin)) {
              clearPrivateLogin();
              state = { ...state, syncNotice: "The sign-in website or session changed. Review the browser before entering details." }; publish();
            }
          } else if (latest.routine?.browser) {
            pendingLogin.recipient = latest.routine.id;
            state = { ...state }; publish();
          } else if (!latest.executionChoice && !latest.interaction) clearPrivateLogin();
        }
        // Readiness may already be verified when the waiting reply arrives.
        if (state.waitingForTools) { state = { ...state }; listeners.forEach((listener) => listener()); }
        flushRoutineFeedback();
      }
    }
  }
  function begin(action: Extract<AgentPreviewAction, { type: "send" }> | { type: "retry" }, continuationId?: string, selection?: { choiceId: string; mode: ExecutionMode }, steeringRequestId?: string) {
    if (request || loginRequest || stopRequest || state.stopping || state.pending || persistHistory && (state.historyLoading || state.historyError || !historyRevision)) return false;
    const next = agentPreviewReducer(state, action, persistHistory);
    if (!next.pending) {
      if (next !== state) update(action);
      return false;
    }
    const controller = new AbortController();
    request = controller;
    const requestId = crypto.randomUUID();
    activeRequestId = requestId;
    historyGeneration++;
    if (continuationId) {
      claimedContinuations.add(continuationId);
      state = { ...state, waitingForTools: undefined };
    } else if (action.type === "send") cancelWaiting(!persistHistory);
    update(action);
    if (request === controller) void execute(controller, requestId, continuationId, selection, steeringRequestId);
    return true;
  }
  function stop(): Promise<boolean> {
    clearPrivateLogin();
    if (stopRequest) return stopRequest;
    if (loginRequest || state.browserLoginPending) return Promise.resolve(false);
    const requestId = activeRequestId;
    if (!requestId) return Promise.resolve(!state.pending);
    const current = request;
    request = null;
    current?.abort();
    historyGeneration++;
    // Schedule the fetch after assigning the lock, including for fetchers that
    // throw synchronously and subscribers that call Stop while publishing.
    stopRequest = Promise.resolve().then(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetcher("/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agentId, cancelRequestId: requestId, ...(persistHistory ? { historyRevision } : {}) }),
          cache: "no-store", credentials: "same-origin", keepalive: true, signal: controller.signal });
        const body = await response.json();
        const history = persistHistory ? parseChatHistorySnapshot(body?.history) : null;
        if (!response.ok || body?.cancelled !== true || typeof body?.stopped !== "boolean" || persistHistory && !history || body.stopped && history?.pending) throw new Error("Stop could not be verified");
        if (history) restore(history, body.stopped ? "Request stopped. You can send another message." : "The previous request is still stopping.", "");
        else update({ type: "fail", error: "Stopped. Any action already submitted may have completed. Check its result before repeating it.", retryable: false });
        if (!body.stopped) {
          activeRequestId = history?.pendingRequestId ?? requestId;
          state = { ...state, pending: true, error: "Stop was requested. Wait for the previous request to finish shutting down.", retryable: false }; publish();
          return false;
        }
        activeRequestId = undefined;
        return true;
      } catch {
        activeRequestId = requestId;
        state = { ...state, pending: true, error: "Stopping could not be confirmed. Try Stop again before sending another task.", retryable: false }; publish();
        return false;
      } finally {
        clearTimeout(timeout);
        stopRequest = null;
        state = { ...state, stopping: false }; publish();
      }
    });
    state = { ...state, stopping: true, notice: "Stopping the current request before continuing." }; publish();
    return stopRequest;
  }
  function cancel() {
    cancelWaiting();
    if (!loginRequest) void stop();
    const currentLogin = loginRequest;
    loginRequest = null;
    currentLogin?.abort();
    if (state.browserLoginPending) { state = { ...state, browserLoginPending: false }; publish(); }
  }
  function cancelWaiting(notifyServer = true) {
    const task = state.waitingForTools;
    if (!task) return;
    claimedContinuations.add(task.id);
    waitForReadinessChange = false;
    readinessAtResume = null;
    state = { ...state, waitingForTools: undefined, notice: "Waiting task cancelled." };
    listeners.forEach((listener) => listener());
    if (!notifyServer) return;
    const generation = historyGeneration;
    // The server also revokes older waiting work before accepting a new request.
    void fetcher("/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId, cancelContinuationId: task.id, ...(persistHistory ? { historyRevision, requestId: crypto.randomUUID() } : {}) }), cache: "no-store", keepalive: true })
      .then(async (response) => { const body = await response.json(); const history = persistHistory ? parseChatHistorySnapshot(body?.history) : null;
        if (history && !request && !historyWrite && generation === historyGeneration) {
          const notice = response.ok ? "Waiting task cancelled." : "The saved conversation changed. Review the waiting task before cancelling again.";
          restore(history, notice, response.ok ? "" : notice);
        } })
      .catch(() => { if (persistHistory) void loadHistory(true); });
  }
  function resumeWaiting(snapshot: ToolsSnapshot) {
    const task = state.waitingForTools;
    if (!task || request || !state.active || state.error || state.editRoutineId || claimedContinuations.has(task.id)) return false;
    if (!continuationToolsReady(task, snapshot)) { if (!snapshot.loading && !snapshot.refreshing && !snapshot.busy) waitForReadinessChange = false; return false; }
    // A CONNECTION_PENDING response can race with a successful provider read.
    // Re-rendering the same verified state must not loop, but a later completed
    // tools read supplies a new state object even when it still reports ready.
    if (waitForReadinessChange && snapshot.state === readinessAtResume) return false;
    waitForReadinessChange = false;
    readinessAtResume = snapshot.state;
    return begin({ type: "send", automatic: true, text: "Required tools are connected. Continue my previous request using the details already provided." }, task.id);
  }
  function exitRoutineEdit() {
    if (request || !state.editRoutineId) return false;
    if (persistHistory) { void changeHistory("PATCH"); return true; }
    state = { ...state, editRoutineId: undefined };
    queuedRoutineFeedback = undefined;
    reportedRoutineIssues.clear();
    listeners.forEach((listener) => listener());
    return true;
  }
  function currentFeedbackDraft(event: RoutineFeedbackEvent) {
    const latest = state.messages.at(-1);
    return event.agentId === agentId && event.routineId === state.editRoutineId && latest?.role === "assistant" &&
      latest.routine?.id === event.proposalId && latest.routine.edit?.routineId === event.routineId &&
      JSON.stringify(routineFeedbackDraft(latest.routine)) === JSON.stringify(event.feedback.draft);
  }
  function flushRoutineFeedback() {
    const event = queuedRoutineFeedback;
    if (!event || request || !state.active || state.error || state.capacityReached) return false;
    queuedRoutineFeedback = undefined;
    if (!currentFeedbackDraft(event)) return false;
    // One diagnostic per user demand prevents repeated model drafts from
    // creating a feedback loop. An explicit new user message reopens review.
    const key = JSON.stringify(event.feedback.issues);
    if (reportedRoutineIssues.has(key)) return false;
    const text = `Routine edit ${event.feedback.issues.some((issue) => issue.severity === "error") ? "error" : "warning"}:\n${event.feedback.issues.map((issue) => issue.message).join("\n")}\nSent to your agent to review against your requested change.`.slice(0, 3900);
    const started = begin({ type: "send", text, automatic: true, routineEditFeedback: event.feedback });
    if (started) reportedRoutineIssues.add(key);
    return started;
  }
  function reportRoutineFeedback(value: unknown) {
    const event = parseRoutineFeedbackEvent(value);
    if (!event || !currentFeedbackDraft(event)) return false;
    queuedRoutineFeedback = event;
    return flushRoutineFeedback();
  }
  function currentLogin(id: string) {
    const latest = getCurrentBrowserLoginMessage(state.messages);
    return latest?.browserLogin?.id === id ? latest : undefined;
  }
  /** Real provider status invalidates only cards for that browser, never a timer guess. */
  function synchronizeBrowserStatus(raw: unknown, freshlyCheckedCardId?: string) {
    const browser = parseBrowserSession(raw);
    if (!browser || !["stopped", "expired", "running"].includes(browser.status)) return false;
    const terminal = browser.status === "stopped" || browser.status === "expired";
    const current = getCurrentBrowserLoginMessage(state.messages);
    let changed = false;
    for (const message of state.messages) {
      const challenge = message.browserLogin;
      if (!challenge || challenge.retired || challenge.provider !== browser.provider) continue;
      const closedSession = terminal && (challenge.sessionId ? challenge.sessionId === browser.closedSessionId
        : challenge.id === freshlyCheckedCardId && current?.browserLogin?.id === challenge.id);
      // Cached running snapshots can predate a new card. Only its own fresh
      // check can confirm that a bound request belongs to a replaced session.
      const replacedSession = browser.status === "running" && Boolean(browser.sessionId) && Boolean(challenge.sessionId) &&
        challenge.sessionId !== browser.sessionId && challenge.id === freshlyCheckedCardId && current?.browserLogin?.id === challenge.id;
      if (!closedSession && !replacedSession) continue;
      if (pendingLogin?.recipient === challenge.id) clearPrivateLogin();
      const previous = loginResults.get(challenge.id);
      if (previous?.browserClosed) continue;
      const closed = replacedSession
        ? "This sign-in request belongs to a browser session that has been replaced. Send your task again to request a fresh secure sign-in card."
        : browser.message.trim().slice(0, 1000) || "The browser is closed. Send your task again to open it and request a fresh sign-in card.";
      claimedLogins.add(challenge.id);
      rememberLoginResult(challenge.id, previous?.ok ? { ...previous, browserClosed: closed } : { ok: false, error: closed, unavailable: true, browserClosed: closed });
      changed = true;
    }
    if (changed) { state = { ...state }; publish(); }
    return changed;
  }
  function continueBrowserLogin(id: string) {
    const message = currentLogin(id);
    if (!message?.browserLogin || message.browserLogin.retired || loginResults.get(id)?.browserClosed) return false;
    const challenge = message.browserLogin;
    const browserTarget = challenge.sessionId ? { provider: challenge.provider, sessionId: challenge.sessionId } : undefined;
    const text = message.source
      ? `Use ${challenge.provider === "steel" ? "Cloud Steel" : "Local Playwright"} to verify sign-in at ${challenge.origin}. This is sign-in only. If necessary, show a fresh secure sign-in card. Do not resume the routine, perform routine work or website submissions beyond sign-in, or send reports. Keep the selected browser open and report the actual current page and any remaining sign-in requirement.`
      : BROWSER_LOGIN_CONTINUE_TEXT;
    return begin({ type: "send", automatic: true, text, browserTarget });
  }
  function applyPendingLogin(challenge: HistoricalBrowserLoginChallenge) {
    const pending = pendingLogin;
    if (!pending || challenge.retired || pending.value.origin !== challenge.origin ||
      pending.target && (pending.target.provider !== challenge.provider || pending.target.sessionId !== challenge.sessionId) ||
      !currentLogin(challenge.id) || claimedLogins.has(challenge.id)) return false;
    if (challenge.captcha) {
      pending.recipient = challenge.id;
      state = { ...state }; publish();
    } else {
      clearPrivateLogin();
      const { username, password, rememberLogin } = pending.value;
      void submitBrowserLogin(challenge, username, password, () => {}, undefined, rememberLogin !== false).then(outcome => {
        if (!outcome.ok && currentLogin(challenge.id)) {
          rememberLoginResult(challenge.id, outcome);
          state = { ...state, syncNotice: outcome.error }; publish();
        }
      });
    }
    return true;
  }
  const submitBrowserLogin: SubmitBrowserLogin = async (rawChallenge, username, password, clearCredentials, captcha, rememberLogin) => {
    if (isRetiredExecutionMode(rawChallenge.provider) || rawChallenge.retired) {
      clearCredentials();
      return { ok: false, error: "This saved sign-in request can no longer be used. Send your task again to choose Cloud Steel and get a fresh sign-in request." };
    }
    const challenge = parseBrowserLoginChallenge(rawChallenge);
    const authoritative = challenge && currentLogin(challenge.id);
    const closed = challenge && loginResults.get(challenge.id)?.browserClosed;
    if (closed) { clearCredentials(); return { ok: false, error: closed, unavailable: true, browserClosed: closed }; }
    // A current routine card authorizes sign-in only, independently of an
    // earlier chat failure. Keep that failure visible and never retry its work.
    if (!challenge || !authoritative || JSON.stringify(authoritative.browserLogin) !== JSON.stringify(challenge) || claimedLogins.has(challenge.id) ||
      request || loginRequest || historyRead || state.pending || !state.active || (state.error && !authoritative.source) || state.capacityReached || state.historyLoading || state.historyError)
      return { ok: false, error: "This sign-in request is no longer available. Continue your task to request a new sign-in form." };
    const useSavedLogin = challenge.savedLogin && challenge.captcha && !username && !password;
    if (!useSavedLogin && (!username.trim() || username.length > 512 || !password || password.length > 1024))
      return { ok: false, error: "Enter your website ID and password to continue." };
    if (challenge.captcha && (!captcha?.trim() || captcha.length > 128 || /[\u0000-\u001f\u007f]/.test(captcha)))
      return { ok: false, error: "Enter the CAPTCHA text shown in the sign-in card." };
    const controller = new AbortController();
    loginRequest = controller;
    clearPrivateLogin();
    claimedLogins.add(challenge.id);
    historyGeneration++;
    state = { ...state, browserLoginPending: true, notice: "Submitting website sign-in." }; publish();
    const timeout = setTimeout(() => controller.abort(), 90_000);
    try {
      // This is the only request containing credentials. Never add them to a
      // chat action, preview snapshot, history revision or model prompt.
      const response = await fetcher("/api/agent/browser/login", { method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ agentId, provider: challenge.provider, id: challenge.id,
          ...(useSavedLogin ? { useSavedLogin: true } : { username, password, ...(rememberLogin && challenge.provider === "steel" ? { rememberLogin: true } : {}) }),
          ...(challenge.captcha ? { captcha: captcha!.trim() } : {}) }) });
      const body = await response.json();
      if (loginRequest !== controller || controller.signal.aborted) throw new Error("Cancelled");
      if (!response.ok) return { ok: false, error: response.status === 409 || response.status === 410
        ? "The website or sign-in form changed. Continue your task to request a new sign-in form."
        : response.status === 401 ? "Sign in to this app again, then continue your task." : "Website sign-in could not be confirmed. Check the browser, then continue your task." };
      const browser = parseBrowserSession(body?.browser);
      if (!browser || browser.provider !== challenge.provider || typeof body.submitted !== "boolean" || typeof body.verificationRequired !== "boolean" ||
        !body.submitted && !body.verificationRequired) throw new Error("Unverified result");
      clearCredentials();
      const outcome: Extract<BrowserLoginSubmission, { ok: true }> = {
        ok: true, verificationRequired: body.verificationRequired, continued: false,
        ...(body.page !== undefined ? { page: parseBrowserLoginPage(body.page) } : {}),
        ...(typeof body.message === "string" && body.message.length <= 1000 ? { message: body.message } : {}),
      };
      rememberLoginResult(challenge.id, outcome);
      // Release the request lock only after the form has discarded its values.
      loginRequest = null;
      state = { ...state, browserLoginPending: false }; publish();
      const continued = !authoritative.source && body.submitted && !body.verificationRequired ? continueBrowserLogin(challenge.id) : false;
      const result = { ...outcome, continued };
      rememberLoginResult(challenge.id, result);
      state = { ...state }; publish();
      return loginResults.get(challenge.id) ?? result;
    } catch {
      return { ok: false, error: "Website sign-in could not be confirmed. Check the browser, then continue your task." };
    } finally {
      clearTimeout(timeout);
      clearCredentials();
      if (loginRequest === controller) {
        loginRequest = null;
        state = { ...state, browserLoginPending: false }; publish();
      }
    }
  };
  return {
    getSnapshot: () => state,
    loadHistory,
    captureRoutine: (sourceMessageId: number): Promise<import("@/lib/agent-routine").RoutineProposal | null> => {
      const source = state.messages.find(message => message.id === sourceMessageId);
      const capture = source?.routineCapture && parseBrowserRoutineCapture(source.routineCapture);
      if (!persistHistory || !state.active || !historyRevision || request || loginRequest || stopRequest || state.pending || state.stopping ||
          state.historyLoading || state.historyError || state.error || state.editRoutineId || source?.role !== "assistant" || source.example ||
          source.source || source.interaction || source.routine || source.browserLogin || source.executionChoice || !capture) return Promise.resolve(null);
      const revision = historyRevision, generation = historyGeneration;
      if (captureRead) return captureRead.sourceId === sourceMessageId && captureRead.revision === revision ? captureRead.promise : Promise.resolve(null);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      const promise = (async () => {
        try {
          const response = await fetcher("/api/agent/routines/capture", { method: "POST", cache: "no-store", signal: controller.signal,
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, sourceMessageId, expectedRevision: revision }) });
          const body = await response.json();
          const checked = parseBrowserRoutineCapture(body?.capture);
          const current = state.messages.find(message => message.id === sourceMessageId);
          if (!response.ok || !checked || body.sourceMessageId !== sourceMessageId || body.revision !== revision || checked.id !== capture.id ||
              generation !== historyGeneration || historyRevision !== revision || current?.routineCapture?.id !== checked.id || request || loginRequest ||
              stopRequest || state.pending || state.stopping || state.historyLoading || state.historyError || state.error || state.editRoutineId) return null;
          return browserRoutineCaptureProposal(checked);
        } catch { return null; }
        finally { clearTimeout(timeout); captureRead = null; }
      })();
      captureRead = { sourceId: sourceMessageId, revision, promise };
      return promise;
    },
    consumeRecoveredDraft,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getPrivateLogin: (id: string) => pendingLogin?.recipient === id ? pendingLogin.value : undefined,
    send: (text: string, browserTarget?: BrowserTarget, documentIds?: string[], credentials?: BrowserCredentialPrefill) => {
      const prepared = prepareCredentialSafeMessage(text);
      if (!prepared.safe) return false;
      text = prepared.text;
      const supplied = credentials ?? prepared.credentials;
      const login = parsePrivateLogin(supplied);
      if (supplied && (!login || documentIds || request || state.pending || activeRequestId || !state.active ||
        state.historyLoading || state.historyError || loginRequest || stopRequest || state.stopping)) return false;
      if (login && !text.trim()) {
        const message = getCurrentBrowserLoginMessage(state.messages);
        if (!message?.browserLogin || message.source || message.browserLogin.origin !== login.origin) return false;
        holdLogin(login, browserTarget);
        if (applyPendingLogin(message.browserLogin)) return true;
        clearPrivateLogin();
        return false;
      }
      if (login && !text.includes("[Sign-in details removed.")) text += "\n\n[Sign-in details removed. Use the secure browser sign-in card if needed, then continue the requested task.]";
      if (documentIds && (browserTarget || state.editRoutineId || request || state.pending || activeRequestId)) return false;
      if (browserTarget && state.editRoutineId) return false;
      const trimmed = text.trim();
      if (!trimmed || trimmed.length > 4000 || !state.active || state.capacityReached || state.historyLoading || state.historyError || loginRequest || state.browserLoginPending || stopRequest || state.stopping) return false;
      if (state.pending && !activeRequestId) return false;
      if (request || state.pending || activeRequestId) {
        // Accept one correction and preserve it if shutdown or history sync fails.
        const steeringRequestId = activeRequestId;
        void stop().then(stopped => {
          if (!stopped || !begin({ type: "send", text, browserTarget }, undefined, undefined, steeringRequestId)) {
            recoverDraft(text, browserTarget);
            state = { ...state, syncNotice: "Your correction was not sent. Review the current request and resend your draft." }; publish();
          } else { reportedRoutineIssues.clear(); queuedRoutineFeedback = undefined; }
        });
        return true;
      }
      const previous = state.messages.findLast(message => !message.example && !message.source);
      if (login) holdLogin(login, browserTarget);
      else if (!previous?.interaction || pendingLogin?.recipient) clearPrivateLogin();
      const started = begin({ type: "send", text, browserTarget, documentIds });
      if (!started) clearPrivateLogin();
      if (started) { reportedRoutineIssues.clear(); queuedRoutineFeedback = undefined; }
      return started;
    },
    chooseExecution: (choiceId: string, mode: ExecutionMode) => {
      const latest = state.messages.findLast(message => !message.source && !message.example);
      if (latest?.role !== "assistant" || latest.executionChoice?.id !== choiceId || latest.executionChoice.options.some(option => isRetiredExecutionMode(option.id)) ||
        latest.executionChoice.retired || !latest.executionChoice.options.some(option => option.id === mode && option.available)) return false;
      if (request || state.pending || state.error) return false;
      if (isExecutionChoiceExpired(latest)) { markChoiceUnavailable(choiceId); return false; }
      return begin({ type: "send", text: executionSelectionText(mode), automatic: true, executionMode: mode }, undefined, { choiceId, mode });
    },
    retry: () => {
      if (isRetiredExecutionRetry(state.messages)) return false;
      const selection = getFailedExecutionSelection(state);
      const card = currentExecutionChoice(state.messages);
      if (state.error && state.retryable && !state.pending && !state.editRoutineId && card?.executionChoice &&
        (isExecutionChoiceExpired(card) || !selection)) { markChoiceUnavailable(card.executionChoice.id); return false; }
      return begin({ type: "retry" }, undefined, selection ?? undefined);
    },
    toggle: () => { update({ type: "toggle" }); flushRoutineFeedback(); },
    example: () => { if (!request && !state.historyLoading && (!persistHistory || !state.messages.length)) { cancelWaiting(); update({ type: "example" }); } },
    switchSession: (id: string) => changeHistory("PATCH", id),
    newSession: () => changeHistory("DELETE"),
    clear: () => { if (persistHistory) { void changeHistory("DELETE"); return; }
      if (request || state.pending || activeRequestId) { void stop().then(stopped => { if (stopped) { exitRoutineEdit(); update({ type: "clear" }); } }); return; }
      cancel(); exitRoutineEdit(); update({ type: "clear" }); },
    editRoutine: (routineId: string) => {
      if (request || !state.active || state.historyLoading || state.historyError) return false;
      if (persistHistory) {
        void changeHistory("DELETE").then((cleared) => {
          if (!cleared) return;
          state = { ...state, editRoutineId: routineId }; publish();
          begin({ type: "send", text: "I want to edit this saved routine. Ask me what I want to change." });
        });
        return true;
      }
      cancelWaiting();
      reportedRoutineIssues.clear(); queuedRoutineFeedback = undefined;
      update({ type: "clear" }); state = { ...state, editRoutineId: routineId };
      return begin({ type: "send", text: "I want to edit this saved routine. Ask me what I want to change." });
    },
    exitRoutineEdit,
    reportRoutineFeedback,
    cancelWaiting,
    resumeWaiting,
    cancel,
    stop,
    submitBrowserLogin,
    synchronizeBrowserStatus,
    getBrowserLoginResult: (id: string) => loginResults.get(id),
    clearBrowserLoginResults: () => loginResults.clear(),
    continueBrowserLogin,
  };
}

export function useAgentChat(agentId: string) {
  const [sessionForAgent, setSessionForAgent] = useState(() => ({ agentId, session: createAgentChatSession(agentId, undefined, true) }));
  if (sessionForAgent.agentId !== agentId) setSessionForAgent({ agentId, session: createAgentChatSession(agentId, undefined, true) });
  const session = sessionForAgent.session;
  const conversation = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const browser = useBrowser();
  const browserRefresh = browser?.refresh;
  const localStatus = browser?.states.playwright.session;
  const cloudStatus = browser?.states.steel.session;
  const loginMessage = getCurrentBrowserLoginMessage(conversation.messages);
  const loginChallenge = loginMessage?.browserLogin;
  const loginProvider = loginChallenge && !loginChallenge.retired && !session.getBrowserLoginResult(loginChallenge.id)?.browserClosed ? loginChallenge.provider : undefined;
  const loginId = loginChallenge?.id;
  const { state: toolState, loading: toolsLoading, refreshing: toolsRefreshing, busy: toolsBusy, error: toolsError, authorization } = useAgentTools(agentId);
  useEffect(() => {
    void session.loadHistory();
    const refresh = () => { if (document.visibilityState === "visible") void session.loadHistory(true); };
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [session]);
  useEffect(() => {
    if (localStatus) session.synchronizeBrowserStatus(localStatus);
    if (cloudStatus) session.synchronizeBrowserStatus(cloudStatus);
  }, [session, localStatus, cloudStatus, conversation.messages]);
  useEffect(() => {
    if (!browserRefresh || !loginProvider || !loginId) return;
    let cancelled = false;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void browserRefresh(loginProvider).then(status => { if (!cancelled && status) session.synchronizeBrowserStatus(status, loginId); });
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [session, browserRefresh, loginProvider, loginId]);
  useEffect(() => {
    session.resumeWaiting({ state: toolState, loading: toolsLoading, refreshing: toolsRefreshing, busy: toolsBusy, error: toolsError, authorization });
  }, [session, toolState, toolsLoading, toolsRefreshing, toolsBusy, toolsError, authorization, conversation]);
  useEffect(() => () => { session.cancel(); session.clearBrowserLoginResults(); }, [session]);
  useEffect(() => {
    const receive = (event: Event) => session.reportRoutineFeedback((event as CustomEvent).detail);
    window.addEventListener(ROUTINE_EDIT_FEEDBACK_EVENT, receive);
    return () => window.removeEventListener(ROUTINE_EDIT_FEEDBACK_EVENT, receive);
  }, [session]);
  return { conversation, ...session };
}
