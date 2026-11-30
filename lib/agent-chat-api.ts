import type { Session } from "next-auth";
import { randomUUID } from "node:crypto";
import type { getAgentForUser } from "@/db/agents";
import type { ExecutableAgent, AgentPlanningContext } from "./agent-sdk";
import type { ToolCatalogItem } from "./tool-catalog";
import type { Tool } from "@openai/agents";
import type { AgentReply } from "./agent-response";
import type { AgentChatTools } from "./agent-chat-tools";
import { AgentChatError, readAgentChatBody, validateAgentChatInput, type ChatMessage } from "./agent-chat-validation";
import { explicitConnectionReply } from "./agent-connection-intent";
import type { RoutineRecordSummary } from "./agent-routines-validation";
import type { AgentContinuationContext, saveAgentContinuation, getAgentContinuation, takeAgentContinuation, discardAgentContinuation, revokeAgentContinuations } from "@/db/agent-continuations";
import { resolveToolSuggestions } from "./agent-routine";
import type { AgentToolReadiness } from "./agent-tool-readiness";
import type { reserveAgentChatTurn, finishAgentChatTurn, failAgentChatTurn, updateAgentChatContext } from "@/db/agent-chat-history";
import { parseChatHistorySnapshot, type ChatHistorySnapshot } from "./agent-chat-history";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  get: typeof getAgentForUser;
  execute: (agent: ExecutableAgent, messages: ChatMessage[], signal: AbortSignal, tools?: Tool[], planning?: AgentPlanningContext) => Promise<AgentReply | string>;
  getTools?: (email: string, agentId: string, signal: AbortSignal) => Promise<Tool[] | AgentChatTools>;
  getCatalog?: () => Promise<ToolCatalogItem[]>;
  getRoutine?: (email: string, agentId: string, routineId: string) => Promise<RoutineRecordSummary | null>;
  saveContinuation?: typeof saveAgentContinuation;
  getContinuation?: typeof getAgentContinuation;
  takeContinuation?: typeof takeAgentContinuation;
  discardContinuation?: typeof discardAgentContinuation;
  revokeContinuations?: typeof revokeAgentContinuations;
  reserveHistory?: typeof reserveAgentChatTurn;
  finishHistory?: typeof finishAgentChatTurn;
  failHistory?: typeof failAgentChatTurn;
  updateHistory?: typeof updateAgentChatContext;
};
const headers = { "Cache-Control": "no-store" };
const ready = (slugs: string[], readiness: AgentToolReadiness[] | undefined, catalog: ToolCatalogItem[] | undefined) => slugs.every((slug) => {
  const states = readiness?.filter((state) => state.slug === slug) ?? [];
  return catalog?.some((tool) => tool.slug === slug && tool.isActive) && states.length === 1 && states[0].enabled && states[0].connection === "ready";
});

export function createAgentChatHandler(dependencies: Dependencies) {
  return async function POST(request: Request) {
    let consumed = false;
    let continuationRequest = false;
    let reserved: { email: string; agentId: string; requestId: string; editing: boolean } | undefined;
    let dispatched = false;
    let executionCompleted = false;
    try {
      const session = await dependencies.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to chat with your agent." }, { status: 401, headers });
      const input = validateAgentChatInput(await readAgentChatBody(request));
      if (!input) return Response.json({ error: "Send a valid conversation ending with your message." }, { status: 400, headers });
      const savedAgent = await dependencies.get(email, input.agentId);
      if (!savedAgent) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
      if (input.cancelContinuationId) {
        if (!dependencies.discardContinuation) throw new AgentChatError("Waiting-task cancellation is unavailable.", 503, false);
        if (dependencies.updateHistory && !input.historyRevision) throw new AgentChatError("Reload the saved conversation before cancelling a waiting task.", 409, false);
        const history = dependencies.updateHistory && input.historyRevision ? await dependencies.updateHistory(email, input.agentId, input.historyRevision, { cancelContinuationId: input.cancelContinuationId }) : undefined;
        if (!dependencies.updateHistory) await dependencies.discardContinuation(email, input.agentId, input.cancelContinuationId);
        return Response.json({ cancelled: true, ...(history ? { history } : {}) }, { headers });
      }
      continuationRequest = Boolean(input.continuationId);
      let stored: AgentContinuationContext | null = null;
      if (input.continuationId) {
        stored = dependencies.getContinuation ? await dependencies.getContinuation(email, input.agentId, input.continuationId) : null;
        if (!stored) throw new AgentChatError("This waiting task has expired or was already continued. Send the task again to continue.", 409, false);
      }
      const editingRoutine = input.editRoutineId && dependencies.getRoutine
        ? await dependencies.getRoutine(email, input.agentId, input.editRoutineId) : undefined;
      if (input.editRoutineId && !editingRoutine) throw new AgentChatError("This routine is unavailable. Reload Schedule before editing.", 404);
      async function reserveHistory() {
        if (!dependencies.reserveHistory) return null;
        const result = await dependencies.reserveHistory(email!, input!);
        if (result.replay) return Response.json({ ...result.replay, history: result.history }, { headers });
        reserved = { email: email!, agentId: input!.agentId, requestId: result.requestId, editing: Boolean(editingRoutine) };
        return null;
      }
      async function respond(reply: AgentReply, continuationContext?: AgentContinuationContext) {
        const history = reserved && dependencies.finishHistory ? await dependencies.finishHistory(email!, input!.agentId, reserved.requestId, reply, undefined, undefined, continuationContext) : undefined;
        return Response.json({ ...reply, ...(continuationContext && history?.waitingForTools ? { continuation: history.waitingForTools } : {}), ...(history ? { history } : {}) }, { headers });
      }
      if (!input.continuationId) {
        const replay = await reserveHistory(); if (replay) return replay;
        // Supersede waiting work only after the current revision is reserved.
        if (!dependencies.reserveHistory) await dependencies.revokeContinuations?.(email, input.agentId);
      }
      // The Edit button starts a local clarification, not an external task.
      // Return its owner-verified questions without depending on account access
      // or a model to rediscover the saved fields and the editing affordance.
      if (editingRoutine && !input.routineEditFeedback && input.messages.length === 1 &&
        input.messages[0].content === "I want to edit this saved routine. Ask me what I want to change.") {
        return await respond({
          response: "Choose what to change and add the new details. I’ll keep the other saved settings.",
          interaction: { id: randomUUID(), questions: [{
            id: "routine_changes", prompt: `What would you like to change in ${editingRoutine.name}?`, mode: "single",
            options: [
              { id: "schedule", label: "Schedule", description: "Change the date, time, timezone, or repeat days.", requiresText: true },
              { id: "task", label: "Task and instructions", description: "Change what the routine does or where its result goes.", requiresText: true },
              { id: "name_goal", label: "Name and goal", description: "Update the title or purpose.", requiresText: true },
              { id: "tools", label: "Required integrations", description: "Add, remove, or replace a service.", requiresText: true },
              { id: "several", label: "Several changes", description: "Describe all the edits together.", requiresText: true },
            ], inputType: "textarea", inputPlaceholder: "Describe your change, for example: run at 09:00 on weekdays.",
          }] },
        } satisfies AgentReply);
      }
      const access = !editingRoutine && dependencies.getTools ? await dependencies.getTools(email, input.agentId, request.signal) : [];
      const tools = Array.isArray(access) ? access : access.tools;
      const readiness = Array.isArray(access) ? undefined : access.readiness;
      const catalog = dependencies.getCatalog ? await dependencies.getCatalog() : undefined;
      if (stored && input.continuationId) {
        if (!ready(stored.requiredTools, readiness, catalog)) return Response.json({
          code: "CONNECTION_PENDING", continuation: { id: input.continuationId, requiredTools: stored.requiredTools },
          error: "Waiting for verified tool access.", retryable: false,
        }, { status: 409, headers });
        if (request.signal.aborted) throw new AgentChatError("The waiting task was stopped.", 499, false);
        const replay = await reserveHistory(); if (replay) return replay;
        const taken = dependencies.takeContinuation ? await dependencies.takeContinuation(email, input.agentId, input.continuationId) : null;
        if (!taken) throw new AgentChatError("This waiting task has expired or was already continued. Send the task again to continue.", 409, false);
        consumed = true;
        stored = taken;
      }
      const messages = stored?.messages ?? input.messages;
      const connectionReply = !stored && !editingRoutine && catalog ? explicitConnectionReply(messages.at(-1)!.content, catalog, readiness) : null;
      if (connectionReply) return await respond(connectionReply);
      dispatched = true;
      const result = await dependencies.execute({ name: savedAgent.name, description: savedAgent.description }, messages, request.signal, tools,
        catalog || editingRoutine ? { toolCatalog: catalog?.filter((tool) => tool.isActive) ?? [], timezone: stored?.timezone ?? input.timezone,
          ...(readiness ? { toolReadiness: readiness } : {}), ...(editingRoutine ? { editingRoutine } : {}),
          ...(editingRoutine && input.routineEditFeedback ? { routineEditFeedback: input.routineEditFeedback } : {}),
          ...(stored ? { resumingTask: { requiredTools: stored.requiredTools } } : {}) } : undefined);
      executionCompleted = true;
      const rawReply = typeof result === "string" ? { response: result } : result;
      // Neither the model nor a browser can author execution authority.
      const { resumeAfterConnection, continuation: ignoredContinuation, ...reply } = rawReply;
      void ignoredContinuation;
      let continuationContext: AgentContinuationContext | undefined;
      // Only an owner-scoped database read can attach a saved update target.
      if (reply.routine && editingRoutine) reply.routine = { ...reply.routine,
        edit: { routineId: editingRoutine.routineId, expectedVersion: editingRoutine.version } };
      if (resumeAfterConnection && !reply.routine && !reply.interaction && !editingRoutine && reply.suggestedTools?.length && catalog && readiness && dependencies.saveContinuation) {
        const suggestions = resolveToolSuggestions(reply.suggestedTools.map(({ slug, reason }) => ({ slug, reason })), catalog);
        const slugs = suggestions?.map(({ slug }) => slug) ?? [];
        const snapshotComplete = slugs.length && slugs.every((slug) => readiness.filter((state) => state.slug === slug).length === 1);
        // A model may present access cards for an already-ready account. Give
        // that initial task one continuation, but never loop on the same ready
        // cards returned by a resumed task.
        if (snapshotComplete && (!stored || !ready(slugs, readiness, catalog))) {
          if (request.signal.aborted) throw new AgentChatError("The waiting task was stopped.", 499, false);
          const context = { messages, timezone: stored?.timezone ?? input.timezone, requiredTools: slugs };
          reply.suggestedTools = suggestions!;
          if (reserved && dependencies.finishHistory) continuationContext = context;
          else {
            const pending = await dependencies.saveContinuation({ ...context, agentId: input.agentId }, email);
            (reply as AgentReply).continuation = { id: pending.continuationId, requiredTools: pending.requiredTools };
          }
        }
      }
      return await respond(reply, continuationContext);
    } catch (error) {
      const conflict = error instanceof AgentChatError && "history" in error ? parseChatHistorySnapshot(error.history) : null;
      if (conflict && error instanceof AgentChatError) return Response.json({ error: error.message, code: "CHAT_HISTORY_CONFLICT", history: conflict, retryable: false }, { status: error.status, headers });
      let history: ChatHistorySnapshot | undefined;
      // The executor tracks actual connected actions and marks their failures
      // nonretryable. Starting a model request alone does not dispatch an action.
      // After a completed execution, a lost save still has an uncertain outcome.
      const retryable = !consumed && !continuationRequest && (error instanceof AgentChatError
        ? error.retryable && (!executionCompleted || Boolean(reserved?.editing))
        : !dispatched || Boolean(reserved?.editing));
      if (reserved && dependencies.failHistory) {
        try { history = await dependencies.failHistory(reserved.email, reserved.agentId, reserved.requestId,
          error instanceof AgentChatError ? error.message : retryable ? "We could not complete this request. Please try again." : "We could not confirm the result. Check connected services before repeating this task, or start a new conversation.", retryable); }
        catch { console.error("[agent-chat] Could not finalize the saved conversation."); }
      }
      if (error instanceof AgentChatError) return Response.json({ error: error.message,
        ...(!retryable ? { retryable: false } : {}), ...(history ? { history } : {}) }, { status: error.status, headers });
      console.error("[agent-chat] Could not complete the chat request.");
      return Response.json({ error: "We couldn’t complete this request. Please try again.",
        ...(!retryable ? { retryable: false } : {}), ...(history ? { history } : {}) }, { status: 500, headers });
    }
  };
}
