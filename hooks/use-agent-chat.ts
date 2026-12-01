"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  agentPreviewReducer,
  createAgentPreview,
  getPreviewMessageContent,
  MAX_ASSISTANT_MESSAGE_LENGTH,
  type AgentPreviewAction,
} from "@/lib/agent-preview";
import { parseAgentInteraction } from "@/lib/agent-interaction";
import { parseRoutineProposal, parseDisplaySuggestions, validTimezone } from "@/lib/agent-routine";
import { continuationToolsReady, parseAgentContinuation, type AgentContinuation } from "@/lib/agent-continuation-client";
import type { ToolsSnapshot } from "@/lib/agent-tools-client";
import { parseRoutineFeedbackEvent, routineFeedbackDraft, ROUTINE_EDIT_FEEDBACK_EVENT, type RoutineFeedbackEvent } from "@/lib/agent-routine-feedback-client";
import { useAgentTools } from "./use-agent-tools";
import { parseChatHistorySnapshot, type ChatHistorySnapshot } from "@/lib/agent-chat-history";

const replyError = "We couldn’t get a reply. Retry your message or start a new conversation.";
const unconfirmedResult = "We couldn’t confirm the result. Check any connected service before repeating this task; start a new conversation to continue.";

/** An immediate request lock also protects two sends before React has rendered pending state. */
export function createAgentChatSession(agentId: string, fetcher: typeof fetch = (...args) => fetch(...args), persistHistory = false) {
  let state: ReturnType<typeof createAgentPreview> & { editRoutineId?: string; waitingForTools?: AgentContinuation;
    historyLoading: boolean; historyError: string; recoveredDraft: string } = {
      ...createAgentPreview(), ...(persistHistory ? { messages: [], example: false } : {}),
      historyLoading: persistHistory, historyError: "", recoveredDraft: "",
    };
  let historyRevision: string | undefined;
  let historyRead: Promise<boolean> | null = null;
  let historyGeneration = 0;
  let request: AbortController | null = null;
  const claimedContinuations = new Set<string>();
  let waitForReadinessChange = false;
  let readinessAtResume: ToolsSnapshot["state"] | null = null;
  const reportedRoutineIssues = new Set<string>();
  let queuedRoutineFeedback: RoutineFeedbackEvent | undefined;
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach((listener) => listener());
  function restore(history: ChatHistorySnapshot, notice = "") {
    historyRevision = history.revision;
    state = { ...state, messages: history.messages, example: false, pending: history.pending,
      error: history.error, retryable: history.retryable, editRoutineId: history.editRoutineId,
      waitingForTools: history.waitingForTools, capacityReached: false,
      historyLoading: false, historyError: "", notice: notice || (history.pending ? "A saved request is still awaiting its result." : "Saved conversation loaded.") };
    publish();
  }
  async function loadHistory(quiet = false) {
    if (!persistHistory || request || historyRead) return historyRead ?? false;
    const generation = historyGeneration;
    if (!quiet) { state = { ...state, historyLoading: true, historyError: "" }; publish(); }
    historyRead = (async () => {
      try {
        const response = await fetcher(`/api/agent/chat/history?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store" });
        const body = await response.json();
        const history = parseChatHistorySnapshot(body?.history);
        if (generation !== historyGeneration || request) return false;
        if (!response.ok || !history) throw new Error("History is unavailable.");
        // Polling must leave an explicitly viewed example in place until a live send.
        if (quiet && state.example && !history.messages.length) { historyRevision = history.revision; return true; }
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
  async function changeHistory(method: "DELETE" | "PATCH") {
    if (!persistHistory || request || state.historyLoading || !historyRevision) return false;
    historyGeneration++;
    state = { ...state, historyLoading: true, historyError: "", recoveredDraft: "" }; publish();
    try {
      const response = await fetcher("/api/agent/chat/history", { method, cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, expectedRevision: historyRevision, ...(method === "PATCH" ? { exitRoutineEdit: true } : {}) }) });
      const body = await response.json();
      const history = parseChatHistorySnapshot(body?.history);
      if (!history) throw new Error("History is unavailable.");
      restore(history, response.ok ? method === "DELETE" ? "New conversation. Messages are saved for three days." : "Routine editing ended." : "This conversation changed in another tab. Review the latest messages before continuing.");
      if (response.ok && method === "DELETE") { queuedRoutineFeedback = undefined; reportedRoutineIssues.clear(); }
      return response.ok;
    } catch {
      state = { ...state, historyLoading: false, historyError: "This change could not be confirmed. Reload history before continuing." }; publish();
      return false;
    }
  }
  function update(action: AgentPreviewAction, continuation?: AgentContinuation) {
    const next = agentPreviewReducer(state, action);
    if (next === state) return false;
    state = { ...state, ...next, waitingForTools: action.type === "reply" ? continuation :
      ["clear", "example", "fail"].includes(action.type) ? undefined : state.waitingForTools };
    if (action.type === "reply") { waitForReadinessChange = false; readinessAtResume = null; }
    listeners.forEach((listener) => listener());
    return true;
  }
  async function execute(controller: AbortController, continuationId?: string) {
    // Routine edit requests only collect details and produce drafts. They never
    // dispatch connected actions, so a lost reply can be retried safely.
    const editingRoutineId = continuationId ? undefined : state.editRoutineId;
    const failUnconfirmed = () => update({ type: "fail",
      error: editingRoutineId ? "We couldn’t read the routine edit reply. Retry to continue editing." : unconfirmedResult,
      retryable: Boolean(editingRoutineId) });
    // Example text is display-only and never forms part of the actual prompt.
    const messages = state.messages.filter((message) => !message.example && !message.source)
      .map((message) => ({ role: message.role, content: getPreviewMessageContent(message) }));
    try {
      let timezone = "UTC";
      try { const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone; if (validTimezone(browserZone)) timezone = browserZone; } catch { /* UTC is an explicit fallback. */ }
      const response = await fetcher("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(continuationId ? { agentId, continuationId } : { agentId, messages, timezone,
          ...(state.editRoutineId ? { editRoutineId: state.editRoutineId } : {}),
          ...(state.messages.at(-1)?.routineEditFeedback ? { routineEditFeedback: state.messages.at(-1)?.routineEditFeedback } : {}) }),
          ...(persistHistory ? { historyRevision, requestId: crypto.randomUUID() } : {}) }),
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json();
      if (request !== controller) return;
      const result = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const history = persistHistory ? parseChatHistorySnapshot(result.history) : null;
      if (persistHistory && result.code === "CHAT_HISTORY_CONFLICT" && history) {
        const rejected = messages.at(-1)?.content ?? "";
        state = { ...state, recoveredDraft: rejected };
        restore(history, "This conversation changed in another tab. Your message was not sent. Review the latest messages and resend your draft.");
        return;
      }
      if (persistHistory && history && result.code !== "CONNECTION_PENDING") {
        restore(history, response.ok ? "Reply saved. History is kept for three days." : typeof result.error === "string" ? result.error : "Your saved request needs review.");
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
        const suggestedTools = result.suggestedTools === undefined ? undefined : parseDisplaySuggestions(result.suggestedTools);
        const continuation = result.continuation === undefined ? undefined : parseAgentContinuation(result.continuation, suggestedTools ?? undefined);
        const metadata = { ...(interaction ? { interaction } : {}), ...(routine ? { routine } : {}), ...(suggestedTools ? { suggestedTools } : {}) };
        if (interaction === null || routine === null || suggestedTools === null || continuation === null || (continuation && (interaction || routine)) || (interaction && (routine || suggestedTools)) || (editingRoutineId && (continuation || routine && routine.edit?.routineId !== editingRoutineId)) || !result.response.trim() || getPreviewMessageContent({ role: "assistant", text: result.response, ...metadata }).length > MAX_ASSISTANT_MESSAGE_LENGTH)
          failUnconfirmed();
        else update({ type: "reply", text: result.response, ...metadata }, continuation && !claimedContinuations.has(continuation.id) ? continuation : undefined);
      } else {
        failUnconfirmed();
      }
    } catch {
      if (request === controller) failUnconfirmed();
    } finally {
      if (request === controller) {
        request = null;
        // Readiness may already be verified when the waiting reply arrives.
        if (state.waitingForTools) { state = { ...state }; listeners.forEach((listener) => listener()); }
        flushRoutineFeedback();
      }
    }
  }
  function begin(action: Extract<AgentPreviewAction, { type: "send" }> | { type: "retry" }, continuationId?: string) {
    if (request || state.pending || persistHistory && (state.historyLoading || state.historyError || !historyRevision)) return false;
    const next = agentPreviewReducer(state, action);
    if (!next.pending) {
      if (next !== state) update(action);
      return false;
    }
    const controller = new AbortController();
    request = controller;
    historyGeneration++;
    if (continuationId) {
      claimedContinuations.add(continuationId);
      state = { ...state, waitingForTools: undefined };
    } else if (action.type === "send") cancelWaiting(!persistHistory);
    update(action);
    if (request === controller) void execute(controller, continuationId);
    return true;
  }
  function cancel() {
    cancelWaiting();
    const current = request;
    request = null;
    current?.abort();
    if (state.pending) update({ type: "fail",
      error: state.editRoutineId ? "Routine editing paused. Retry to continue editing." : unconfirmedResult,
      retryable: Boolean(state.editRoutineId) });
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
    // The server also revokes older waiting work before accepting a new request.
    void fetcher("/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId, cancelContinuationId: task.id, ...(persistHistory ? { historyRevision, requestId: crypto.randomUUID() } : {}) }), cache: "no-store", keepalive: true })
      .then(async (response) => { const body = await response.json(); const history = persistHistory ? parseChatHistorySnapshot(body?.history) : null;
        if (history && !request) restore(history, response.ok ? "Waiting task cancelled." : "This conversation changed in another tab. Review the waiting task before cancelling again."); })
      .catch(() => { if (persistHistory) void loadHistory(true); });
  }
  function resumeWaiting(snapshot: ToolsSnapshot) {
    const task = state.waitingForTools;
    if (!task || request || !state.active || state.error || state.editRoutineId || claimedContinuations.has(task.id)) return false;
    if (!continuationToolsReady(task, snapshot)) { if (!snapshot.loading && !snapshot.busy) waitForReadinessChange = false; return false; }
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
  return {
    getSnapshot: () => state,
    loadHistory,
    consumeRecoveredDraft: () => { if (state.recoveredDraft) { state = { ...state, recoveredDraft: "" }; publish(); } },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    send: (text: string) => {
      const started = begin({ type: "send", text });
      if (started) { reportedRoutineIssues.clear(); queuedRoutineFeedback = undefined; }
      return started;
    },
    retry: () => begin({ type: "retry" }),
    toggle: () => { update({ type: "toggle" }); flushRoutineFeedback(); },
    example: () => { if (!request && !state.historyLoading && (!persistHistory || !state.messages.length)) { cancelWaiting(); update({ type: "example" }); } },
    clear: () => { if (persistHistory) { void changeHistory("DELETE"); return; } cancel(); exitRoutineEdit(); update({ type: "clear" }); },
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
  };
}

export function useAgentChat(agentId: string) {
  const [session] = useState(() => createAgentChatSession(agentId, undefined, true));
  const conversation = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const { state: toolState, loading: toolsLoading, busy: toolsBusy, error: toolsError, authorization } = useAgentTools(agentId);
  useEffect(() => {
    void session.loadHistory();
    const refresh = () => { if (document.visibilityState === "visible") void session.loadHistory(true); };
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [session]);
  useEffect(() => {
    session.resumeWaiting({ state: toolState, loading: toolsLoading, busy: toolsBusy, error: toolsError, authorization });
  }, [session, toolState, toolsLoading, toolsBusy, toolsError, authorization, conversation]);
  useEffect(() => () => session.cancel(), [session]);
  useEffect(() => {
    const receive = (event: Event) => session.reportRoutineFeedback((event as CustomEvent).detail);
    window.addEventListener(ROUTINE_EDIT_FEEDBACK_EVENT, receive);
    return () => window.removeEventListener(ROUTINE_EDIT_FEEDBACK_EVENT, receive);
  }, [session]);
  return { conversation, ...session };
}
