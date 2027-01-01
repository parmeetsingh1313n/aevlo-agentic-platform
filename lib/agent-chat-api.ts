import { selectSavedMemories, type AgentMemoryData } from "./agent-memory-profile";
import { memoryFilter, type MemoryFilter } from "./memory-exclusions";
import type { Session } from "next-auth";
import { randomUUID } from "node:crypto";
import type { getAgentForUser } from "@/db/agents";
import type { ExecutableAgent, AgentPlanningContext, AgentExecutorReply } from "./agent-sdk";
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
import type { reserveAgentChatTurn, finishAgentChatTurn, failAgentChatTurn, cancelAgentChatTurn, updateAgentChatContext, recordAgentChatExecution } from "@/db/agent-chat-history";
import { EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, parseChatHistorySnapshot, resolveConversationExecutionPreference, type ChatHistorySnapshot } from "./agent-chat-history";
import { executionSelectionText, isRetiredExecutionMode, parseExecutionChoice, parseExecutionTask, type ExecutionMode, type ExecutionTask } from "./agent-execution-choice";
import type { AssessmentContext, TaskAssessment } from "./agent-task-assessment";
import type { getAgentExecutionChoice, getAgentActiveExecution } from "@/db/agent-chat-history";
import { BrowserRuntimeError, type BrowserProvider } from "./browser-types";
import type { getBrowserSession, closeBrowserSession } from "./browser-runtime";
import { createExecutionScope, continueExecutionScope, readExecutionScope, ExecutionScopeError } from "./agent-execution-scope";
import { isBrowserResumeAcknowledgement } from "./agent-browser-resume";
import { explicitExecutionMode, explicitRoutinePlanningRequest, isRoutinePlanningAnswer, isRoutineTaskConversionRequest } from "./agent-execution-intent";
import { getPreviewMessageContent } from "./agent-preview";
import { explicitBrowserCloseRequest, explicitBrowserCloseFollowup } from "./browser-lifecycle-intent";
import { createBrowserRoutineCapture } from "./routine-capture";
import { answerMethodPicker, methodPicker } from "./agent-method-picker";

type Dependencies = {
  answerFromKnowledge?: (email:string, agentId:string, text:string, signal:AbortSignal, previous?:string, documentIds?:string[]) => Promise<string|null>;
  getSession: () => Promise<Session | null>;
  get: typeof getAgentForUser;
  execute: (agent: ExecutableAgent, messages: ChatMessage[], signal: AbortSignal, tools?: Tool[], planning?: AgentPlanningContext) => Promise<AgentExecutorReply | string>;
  assessTask?: (messages: ChatMessage[], context: AssessmentContext, signal: AbortSignal) => Promise<TaskAssessment>;
  loadProfile?: typeof import("@/db/agent-memories").readAgentMemory;
  loadMemory?: (email: string, agentId: string, signal: AbortSignal, profile?: AgentMemoryData) => Promise<string>;
  loadCheckpoint?: typeof import("./chat-checkpoints").loadCheckpointContext;
  getExecutionChoice?: typeof getAgentExecutionChoice;
  getActiveExecution?: typeof getAgentActiveExecution;
  browserConfigured?: (provider: BrowserProvider) => boolean;
  getBrowserTools?: (email: string, agentId: string, mode: ExecutionMode, signal: AbortSignal, memory?: string, expectedSessionId?: string, timezone?: string) => Promise<Tool[]>;
  getBrowserSession?: typeof getBrowserSession;
  closeBrowserSession?: typeof closeBrowserSession;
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
  cancelHistory?: typeof cancelAgentChatTurn;
  updateHistory?: typeof updateAgentChatContext;
  recordExecution?: typeof recordAgentChatExecution;
};
const headers = { "Cache-Control": "no-store" };
const ready = (slugs: string[], readiness: AgentToolReadiness[] | undefined, catalog: ToolCatalogItem[] | undefined) => slugs.every((slug) => {
  const states = readiness?.filter((state) => state.slug === slug) ?? [];
  return catalog?.some((tool) => tool.slug === slug && tool.isActive) && states.length === 1 && states[0].enabled && states[0].connection === "ready";
});

export function createAgentChatHandler(dependencies: Dependencies) {
  // Keep an aborted run registered until its executor exits. Database request
  // fencing protects saved replies; this lock also prevents overlapping actions.
  const active = new Map<string, { id: string; controller: AbortController; done: Promise<void> }>();
  const stopped = new Map<string, number>();
  const stopMessage = "Stopped. Any action already submitted may have completed. Check its result before repeating it.";
  async function waitForExit(done: Promise<void>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([done.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 10_000); })]); }
    finally { if (timer) clearTimeout(timer); }
  }
  return async function POST(request: Request) {
    let consumed = false;
    let continuationRequest = false;
    let reserved: { email: string; agentId: string; requestId: string; editing: boolean } | undefined;
    let dispatched = false;
    let executionCompleted = false;
      let browserClosureResponse: string | undefined;
    let signal = request.signal;
    let runKey: string | undefined;
    let run: { id: string; controller: AbortController; done: Promise<void> } | undefined;
    let completeRun: (() => void) | undefined;
    let detachAbort: (() => void) | undefined;
    const checkStopped = () => { if (signal.aborted) throw new AgentChatError(stopMessage, 499, false); };
    try {
      const session = await dependencies.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to chat with your agent." }, { status: 401, headers });
      const input = validateAgentChatInput(await readAgentChatBody(request));
      if (!input) return Response.json({ error: "Send a valid conversation ending with your message." }, { status: 400, headers });
      const allowClose = !input.documentIds && !input.editRoutineId && !input.continuationId && !input.executionChoiceId;
      const closeFollowup = allowClose ? explicitBrowserCloseFollowup(input.messages.at(-1)?.content ?? "") : null;
      const closeRequest = allowClose ? explicitBrowserCloseRequest(input.messages.at(-1)?.content ?? "") ?? closeFollowup : null;
      const savedAgent = await dependencies.get(email, input.agentId);
      if (!savedAgent) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
      const key = JSON.stringify([email, input.agentId]);
      if (input.cancelRequestId) {
        if (dependencies.reserveHistory && !dependencies.cancelHistory) throw new AgentChatError("Stopping saved requests is unavailable.", 503, false);
        const now = Date.now();
        for (const [id, expires] of stopped) if (expires <= now) stopped.delete(id);
        // Also fence a Stop arriving before the original request's owner lookup.
        stopped.set(JSON.stringify([key, input.cancelRequestId]), now + 23 * 60_000);
        const current = active.get(key);
        const matching = current?.id === input.cancelRequestId ? current : undefined;
        matching?.controller.abort();
        const exited = matching ? await waitForExit(matching.done) : true;
        const history = await dependencies.cancelHistory?.(email, input.agentId, input.cancelRequestId);
        return Response.json({ cancelled: true, stopped: exited && !history?.pending,
          ...(!exited ? { error: "Stop was requested. The previous run is still shutting down; wait before sending another task." } : {}),
          ...(history ? { history } : {}) }, { headers });
      }
      if (input.cancelContinuationId) {
        if (!dependencies.discardContinuation) throw new AgentChatError("Waiting-task cancellation is unavailable.", 503, false);
        if (dependencies.updateHistory && !input.historyRevision) throw new AgentChatError("Reload the saved conversation before cancelling a waiting task.", 409, false);
        const history = dependencies.updateHistory && input.historyRevision ? await dependencies.updateHistory(email, input.agentId, input.historyRevision, { cancelContinuationId: input.cancelContinuationId }) : undefined;
        if (!dependencies.updateHistory) await dependencies.discardContinuation(email, input.agentId, input.cancelContinuationId);
        return Response.json({ cancelled: true, ...(history ? { history } : {}) }, { headers });
      }
      if (active.has(key)) throw new AgentChatError("A previous request is still running or stopping. Wait for it to finish before sending another task.", 409, false);
      if (input.requestId) {
        runKey = key;
        const controller = new AbortController();
        const abort = () => controller.abort();
        request.signal.addEventListener("abort", abort, { once: true });
        detachAbort = () => request.signal.removeEventListener("abort", abort);
        run = { id: input.requestId, controller, done: new Promise<void>(resolve => { completeRun = resolve; }) };
        active.set(key, run);
        signal = controller.signal;
        if (request.signal.aborted || (stopped.get(JSON.stringify([key, input.requestId])) ?? 0) > Date.now()) controller.abort();
      }
      checkStopped();
      continuationRequest = Boolean(input.continuationId);
      let stored: AgentContinuationContext | null = null;
      if (input.continuationId) {
        stored = dependencies.getContinuation ? await dependencies.getContinuation(email, input.agentId, input.continuationId) : null;
        if (!stored) throw new AgentChatError("This waiting task has expired or was already continued. Send the task again to continue.", 409, false);
      }
      const editingRoutine = input.editRoutineId && dependencies.getRoutine
        ? await dependencies.getRoutine(email, input.agentId, input.editRoutineId) : undefined;
      if (input.editRoutineId && !editingRoutine) throw new AgentChatError("This routine is unavailable. Reload Schedule before editing.", 404);
      const savedSelection = input.executionChoiceId && dependencies.getExecutionChoice
        ? await dependencies.getExecutionChoice(email, input.agentId, input.executionChoiceId) : null;
      const currentChoice = parseExecutionChoice(savedSelection?.choice);
      const selected = savedSelection && currentChoice ? { ...savedSelection, choice: currentChoice } : null;
      const planningRequest = selected ? selected.userInstructions !== undefined ? selected.userInstructions.at(-1) ?? ""
        : selected.messages.filter(message => message.role === "user").at(-1)?.content ?? "" : input.messages.at(-1)?.content ?? "";
      const routinePlanningOnly = !editingRoutine && !stored &&
        (explicitRoutinePlanningRequest(planningRequest) || !selected && isRoutinePlanningAnswer(input.messages));
      const savedTask = !input.executionChoiceId && !editingRoutine && dependencies.getActiveExecution
        ? await dependencies.getActiveExecution(email, input.agentId) : null;
      let activeTask = parseExecutionTask(savedTask);
      if (savedTask && !activeTask && !closeRequest && !routinePlanningOnly && !isRetiredExecutionMode((savedTask as { mode?: string }).mode))
        throw new AgentChatError("This task's complete instructions are unavailable or too long. Start a new conversation with its complete current requirements.", 409, false);
      let executionTask: ExecutionTask | undefined;
      let executionPreference: ExecutionMode | undefined = activeTask?.connectedTools || activeTask?.workflow === "tools" || activeTask?.methodPending ? undefined : activeTask?.mode;
      let savedHistory: ChatHistorySnapshot | undefined;
      let memoryHead: number | undefined;
      let profile: AgentMemoryData | null | undefined;
      let filter: MemoryFilter;
      const blocked = (value: string) => profile === null || !!filter?.matches(value);
      const restartTask = () => new AgentChatError("This earlier task may contain excluded information. Start a new conversation with its complete current instructions.", 409, false);
      // Only the latest user instruction defines a new task. Keep useful
      // sentences from older turns out of the task's authorization.
      const newTaskScope = (instructions: string[]) => {
        const latest = instructions.at(-1);
        const history = profile === null ? [] : instructions.slice(0, -1).map(text => filter?.clean(text) ?? text).filter(Boolean);
        return createExecutionScope(latest ? [...history, latest] : []);
      };
      // Never rewrite an authorization or selectively remove constraints from
      // an unfinished task. Reject reuse if the original scope is affected.
      const taskBlocked = (task: { summary: string; scope?: string; pendingInstructions?: string[] }) =>
        blocked(task.summary) || !!task.scope && blocked(task.scope) || task.pendingInstructions?.some(blocked);
      async function loadPrivacy() {
        profile = dependencies.loadProfile ? await dependencies.loadProfile(email!, input!.agentId)
          .then(result => result.data).catch(() => null) : undefined;
        checkStopped();
        filter = memoryFilter(profile);
        if (activeTask && taskBlocked(activeTask)) {
          // Closing the browser is independent of its old task.
          if (!closeRequest || closeFollowup) throw restartTask();
          activeTask = null;
          executionPreference = undefined;
        }
        if (selected && (taskBlocked(selected.choice) || blocked(planningRequest))) throw restartTask();
        if (stored?.messages.some(turn => blocked(turn.content))) throw restartTask();
      }
      let connectedToolsOnly: string[] | undefined;
      let recordedContext = "";
      let routinePlanningSource: string | undefined;
      const target = input.browserTarget;
      const requestedModeHint = !closeFollowup && !editingRoutine && !stored && !selected ? target?.provider ?? explicitExecutionMode(input.messages.at(-1)?.content ?? "") : undefined;
      async function reserveHistory() {
        checkStopped();
        if (!dependencies.reserveHistory) return null;
        const result = await dependencies.reserveHistory(email!, input!);
        if (result.replay) return Response.json({ ...result.replay, history: result.history }, { headers });
        reserved = { email: email!, agentId: input!.agentId, requestId: result.requestId, editing: Boolean(editingRoutine) };
        savedHistory = result.history;
        memoryHead = result.memoryHead;
        executionPreference = resolveConversationExecutionPreference(result.history.messages) ?? executionPreference;
        if (input!.steeringRequestId) {
          activeTask = result.steeringTask ?? null;
          // Assessment can be interrupted before a task was recorded. Recover
          // only that run's real instruction, never an older completed scope.
          if (!activeTask && result.steeringHistory) {
            const prior = result.steeringHistory;
            const latest = prior.at(-1);
            const real = prior.filter(message => message.role === "user" && !message.automatic && !message.routineEditFeedback);
            const mode = executionPreference ?? explicitExecutionMode(real.at(-1)?.text ?? "");
            const choice = latest?.automatic ? prior.at(-2)?.executionChoice : undefined;
            if (latest?.role === "user" && real.length) {
              activeTask = { mode: mode ?? "automatic", ...(!mode ? { methodPending: true as const } : {}),
                summary: choice?.summary ?? real.at(-1)!.text.slice(0, 1200), scope: createExecutionScope(real.map(getPreviewMessageContent)) };
            }
          }
        }
        checkStopped();
        return null;
      }
      async function respond(reply: AgentReply, continuationContext?: AgentContinuationContext) {
        checkStopped();
        if (browserClosureResponse) reply.response = `${browserClosureResponse}\n\n${reply.response}`;
        if (executionPreference && !reply.routine && !editingRoutine) reply.executionPreference = executionPreference;
        const history = reserved && dependencies.finishHistory ? await dependencies.finishHistory(email!, input!.agentId, reserved.requestId, reply, undefined, undefined, continuationContext) : undefined;
        return Response.json({ ...reply, ...(continuationContext && history?.waitingForTools ? { continuation: history.waitingForTools } : {}), ...(history ? { history } : {}) }, { headers });
      }
      async function recordContext(task: ExecutionTask) {
        checkStopped();
        const serialized = JSON.stringify(task);
        if (reserved && dependencies.recordExecution && serialized !== recordedContext) {
          await dependencies.recordExecution(email!, input!.agentId, reserved.requestId, task);
          recordedContext = serialized;
        }
        checkStopped();
      }
      if (!input.continuationId) {
        const replay = await reserveHistory(); if (replay) return replay;
        await loadPrivacy();
        // Supersede waiting work only after the current revision is reserved.
        if (!dependencies.reserveHistory) await dependencies.revokeContinuations?.(email, input.agentId);
      }
      if (target) {
        const live = await dependencies.getBrowserSession?.(email, input.agentId, target.provider, signal);
        checkStopped();
        if (!live || live.status !== "running" || live.provider !== target.provider || live.sessionId !== target.sessionId)
          throw new AgentChatError("This browser session ended or changed. Open the current browser before sending another command.", 409, false);
        if (closeRequest?.provider && closeRequest.provider !== target.provider)
          throw new AgentChatError("Switch to the browser you want to close first.", 409, false);
        executionPreference = target.provider;
        if (activeTask?.mode !== target.provider && activeTask?.mode !== "automatic") activeTask = null;
      }
      // Session lifecycle is an explicit user command, not a website task. A
      // browser_task invocation would start/reuse a browser and spend a model
      // turn; closing needs neither and must never resume the old objective.
      if (closeRequest) {
        if (!dependencies.closeBrowserSession) throw new AgentChatError("Browser closure is unavailable. Check Browser before continuing.", 503, false);
        let provider = target?.provider ?? closeRequest.provider ?? (activeTask && !activeTask.connectedTools && !activeTask.methodPending && activeTask.mode !== "automatic"
          ? activeTask.mode : executionPreference === "steel" || executionPreference === "playwright" ? executionPreference : undefined);
        let expectedSessionId = target?.sessionId;
        try {
          if (!provider) {
            if (!dependencies.getBrowserSession) throw new AgentChatError("The current browser could not be identified. Specify Cloud Steel or Local Playwright.", 503, false);
            const providers: BrowserProvider[] = ["playwright", "steel"];
            const sessions = await Promise.all(providers.map(target => dependencies.getBrowserSession!(email, input.agentId, target, signal)));
            checkStopped();
            if (sessions.some((browser, index) => browser.provider !== providers[index] ||
              !["running", "starting", "stopped", "expired", "not_configured", "error"].includes(browser.status) ||
              browser.status === "error" && !browser.sessionId))
              throw new AgentChatError("Browser status could not be confirmed. Refresh Browser before trying to close it.", 503, false);
            const candidates = sessions.filter(browser => browser.status === "running" || browser.status === "starting" ||
              browser.status === "error" && Boolean(browser.sessionId));
            if (!candidates.length) {
              if (!closeFollowup) return await respond({ response: "There is no active browser session to close for this agent." });
              browserClosureResponse = "There is no active browser session to close for this agent.";
            }
            if (candidates.length > 1) return await respond({ response: "Both Cloud Steel and Local Playwright have active sessions. Send “Close the Cloud Steel browser” or “Close the Local Playwright browser” to choose which one to close." });
            provider = candidates[0]?.provider;
            // Another tab can replace this browser before we acquire the close lease.
            expectedSessionId = candidates[0]?.sessionId ?? undefined;
          }
          if (provider) {
            checkStopped();
            dispatched = true;
            const closed = await dependencies.closeBrowserSession(email, input.agentId, provider, signal, expectedSessionId);
            executionCompleted = true;
            checkStopped();
            if (closed.provider !== provider || closed.status !== "stopped" || closed.sessionId !== null || closed.viewerUrl !== null ||
              typeof closed.message !== "string" || !closed.message.trim() || closed.message.length > 1000)
              throw new AgentChatError("Browser closure could not be confirmed. Refresh Browser to check its status.", 503, false);
            const response = `${provider === "steel" ? "Cloud Steel" : "Local Playwright"}: ${closed.message}`;
            if (!closeFollowup) return await respond({ response });
            browserClosureResponse = response;
          }
          // The browser objective ended. Continue only the user's delivery
          // request, retaining report text in history and the provider preference.
          activeTask = null;
        } catch (error) {
          if (error instanceof AgentChatError) throw error;
          if (error instanceof BrowserRuntimeError) throw new AgentChatError(error.message, error.status, false);
          // Provider bodies may contain connection secrets. Return only a
          // local message; neither log the body nor claim that Close succeeded.
          throw new AgentChatError("Browser closure could not be confirmed. Refresh Browser to check its status.", 503, false);
        }
      }
      // Preserve the inherited scope before account discovery or assessment can
      // be interrupted. The new text stays pending until assessment confirms
      // whether it continues this task or starts a new authorized scope.
      if (activeTask && !stored && !selected && !editingRoutine && !routinePlanningOnly) await recordContext({ ...activeTask,
        pendingInstructions: [...(activeTask.pendingInstructions ?? []), input.messages.at(-1)!.content] });
      if (savedHistory && !target && !input.executionChoiceId && !input.steeringRequestId && !stored && !editingRoutine && !activeTask && !routinePlanningOnly && !closeRequest) {
        try {
          const answer = answerMethodPicker(savedHistory, dependencies.browserConfigured, newTaskScope);
          const picker = answer?.task ?? answer?.reply?.executionChoice;
          if (picker && taskBlocked(picker)) throw restartTask();
          if (answer?.reply) return await respond(answer.reply);
          if (answer?.task) {
            executionTask = answer.task;
            executionPreference = answer.task.mode;
          }
        } catch (error) {
          if (!(error instanceof ExecutionScopeError)) throw error;
          throw new AgentChatError(EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, 409, false);
        }
      }
      if (input.executionChoiceId) {
        if (!selected || !input.executionMode || selected.retryMode && selected.retryMode !== input.executionMode || !selected.choice.options.some(option => option.id === input.executionMode && option.available))
          throw Object.assign(new AgentChatError(EXECUTION_CHOICE_UNAVAILABLE_MESSAGE, 409, false), { code: "EXECUTION_CHOICE_UNAVAILABLE" });
        try {
          const userInstructions = selected.userInstructions ?? selected.messages.filter(message => message.role === "user").map(message => message.content);
          const scope = selected.choice.scope ? continueExecutionScope(selected.choice.scope) : newTaskScope(userInstructions);
          if (!routinePlanningOnly) executionTask = { mode: input.executionMode, summary: selected.choice.summary, scope };
          executionPreference = input.executionMode;
        } catch (error) {
          if (!(error instanceof ExecutionScopeError)) throw error;
          throw new AgentChatError("This task's complete instructions are unavailable or too long. Send its complete current requirements in a new conversation before choosing a method.", 409, false);
        }
      }
      if (executionTask) await recordContext(executionTask);
      // A saved browser pause already has an owner-verified method and scope.
      // Simple login/verification acknowledgements can return to that browser
      // without waiting for task assessment or unrelated account discovery.
      if (!routinePlanningOnly && !selected && !editingRoutine && !stored && activeTask && activeTask.mode !== "automatic" && !activeTask.pendingInstructions &&
        isBrowserResumeAcknowledgement(input.messages.at(-1)!.content)) {
        try {
          executionTask = { ...activeTask, scope: continueExecutionScope(activeTask.scope, input.messages.at(-1)!.content) };
        } catch (error) {
          if (!(error instanceof ExecutionScopeError)) throw error;
          throw new AgentChatError("This task's complete instructions are unavailable or too long. Start a new conversation with its complete current requirements.", 409, false);
        }
      }
      if (routinePlanningOnly) {
        // A remembered method is a draft preference, never permission to resume
        // the old task. Convert only explicit references to its verified scope.
        if (requestedModeHint) executionPreference = requestedModeHint;
        if (!selected && activeTask?.scope && isRoutineTaskConversionRequest(planningRequest)) {
          try { routinePlanningSource = readExecutionScope(activeTask.scope).currentTaskInstructions.join("\n\n"); }
          catch (error) {
            if (!(error instanceof ExecutionScopeError)) throw error;
            throw new AgentChatError("The previous task's complete instructions are unavailable. Describe the work to include in this routine.", 409, false);
          }
        }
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
      const question = input.messages.at(-1)?.content.trim() ?? "";
      const canRead = !stored && !editingRoutine && !selected && !executionTask && !input.steeringRequestId && !closeFollowup;
      if (input.documentIds && (!canRead || !dependencies.answerFromKnowledge)) {
        throw new AgentChatError("Finish the current task before asking about attached files.", 409, false);
      }
      if (canRead && dependencies.answerFromKnowledge && /^\/docs(?:\s|$)/i.test(question)) {
        const answer = await dependencies.answerFromKnowledge(email,input.agentId,question,signal,undefined,input.documentIds);
        return await respond({response:answer ?? "No supporting passage found."});
      }
      // Explicit browser execution needs only that provider. Unrelated account
      // discovery must not delay or prevent a selected browser from starting.
      const browserSelected = !routinePlanningOnly && (executionTask && executionTask.mode !== "automatic" && executionTask.workflow !== "browser_and_tools" ||
        !executionTask && requestedModeHint && requestedModeHint !== "automatic");
      let access = !editingRoutine && !browserSelected && dependencies.getTools ? await dependencies.getTools(email, input.agentId, signal) : [];
      checkStopped();
      let tools = Array.isArray(access) ? access : access.tools;
      let readiness = Array.isArray(access) ? undefined : access.readiness;
      let catalog = !browserSelected && dependencies.getCatalog ? await dependencies.getCatalog() : undefined;
      if (stored && input.continuationId) {
        if (!ready(stored.requiredTools, readiness, catalog)) return Response.json({
          code: "CONNECTION_PENDING", continuation: { id: input.continuationId, requiredTools: stored.requiredTools },
          error: "Waiting for verified tool access.", retryable: false,
        }, { status: 409, headers });
        checkStopped();
        const replay = await reserveHistory(); if (replay) return replay;
        await loadPrivacy();
        const taken = dependencies.takeContinuation ? await dependencies.takeContinuation(email, input.agentId, input.continuationId) : null;
        if (!taken) throw new AgentChatError("This waiting task has expired or was already continued. Send the task again to continue.", 409, false);
        consumed = true;
        if (taken.timezone !== stored.timezone ||
          JSON.stringify(taken.requiredTools) !== JSON.stringify(stored.requiredTools) ||
          JSON.stringify(taken.messages) !== JSON.stringify(stored.messages)) {
          throw new AgentChatError("The waiting task changed. Review and send it again.", 409, false);
        }
        stored = taken;
        if (stored.messages.some(turn => blocked(turn.content))) throw restartTask();
      }
      const messages = selected ? savedHistory
        ? savedHistory.messages.filter(message => !message.source).map(message => ({ role: message.role, content: getPreviewMessageContent(message) }))
        : [...selected.messages, { role: "assistant" as const, content: "Choose a method before this task starts." }, { role: "user" as const, content: executionSelectionText(input.executionMode!) }]
        : stored?.messages ?? (closeFollowup
        ? [...input.messages.slice(0, -1), { role: "assistant" as const, content: browserClosureResponse! }, { role: "user" as const, content: closeFollowup.remainingTask }]
        : input.messages);
      if (stored && activeTask?.workflow === "tools") {
        // Connection resumption has no new user requirements. Its durable
        // delivery stage must not rediscover already-completed website work.
        executionTask = { ...activeTask };
        connectedToolsOnly = activeTask.connectedTools;
      }
      const connectionReply = !routinePlanningOnly && !stored && !editingRoutine && catalog ? explicitConnectionReply(messages.at(-1)!.content, catalog, readiness) : null;
      if (connectionReply) return await respond(connectionReply);
      // Reservation archives displaced turns. Load once afterwards and keep
      // reference data out of the current messages, tool permissions and scope.
      checkStopped();
      // If privacy controls cannot be read, keep this turn usable without
      // either source of optional memory. Never trust profile data from the client.
      const useHistory = profile === undefined || profile?.historyEnabled;
      const savedMemories = profile ? selectSavedMemories(profile, messages.at(-1)?.content ?? "") : [];
      const checkpoint = useHistory && memoryHead && savedHistory?.sessionId && dependencies.loadCheckpoint
        ? await dependencies.loadCheckpoint(email, input.agentId, memoryHead, savedHistory.sessionId, signal,
          savedHistory.messages.find(item => !item.source)?.id ?? Number.MAX_SAFE_INTEGER, profile ?? undefined)
        : undefined;
      const prior = useHistory ? checkpoint?.memory ?? await dependencies.loadMemory?.(email, input.agentId, signal, profile ?? undefined) : undefined;
      const memory = prior && filter ? filter.clean(prior) : prior;
      // Keep full, server-validated history for authorization and continuation
      // checks. Only replace the completed model prefix. A rapid next send
      // retains every still-unsummarized turn in its original form.
      const fresh = checkpoint?.throughMessageId && savedHistory && !stored && !selected && !closeFollowup
        ? savedHistory.messages.filter(item => !item.source && item.id > checkpoint.throughMessageId)
          .map(item => ({ role: item.role, content: getPreviewMessageContent(item) }))
        : undefined;
      const turns = fresh?.length && fresh.at(-1)?.role === "user" ? fresh : messages;
      // A current, explicit instruction still applies to this turn. Leave the
      // server-validated transcript untouched for display and replay checks.
      const modelMessages = profile === null ? turns.slice(-1) : !filter ? turns : turns.map((turn, index) =>
        index === turns.length - 1 ? turn : { ...turn, content: filter!.clean(turn.content) || "[omitted]" });
      checkStopped();
      if (dependencies.assessTask && !routinePlanningOnly && !editingRoutine && !selected && !executionTask) {
        const assessment = closeFollowup ? { kind: "task" as const, summary: closeFollowup.remainingTask, matchingTools: [], prefersConnectedTools: true, requiresBrowser: false } : await dependencies.assessTask(modelMessages, { tools, catalog, readiness,
          ...(memory ? { memory } : {}),
          ...(savedMemories.length ? { savedMemories } : {}),
          ...(target && !closeFollowup ? { liveBrowser: target.provider } : {}),
          ...(executionPreference ? { executionPreference } : {}),
          browserAvailability: { playwright: dependencies.browserConfigured?.("playwright") ?? false, steel: dependencies.browserConfigured?.("steel") ?? false },
          ...(input.steeringRequestId ? { steering: true } : {}), ...(activeTask ? { activeTask } : {}) }, signal);
        checkStopped();
        if (assessment.kind === "conversation" && canRead && !requestedModeHint && dependencies.answerFromKnowledge) {
          const previous = modelMessages.at(-2)?.role === "assistant" && modelMessages.at(-2)?.content.includes("\n\n**Sources**\n")
            && modelMessages.at(-3)?.role === "user" ? modelMessages.at(-3)?.content : undefined;
          const answer = await dependencies.answerFromKnowledge(email,input.agentId,question,signal,previous);
          checkStopped();
          if (answer) return await respond({response:answer});
        }
        if (assessment.kind === "task") {
          const continuing = Boolean(activeTask && (stored || assessment.continuesTask === true));
          const pendingMode = continuing ? activeTask!.pendingInstructions?.map(explicitExecutionMode).findLast(mode => mode !== undefined) : undefined;
          const requestedMode = requestedModeHint ?? assessment.requestedMode ?? (assessment.prefersConnectedTools ? undefined : pendingMode);
          const workflow = target && !closeFollowup ? undefined : assessment.prefersConnectedTools === true && (!requestedMode || assessment.requiresBrowser === true)
            ? assessment.requiresBrowser === true ? "browser_and_tools" : "tools"
            : continuing && !requestedMode ? activeTask!.workflow : undefined;
          if (browserSelected && workflow) {
            // A selected browser remains fast for website-only work. Mixed
            // requests discover platform access only after assessment needs it.
            access = dependencies.getTools ? await dependencies.getTools(email, input.agentId, signal) : [];
            checkStopped();
            tools = Array.isArray(access) ? access : access.tools;
            readiness = Array.isArray(access) ? undefined : access.readiness;
            catalog = dependencies.getCatalog ? await dependencies.getCatalog() : undefined;
            checkStopped();
          }
          const useConnected = !requestedMode && assessment.matchingTools.length > 0 &&
            (assessment.prefersConnectedTools === true || !executionPreference && (!continuing || activeTask!.methodPending));
          const mode = workflow === "tools" ? "automatic" : requestedMode ?? (workflow === "browser_and_tools" ? executionPreference ?? "automatic" : useConnected ? "automatic" : continuing && !activeTask!.methodPending ? activeTask!.mode : executionPreference ??
            (assessment.matchingTools.length ? "automatic" : undefined));
          connectedToolsOnly = !requestedMode && continuing && activeTask!.connectedTools && assessment.prefersConnectedTools !== true
            ? activeTask!.connectedTools : useConnected ? assessment.matchingTools : undefined;
          if (workflow === "browser_and_tools") connectedToolsOnly = undefined;
          if (pendingMode && workflow !== "tools") executionPreference = pendingMode;
          if (requestedMode) executionPreference = requestedMode;
          let continuedScope: string | undefined;
          if (continuing) {
            try {
              continuedScope = [...(activeTask!.pendingInstructions ?? []), ...(!stored ? [messages.at(-1)!.content] : [])]
                .reduce((scope, instruction) => continueExecutionScope(scope, instruction), continueExecutionScope(activeTask!.scope));
            } catch (error) {
              if (!(error instanceof ExecutionScopeError)) throw error;
              throw new AgentChatError("This task's complete instructions are unavailable or too long. Start a new conversation with its complete current requirements.", 409, false);
            }
          }
          if (mode) {
            try {
              const userInstructions = savedHistory ? savedHistory.messages.filter(message => message.role === "user" && !message.automatic && !message.routineEditFeedback).map(getPreviewMessageContent)
                : messages.filter(message => message.role === "user").map(message => message.content);
              if (!stored && userInstructions.at(-1) !== messages.at(-1)!.content) userInstructions.push(messages.at(-1)!.content);
              if (stored && blocked(userInstructions.at(-1) ?? "")) throw restartTask();
              const scope = continuedScope ?? newTaskScope(userInstructions);
              executionTask = { mode, summary: continuing ? activeTask!.summary : assessment.summary, scope,
                ...(connectedToolsOnly?.length ? { connectedTools: connectedToolsOnly } : {}), ...(workflow ? { workflow } : {}) };
            } catch (error) {
              if (!(error instanceof ExecutionScopeError)) throw error;
              throw new AgentChatError("This task's complete instructions are unavailable or too long. Start a new conversation with its complete current requirements.", 409, false);
            }
          }
          else return await respond(methodPicker({
            summary: assessment.summary, timezone: stored?.timezone ?? input.timezone,
            ...(continuedScope ? { scope: continuedScope } : {}),
          }, dependencies.browserConfigured));
        }
      }
      checkStopped();
      if (executionTask) await recordContext(executionTask);
      const timezone = selected?.timezone ?? stored?.timezone ?? input.timezone;
      const browserTools = executionTask && executionTask.workflow !== "tools" && !connectedToolsOnly && dependencies.getBrowserTools
        ? await dependencies.getBrowserTools(email, input.agentId, executionTask.mode, signal, memory, target?.sessionId, timezone) : [];
      const browserAvailability = dependencies.browserConfigured ? {
        playwright: dependencies.browserConfigured("playwright"), steel: dependencies.browserConfigured("steel"),
      } : undefined;
      if (executionTask && executionTask.mode !== "automatic" && !browserTools.length)
        throw new AgentChatError("The selected browser is unavailable. Check its setup in Browser, or send the task again to choose another method.", 503);
      const authorizedTools = routinePlanningOnly ? [] : dependencies.assessTask ? executionTask ? [...(executionTask.mode === "automatic" || executionTask.workflow === "browser_and_tools" ? connectedToolsOnly ? tools.filter(tool => tool.type === "function" && connectedToolsOnly!.includes(tool.name)) : tools : []), ...browserTools] : [] : tools;
      checkStopped();
      dispatched = true;
      const result = await dependencies.execute({ name: savedAgent.name, description: savedAgent.description }, modelMessages, signal, authorizedTools,
        memory || savedMemories.length || routinePlanningOnly || catalog || editingRoutine || executionTask || browserAvailability ? { toolCatalog: catalog?.filter((tool) => tool.isActive) ?? [], timezone,
          ...(memory ? { memory } : {}),
          ...(savedMemories.length ? { savedMemories } : {}),
          ...(routinePlanningOnly ? { routinePlanningOnly: true, ...(routinePlanningSource ? { routinePlanningSource } : {}) } : {}),
          ...(browserAvailability ? { browserAvailability } : {}),
          ...(executionTask ? { executionTask } : {}),
          ...(executionPreference ? { executionPreference } : {}), ...(input.steeringRequestId ? { steering: true } : {}),
          ...(readiness ? { toolReadiness: readiness } : {}), ...(editingRoutine ? { editingRoutine } : {}),
          ...(editingRoutine && input.routineEditFeedback ? { routineEditFeedback: input.routineEditFeedback } : {}),
          ...(stored ? { resumingTask: { requiredTools: stored.requiredTools } } : {}) } : undefined);
      executionCompleted = true;
      checkStopped();
      const rawReply = typeof result === "string" ? { response: result } : result;
      // Neither the model nor a browser can author execution authority.
      const { resumeAfterConnection, continuation: ignoredContinuation, executionChoice: ignoredChoice, executionTask: ignoredTask, executionPreference: ignoredPreference, routineCapture: ignoredCapture, browserTaskReceipt, awaitingBrowserInput, executionStatus, executionCode, executionDetails, browserWorkflowComplete, ...reply } = rawReply;
      void ignoredContinuation;
      void ignoredChoice; void ignoredTask; void ignoredPreference; void executionStatus; void executionCode; void executionDetails;
      void ignoredCapture;
      const finalReply: AgentReply = reply;
      // Only the checked adapter receipt and this task's original scope can seed
      // a reusable method. Preserve them before mixed work advances to tools.
      if (executionTask?.scope && !routinePlanningOnly && !editingRoutine && !reply.routine && !reply.interaction && !reply.browserLogin && !reply.suggestedTools?.length && !awaitingBrowserInput) {
        const capture = createBrowserRoutineCapture(browserTaskReceipt, executionTask.scope, timezone);
        if (capture) finalReply.routineCapture = capture;
      }
      if (browserWorkflowComplete && executionTask?.workflow === "browser_and_tools") {
        executionTask = { ...executionTask, mode: "automatic", workflow: "tools" };
        await recordContext(executionTask);
      }
      if (executionTask && !reply.routine && (reply.interaction || reply.suggestedTools?.length || awaitingBrowserInput)) finalReply.executionTask = executionTask;
      let continuationContext: AgentContinuationContext | undefined;
      // Only an owner-scoped database read can attach a saved update target.
      if (reply.routine && editingRoutine) reply.routine = { ...reply.routine,
        edit: { routineId: editingRoutine.routineId, expectedVersion: editingRoutine.version } };
      if (resumeAfterConnection && !routinePlanningOnly && !reply.routine && !reply.interaction && !editingRoutine && reply.suggestedTools?.length && catalog && readiness && dependencies.saveContinuation) {
        const suggestions = resolveToolSuggestions(reply.suggestedTools.map(({ slug, reason }) => ({ slug, reason })), catalog);
        const slugs = suggestions?.map(({ slug }) => slug) ?? [];
        const snapshotComplete = slugs.length && slugs.every((slug) => readiness.filter((state) => state.slug === slug).length === 1);
        // A model may present access cards for an already-ready account. Give
        // that initial task one continuation, but never loop on the same ready
        // cards returned by a resumed task.
        if (snapshotComplete && (!stored || !ready(slugs, readiness, catalog))) {
          checkStopped();
          const context = { messages: filter || profile === null ? modelMessages : messages, timezone: stored?.timezone ?? input.timezone, requiredTools: slugs };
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
      if (signal.aborted) error = new AgentChatError(stopMessage, 499, false);
      if (browserClosureResponse) error = new AgentChatError(`${browserClosureResponse}\n\n${error instanceof AgentChatError
        ? error.message : "The report delivery could not continue. Check tool access and continue the remaining report task."}`, error instanceof AgentChatError ? error.status : 500, false);
      const choiceUnavailable = error instanceof AgentChatError && "code" in error && error.code === "EXECUTION_CHOICE_UNAVAILABLE";
      const conflict = error instanceof AgentChatError && "history" in error ? parseChatHistorySnapshot(error.history) : null;
      if (conflict && error instanceof AgentChatError) return Response.json({ error: error.message, code: choiceUnavailable ? "EXECUTION_CHOICE_UNAVAILABLE" : "CHAT_HISTORY_CONFLICT", history: conflict, retryable: false }, { status: error.status, headers });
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
        ...(choiceUnavailable ? { code: "EXECUTION_CHOICE_UNAVAILABLE" } : {}),
        ...(!retryable ? { retryable: false } : {}), ...(history ? { history } : {}) }, { status: error.status, headers });
      console.error("[agent-chat] Could not complete the chat request.");
      return Response.json({ error: "We couldn’t complete this request. Please try again.",
        ...(!retryable ? { retryable: false } : {}), ...(history ? { history } : {}) }, { status: 500, headers });
    } finally {
      detachAbort?.();
      if (runKey && active.get(runKey) === run) active.delete(runKey);
      completeRun?.();
    }
  };
}
