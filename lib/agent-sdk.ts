import "server-only";
import OpenAI from "openai";
import { Agent, OpenAIResponsesModel, Runner, RunContext, ToolCallError, assistant, user, tool, type Tool, type ModelResponse } from "@openai/agents";
import { AgentChatError, type ChatMessage } from "./agent-chat-validation";
import { MAX_ASSISTANT_MESSAGE_LENGTH } from "./agent-preview";
import { buildAgentInstructions, type AgentCapabilityContext } from "./agent-behavior";
import { parseQuestionRequest, questionToolInputSchema } from "./agent-interaction";
import { parseAgentReply, type AgentReply } from "./agent-response";
import { nativeRoutineDraftSchema, nativeSuggestionToolInputSchema, normalizeNativeRoutineDraft, validTimezone } from "./agent-routine";
import { applyRoutineDefaults, asksForLocalZone, mentionsTimezone, routineBrowserDefault, routinePlanningToolSchema, type RoutinePlanningDefaults } from "./agent-routine-planning";
import { routinePlanningAnswerStart } from "./agent-execution-intent";
import { requestedTimezone, scheduleRequestText } from "./routine-timezone";
import type { ToolCatalogItem } from "./tool-catalog";
import type { AgentToolReadiness } from "./agent-tool-readiness";
import type { RoutineRecordSummary } from "./agent-routines-validation";
import type { RoutineEditFeedback } from "./agent-routine-feedback";
import { createEmailRouting, DuplicateEmailSendError, validateEmailToolArguments } from "./agent-email-safety";
import { ComposioError } from "./composio";
import { buildScheduledAgentInstructions, combineScheduledStatuses, scheduledAgentResultSchema, scheduledToolEvidence, type ScheduledAgentContext, type ScheduledAgentResult } from "./scheduled-agent";
import { parseExecutionTask, type ExecutionTask } from "./agent-execution-choice";
import { ExecutionScopeError, readExecutionScope } from "./agent-execution-scope";
import { browserToolNames, checkedBrowserTaskReceipt, browserReceiptText, browserReceiptInteraction, type BrowserTaskReceipt } from "./browser-task-receipt";
import { DEFAULT_AGENT_BASE_URL, DEFAULT_AGENT_MODEL, getAgentApiKey, getAgentModelConfig, type AgentModelConfig } from "./agent-model-config";
import { createModelRetryFetch } from "./model-request-retry";
import { buildRoutineRunDetails, type RoutineRunDetails, type RoutineRunUsage } from "./routine-run-details";
import { SAVED_MEMORY_RULES, type SavedMemoryReference } from "./agent-memory-profile";
import { PREVIOUS_CONVERSATION_RULES, previousConversationContext } from "./agent-memory-context";

export const AGENT_MODEL = DEFAULT_AGENT_MODEL;
export const AGENT_BASE_URL = DEFAULT_AGENT_BASE_URL;
export const AGENT_TIMEOUT_MS = 960_000;
export const SCHEDULED_AGENT_MAX_TURNS = 20;
const readOnlyDiscoveryTools = new Set(["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"]);
export type ExecutableAgent = { name: string; description: string | null };
export type AgentPlanningContext = { toolCatalog: ToolCatalogItem[]; timezone: string; memory?: string; savedMemories?: SavedMemoryReference[]; browserAvailability?: AgentCapabilityContext["browserAvailability"]; toolReadiness?: AgentToolReadiness[]; editingRoutine?: RoutineRecordSummary; routineEditFeedback?: RoutineEditFeedback; resumingTask?: { requiredTools: string[] }; executionTask?: ExecutionTask; executionPreference?: AgentCapabilityContext["executionPreference"]; routinePlanningOnly?: boolean; routinePlanningSource?: string; steering?: boolean };
export type AgentExecutorReply = AgentReply & { executionStatus?: ScheduledAgentResult["status"]; executionCode?: string; executionDetails?: RoutineRunDetails; awaitingBrowserInput?: true; browserWorkflowComplete?: true; browserTaskReceipt?: BrowserTaskReceipt };

type Options = {
  getApiKey?: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
  getModelConfig?: () => AgentModelConfig;
};

class ScheduledToolStoppedError extends Error {}

/** Empty/malformed provider replies must fail once instead of starting another model turn. */
class CheckedResponsesModel extends OpenAIResponsesModel {
  async getResponse(request: Parameters<OpenAIResponsesModel["getResponse"]>[0]) {
    const result = await super.getResponse(request);
    // Responses can return HTTP 200 with an incomplete or failed envelope.
    const envelope = result.providerData;
    if (envelope?.status !== "completed" || envelope.error || envelope.incomplete_details) {
      throw new AgentChatError("The model did not finish a usable reply. Retry your message.", 502);
    }
    // Validate the raw items before the SDK dispatches tools. Its normalized
    // output can omit provider completion statuses and refusal content.
    if (!Array.isArray(envelope.output)) throw unusableResponse();
    const callIds = new Set<string>();
    for (const value of envelope.output) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw unusableResponse();
      const item = value as Record<string, unknown>;
      if (item.type === "reasoning") continue;
      if (item.type === "function_call") {
        if ((item.status !== undefined && item.status !== "completed") ||
            typeof item.name !== "string" || !item.name.trim() ||
            typeof item.call_id !== "string" || !item.call_id.trim() ||
            typeof item.arguments !== "string" || !item.arguments.trim() || callIds.has(item.call_id)) throw unusableResponse();
        callIds.add(item.call_id);
        continue;
      }
      if (item.type !== "message" || item.role !== "assistant" || item.status !== "completed" || !Array.isArray(item.content)) throw unusableResponse();
      for (const part of item.content) {
        if (!part || typeof part !== "object" || Array.isArray(part) || part.type !== "output_text") throw unusableResponse();
      }
    }
    // The SDK replays providerData on the next tool turn. Keep opaque IDs and
    // encrypted state, but never replay a gateway's private plaintext reasoning.
    for (const item of result.output) {
      if (item.type === "reasoning" && item.providerData) {
        delete item.providerData.reasoning_content;
        delete item.providerData.content;
      }
    }
    return checkModelResponse(result);
  }
}

function unusableResponse() {
  return new AgentChatError("The model did not return a usable reply. Retry your message.", 502);
}

function checkModelResponse(result: ModelResponse): ModelResponse {
    // stopAtToolNames runs after a batch of function calls has executed. A draft
    // or question must wait for the user, so reject mixed/duplicate stopping
    // calls before the SDK can run a companion external action.
    const calls = result.output.filter((item) => item.type === "function_call");
    const stoppingTools = new Set(["request_user_input", "propose_routine", "suggest_tools", "complete_routine"]);
    if (calls.length > 1 && calls.some((item) => stoppingTools.has(item.name) || browserToolNames.has(item.name))) {
      throw new AgentChatError("The agent returned conflicting actions and a draft or question. Retry your message.", 502);
    }
    let useful = false;
    for (const item of result.output) {
      if (item.type === "function_call") useful = true;
      if (item.type !== "message" || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (!part || typeof part !== "object") continue;
        if (part.type !== "output_text") continue;
        if (typeof part.text !== "string" || !part.text.trim() || part.text.length > MAX_ASSISTANT_MESSAGE_LENGTH) {
          throw new AgentChatError("The model did not return a usable reply. Retry your message.", 502);
        }
        useful = true;
      }
    }
    if (!useful) throw new AgentChatError("The model did not return a usable reply. Retry your message.", 502);
    return result;
}

function hasCompleteProviderTokenUsage(response: ModelResponse): boolean {
  const rawUsage = response.providerData?.usage;
  if (!rawUsage || typeof rawUsage !== "object" || Array.isArray(rawUsage)) return false;
  const usage = rawUsage as Record<string, unknown>;
  const keys = ["input_tokens", "output_tokens", "total_tokens"];
  return keys.every(key => {
    const count = usage[key];
    return typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
  });
}

/** Client/key creation is lazy: the application can build before a key is configured. */
export function createAgentExecutor(options: Options = {}) {
  const runner = new Runner({ tracingDisabled: true, traceIncludeSensitiveData: false });
  return async (savedAgent: ExecutableAgent, messages: ChatMessage[], signal: AbortSignal, externalTools: Tool[] = [], planning?: AgentPlanningContext, scheduled?: ScheduledAgentContext): Promise<AgentExecutorReply> => {
    const planningOnly = !scheduled && planning?.routinePlanningOnly === true;
    if (planningOnly && planning?.executionTask)
      throw new AgentChatError("Routine planning cannot execute a website task. Open a fresh routine draft.", 409, false);
    if (planning?.executionTask && !parseExecutionTask(planning.executionTask))
      throw new AgentChatError("This task's saved instructions are unavailable. Start the task again to choose an execution method.", 409, false);
    let modelConfig: AgentModelConfig;
    try { modelConfig = (options.getModelConfig ?? getAgentModelConfig)(); }
    catch { throw new AgentChatError("Set AGENT_MODEL_API to responses on the server.", 503); }
    const apiKey = options.getApiKey ? options.getApiKey()?.trim() : getAgentApiKey(modelConfig);
    if (!apiKey) throw new AgentChatError("Chat is not configured yet. Set APIXU_API_KEY on the server.", 503);
    const timeout = AbortSignal.timeout(AGENT_TIMEOUT_MS);
    const combinedSignal = AbortSignal.any([signal, timeout]);
    let externalInvoked = false;
    let browserStopped = false;
    let browserReceipt: BrowserTaskReceipt | undefined;
    const mixedWorkflow = !scheduled && planning?.executionTask?.workflow === "browser_and_tools";
    // Editing only produces questions and an unsaved draft. External task
    // execution belongs in a separate conversation, after leaving edit mode.
    // Legacy desktop tools are retained separately and cannot enter agent flow.
    const executableTools = planning?.editingRoutine || planningOnly ? [] : externalTools.filter((tool) => tool.type !== "function" || tool.name !== "desktop_task");
    if (mixedWorkflow && planning.executionTask!.mode !== "automatic") {
      const mode = planning.executionTask!.mode;
      const browsers = executableTools.filter(item => item.type === "function" && browserToolNames.has(item.name));
      if (browsers.length !== 1 || browsers[0]?.type !== "function" ||
          browsers[0].name === "local_browser_task" && mode !== "playwright" ||
          browsers[0].name === "cloud_browser_task" && mode !== "steel")
        throw new AgentChatError("The selected browser could not be verified. Check its setup and choose the method again.", 503, false);
    }
    // A model-authored browser subtask cannot grant itself new permission.
    // Populate its authority from actual user messages (or the saved routine
    // instructions supplied as the scheduled user message), before the Runner.
    let authorizedScope: string;
    if (planning?.executionTask) {
      try {
        const scope = planning.executionTask.scope;
        if (typeof scope !== "string") throw new ExecutionScopeError("Original task instructions are unavailable.");
        readExecutionScope(scope);
        authorizedScope = scope;
      } catch (error) {
        if (!(error instanceof ExecutionScopeError)) throw error;
        throw new AgentChatError("This task's saved instructions are unavailable. Start the task again to choose an execution method.", 409, false);
      }
    } else {
      authorizedScope = messages.filter((message) => message.role === "user").map((message) => message.content).join("\n\n");
    }
    for (const executable of executableTools) {
      if (executable.type === "function" && browserToolNames.has(executable.name)) {
        (executable as typeof executable & { setAuthorizedScope?: (scope: string) => void }).setAuthorizedScope?.(authorizedScope);
      }
    }
    const feedback = planning?.editingRoutine ? planning.routineEditFeedback : undefined;
    const emailRouting = createEmailRouting(messages, [
      ...(planningOnly && planning?.routinePlanningSource ? [planning.routinePlanningSource] : []),
      ...(planning?.editingRoutine ? [planning.editingRoutine.name, planning.editingRoutine.goal, planning.editingRoutine.instructions] : []),
      ...(feedback ? [JSON.stringify(feedback)] : []),
    ]);
    const routedEditingRoutine = planning?.editingRoutine ? { ...planning.editingRoutine,
      name: emailRouting.routeText(planning.editingRoutine.name), goal: emailRouting.routeText(planning.editingRoutine.goal),
      instructions: emailRouting.routeText(planning.editingRoutine.instructions) } : undefined;
    const routedFeedback = feedback ? JSON.parse(emailRouting.routeText(JSON.stringify(feedback))) as RoutineEditFeedback : undefined;
    const previousConversation = previousConversationContext(planning?.memory);
    const savedMemories = !scheduled && planning?.savedMemories?.length ? planning.savedMemories : undefined;
    const serverTime = (options.now?.() ?? new Date()).toISOString();
    const browserTimezone = planning && validTimezone(planning.timezone) ? planning.timezone : "UTC";
    // Carry the user's zone through timing answers, without borrowing one from
    // an unrelated turn, a model reply, or the content of a scheduled message.
    const timingRequests = planningOnly || planning?.editingRoutine
      ? messages.slice(planning?.editingRoutine ? 0 : routinePlanningAnswerStart(messages) ?? -1)
        .filter(message => message.role === "user").map(message => scheduleRequestText(message.content))
      : [];
    const requestedZone = requestedTimezone(timingRequests.join("\n"));
    const defaults: RoutinePlanningDefaults = {
      now: new Date(serverTime),
      timezone: planning?.editingRoutine?.schedule.timezone ?? requestedZone ?? browserTimezone,
      savedStartDate: planning?.editingRoutine?.schedule.startDate,
      provider: planning?.editingRoutine?.browser?.provider ?? routineBrowserDefault(planning?.executionPreference, planning?.browserAvailability),
    };
    const emailSends = new Set<string>();
    const scheduledSteps: { name: string; status: ScheduledAgentResult["status"] }[] = [];
    const scheduledToolkitsConfirmed = new Set<string>();
    let scheduledHalt: ScheduledAgentResult["status"] | undefined;
    let scheduledUsage: RoutineRunUsage | undefined;
    const scheduledDetails = () => buildRoutineRunDetails({ steps: scheduledSteps.map(step => ({ ...step, phase: "tool" })),
      ...(scheduledUsage ? { usage: scheduledUsage } : {}) }) ?? undefined;
    const scheduledReport = (status: ScheduledAgentResult["status"], detail?: string): AgentExecutorReply => {
      const summary = status === "uncertain" ? "An action's outcome is uncertain. Check the connected service before repeating that work."
        : status === "failed" ? "A required tool step failed; the full routine did not complete."
        : "The routine stopped before all required work could be confirmed.";
      const confirmed = [...new Set(scheduledSteps.filter((step) => step.status === "succeeded").map((step) => step.name.replaceAll("_", " ")))];
      return { response: [detail, summary, confirmed.length ? `Confirmed tool steps: ${confirmed.join("; ")}.` : ""].filter(Boolean).join("\n\n").slice(0, 8000),
        executionStatus: status, executionCode: status === "uncertain" ? "ROUTINE_ACTION_UNCERTAIN" : status === "failed" ? "ROUTINE_TOOL_FAILED" : "ROUTINE_ACTION_UNCONFIRMED",
        executionDetails: scheduledDetails() };
    };
    try {
      const client = new OpenAI({
        baseURL: modelConfig.baseURL,
        apiKey,
        timeout: AGENT_TIMEOUT_MS,
        maxRetries: 0,
        fetch: createModelRetryFetch(options.fetch),
      });
      let askedQuestions = false;
      let structuredDraft = false;
      let scheduledResult: ScheduledAgentResult | undefined;
      const questions = tool({
        name: "request_user_input", description: "Ask only for remaining material task details using guided cards, including every follow-up. Use mode single with options [] for exact inputs, requiresText true on choices needing inline elaboration, and inputType text/textarea/email/url/date/time/datetime-local with a helpful inputPlaceholder. Reuse all supplied answers and destinations. Stop and wait for the user's actual selectable or typed answers instead of asking them to paste details into ordinary chat.",
        parameters: questionToolInputSchema,
        execute: async (input) => {
          const parsed = parseQuestionRequest(input);
          if (!parsed) throw new AgentChatError("The agent returned unclear questions. Retry your message.", 502);
          askedQuestions = true;
          return JSON.stringify({ response: "A few details will help me continue.", interaction: parsed });
        },
      });
      const planningTools = !scheduled && planning ? [
        tool({ name: "propose_routine", description: `Present a routine draft for review. Use null timezone for ${defaults.timezone}, null startDate for ${defaults.savedStartDate ?? "the next eligible local occurrence"}. Never request the default timezone from the user. Supply the routine fields directly, including empty tools [] and monthDay null where applicable. This does not save, schedule, or execute it.`, parameters: routinePlanningToolSchema, errorFunction: null,
          execute: async (input) => {
            const draft = nativeRoutineDraftSchema.safeParse(applyRoutineDefaults(input, defaults));
            if (!draft.success) throw new AgentChatError("I couldn’t validate the routine. Check the time, repeat days and date range, then try again.", 502);
            const envelope = { response: "Here is a routine draft to review.", routine: normalizeNativeRoutineDraft(draft.data) };
            parseAgentReply(JSON.stringify(envelope), planning.toolCatalog);
            structuredDraft = true;
            return JSON.stringify(envelope);
          } }),
        tool({ name: "suggest_tools", description: "Suggest all catalog integrations required by the user's immediate task or requested connection. For a fully specified immediate task blocked before any external action, set resumeAfterConnection true to continue after verified access. Set false for connection-only requests, routine drafts, or after external actions. Collect missing recipient/content/task details first. This does not authorize or execute anything.", parameters: nativeSuggestionToolInputSchema, errorFunction: null,
          execute: async (input) => {
            const envelope = { response: "Review the suggested integrations for your request.", ...input };
            parseAgentReply(JSON.stringify(envelope), planning.toolCatalog);
            structuredDraft = true;
            return JSON.stringify(envelope);
          } }),
      ] : [];
      const complete = scheduled ? tool({
        name: "complete_routine", description: "Report this saved routine occurrence's factual terminal outcome. No chat questions, proposals, saves, or new actions are authorized by this completion.",
        parameters: scheduledAgentResultSchema, errorFunction: null,
        execute: async (input) => { scheduledResult = input; return JSON.stringify(input); },
      }) : undefined;
      const agent = new Agent({
        name: savedAgent.name,
        instructions: [scheduled ? buildScheduledAgentInstructions(savedAgent, scheduled, serverTime) : buildAgentInstructions(savedAgent, { availableTools: executableTools.flatMap((tool) => tool.type === "function" ? [tool.name] : []), nativeQuestionTool: true,
          ...(planning?.browserAvailability ? { browserAvailability: planning.browserAvailability } : {}),
          ...(planning?.executionTask ? { executionTask: planning.executionTask } : {}),
          ...(planning?.executionPreference ? { executionPreference: planning.executionPreference } : {}), ...(planning?.steering ? { steering: true } : {}),
          ...(planning?.resumingTask ? { resumingTask: planning.resumingTask } : {}),
          ...(planning ? { routinePlanning: { catalog: planning.toolCatalog, timezone: browserTimezone,
            toolReadiness: planning.toolReadiness, editingRoutine: routedEditingRoutine, routineEditFeedback: routedFeedback, planningOnly,
            ...(planningOnly && planning.routinePlanningSource ? { source: emailRouting.routeText(planning.routinePlanningSource) } : {}), serverTime } } : {}) }),
          previousConversation && PREVIOUS_CONVERSATION_RULES,
          savedMemories && SAVED_MEMORY_RULES, emailRouting.instructions].filter(Boolean).join("\n\n"),
        tools: [...executableTools.map((external) => external.type === "function" ? { ...external, invoke: async (...args: Parameters<typeof external.invoke>) => {
          // Once a prerequisite or acknowledgement fails, only completion may
          // continue. In particular, an uncertain send cannot be replayed.
          if (scheduledHalt) throw new ScheduledToolStoppedError("The routine has already stopped on an unconfirmed tool outcome.");
          if (browserStopped) throw new AgentChatError("The browser task stopped for user input or an unconfirmed result. Review it before continuing.", 409, false);
          if (mixedWorkflow && browserToolNames.has(external.name) && browserReceipt)
            throw new AgentChatError("The verified browser collector has already completed. Continue with its saved report rather than repeating website work.", 409, false);
          if (mixedWorkflow && !browserReceipt && !browserToolNames.has(external.name) && !readOnlyDiscoveryTools.has(external.name))
            throw new AgentChatError("Complete the verified browser collector before delivering its report through a connected tool.", 409, false);
          args[1] = emailRouting.restoreArguments(args[1]);
          validateEmailToolArguments(external.name, args[1], messages, emailSends);
          const dispatch = (external as typeof external & { executionState?: { dispatched: boolean } }).executionState;
          const discoveryOnly = readOnlyDiscoveryTools.has(external.name);
          // Provider adapters guard after schema validation. Plain runtime
          // tools need the same durable authorization before invocation.
          if (scheduled?.beforeExternalAction && !dispatch && !discoveryOnly) await scheduled.beforeExternalAction();
          if (!dispatch && !discoveryOnly) externalInvoked = true;
          try {
            const result = await external.invoke(...args);
            if (browserToolNames.has(external.name)) {
              browserReceipt = checkedBrowserTaskReceipt(result, external.name);
              if (mixedWorkflow && planning!.executionTask!.mode !== "automatic" && browserReceipt.provider !== planning!.executionTask!.mode)
                throw new AgentChatError("The selected browser returned an unconfirmed result. Check its page before continuing.", 502, false);
              browserStopped = !mixedWorkflow || browserReceipt.resultType !== "completed";
            }
            if (scheduled && !discoveryOnly) {
              const evidence = scheduledToolEvidence(external.name, args[1], result, scheduled.requiredToolkits);
              scheduledSteps.push(...evidence.steps);
              for (const slug of evidence.confirmedToolkits) scheduledToolkitsConfirmed.add(slug);
              if (evidence.status !== "succeeded") scheduledHalt = combineScheduledStatuses([scheduledHalt ?? "succeeded", evidence.status]);
            }
            return typeof result === "string" ? emailRouting.routeText(result) : result;
          }
          finally { if (dispatch?.dispatched && !discoveryOnly) externalInvoked = true; }
        } } : external), ...(complete ? [complete] : [questions]), ...planningTools],
        toolUseBehavior: mixedWorkflow ? (_context, results) => {
          const stoppingNames = new Set([questions.name, ...planningTools.map(item => item.name)]);
          const stopping = results.find(item => stoppingNames.has(item.tool.name) || browserToolNames.has(item.tool.name) && browserStopped);
          return stopping?.type === "function_output" ? { isFinalOutput: true, isInterrupted: undefined, finalOutput: typeof stopping.output === "string" ? stopping.output : JSON.stringify(stopping.output) }
            : { isFinalOutput: false, isInterrupted: undefined };
        } : { stopAtToolNames: [complete?.name ?? questions.name, ...planningTools.map((tool) => tool.name),
          ...(!scheduled ? [...browserToolNames] : [])] },
        model: new CheckedResponsesModel(client, modelConfig.model),
        modelSettings: { store: false, parallelToolCalls: false,
          retry: { maxRetries: 0 }, ...(planning?.executionTask?.mode !== undefined && planning.executionTask.mode !== "automatic" ? { maxTokens: 2000 } : {}) },
      });
      // The user already selected this browser. Invoke its sole server-loaded
      // adapter directly rather than spending a model turn routing the task.
      if (!scheduled && !mixedWorkflow && !planning?.editingRoutine && planning?.executionTask && planning.executionTask.mode !== "automatic") {
        const mode = planning.executionTask.mode;
        const selectedTools = agent.tools.filter(item => item.type === "function" && browserToolNames.has(item.name));
        const selected = selectedTools[0];
        if (executableTools.length !== 1 || selectedTools.length !== 1 || selected?.type !== "function" ||
            selected.name === "local_browser_task" && mode !== "playwright" || selected.name === "cloud_browser_task" && mode !== "steel") {
          throw new AgentChatError("The selected browser could not be verified. Check its setup and choose the method again.", 503, false);
        }
        combinedSignal.throwIfAborted();
        const task = readExecutionScope(authorizedScope).currentTaskInstructions.join("\n\n");
        await selected.invoke(new RunContext(), JSON.stringify({ task }));
        combinedSignal.throwIfAborted();
        if (!browserReceipt || browserReceipt.provider !== mode) throw new AgentChatError("The selected browser returned an unconfirmed result. Check its page before continuing.", 502, false);
        return browserExecutorReply(browserReceipt);
      }
      const input = [
        ...(previousConversation || savedMemories ? [user(JSON.stringify({
          ...(previousConversation ? { previousConversation } : {}), ...(savedMemories ? { savedMemories } : {}),
        }))] : []),
        ...emailRouting.messages.map((message) => message.role === "user" ? user(message.content) : assistant(message.content)),
      ];
      let result = await runner.run(agent, input, { signal: combinedSignal, maxTurns: scheduled ? SCHEDULED_AGENT_MAX_TURNS : 8 });
      // Repair redundant intake only on a non-executing draft turn. A model
      // correction can never repeat a browser action or a connected-tool call.
      if (!scheduled && (planningOnly || planning?.editingRoutine) && !executableTools.length &&
        typeof result.finalOutput === "string" && /time\s?zone/i.test(result.finalOutput)) {
        const explicitZone = timingRequests.some(mentionsTimezone);
        const first = parseAgentReply(emailRouting.restoreText(result.finalOutput), planning?.toolCatalog, defaults);
        const intake = first.interaction?.questions;
        const remaining = intake?.filter(question => !asksForLocalZone(question));
        const plainQuestion = !intake && !first.routine && !first.suggestedTools && asksForLocalZone({ prompt: first.response });
        if (!explicitZone && (plainQuestion || intake && remaining && remaining.length < intake.length)) {
          if (remaining?.length) return { response: `I’ll use **${defaults.timezone}** for this routine.`, interaction: { ...first.interaction!, questions: remaining } };
          combinedSignal.throwIfAborted();
          const corrected = agent.clone({ instructions: `${agent.instructions}\n\nThe local timezone is already known: ${defaults.timezone}. Do not request it. Call propose_routine with that zone and the supplied details, or ask only for other missing essentials.` });
          result = await runner.run(corrected, input, { signal: combinedSignal, maxTurns: 2 });
        }
      }
      // The SDK can fill missing counts with zero or infer the total. Only
      // aggregate complete raw provider counts, including measured zeroes.
      if (scheduled && result.rawResponses.length && result.rawResponses.every(hasCompleteProviderTokenUsage)) {
        const usage = result.runContext.usage;
        scheduledUsage = { requests: usage.requests, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens, coverage: "integration-model" };
      }
      // Cancellation can arrive after the SDK has produced its final result.
      // Keep that late result from confirming a stopped task or enabling retry.
      combinedSignal.throwIfAborted();
      if (browserReceipt && !scheduled && (!mixedWorkflow || browserStopped)) return browserExecutorReply(browserReceipt);
      const response = result.finalOutput;
      // The SDK can stringify malformed upstream content into "[object Object]".
      let hasText = false;
      let invalidText = false;
      for (const item of result.output) {
        if (item.type !== "message" || !Array.isArray(item.content)) continue;
        for (const part of item.content) {
          if (part.type !== "output_text") continue;
          hasText = true;
          if (typeof part.text !== "string") invalidText = true;
        }
      }
      if ((!hasText && !askedQuestions && !structuredDraft && !scheduledResult) || invalidText ||
        typeof response !== "string" || !response.trim() || response.length > MAX_ASSISTANT_MESSAGE_LENGTH) {
        throw new AgentChatError("The model did not return a usable reply. Retry your message.", 502);
      }
      if (scheduled) {
        let parsed = scheduledResult;
        if (!parsed) {
          try {
            const value: unknown = JSON.parse(emailRouting.restoreText(response));
            if (value && typeof value === "object" && ("interaction" in value || "routine" in value || "suggestedTools" in value)) return {
              response: "The saved routine requires details or tool access before it can execute in the background.", executionStatus: "blocked", executionCode: "ROUTINE_DETAILS_REQUIRED",
              executionDetails: scheduledDetails(),
            };
            const candidate = scheduledAgentResultSchema.safeParse(value); if (candidate.success) parsed = candidate.data;
          } catch { /* Completion schema below handles missing status. */ }
        }
        if (!parsed) {
          throw new AgentChatError("The routine stopped without a confirmed execution report.", 502);
        }
        const restored = emailRouting.restoreText(parsed.response);
        if (scheduledHalt) return scheduledReport(combineScheduledStatuses([scheduledHalt, parsed.status]), parsed.status === "succeeded" ? undefined : restored);
        if (parsed.status === "succeeded" && scheduled.requiredToolkits.some((slug) => !scheduledToolkitsConfirmed.has(slug))) return {
          ...scheduledReport("blocked"),
        };
        return { response: restored, executionStatus: parsed.status, executionDetails: scheduledDetails() };
      }
      const reply = parseAgentReply(emailRouting.restoreText(response), planning?.toolCatalog, planning ? defaults : undefined);
      if (externalInvoked) delete reply.resumeAfterConnection;
      if (mixedWorkflow && browserReceipt?.resultType === "completed") {
        const verifiedReport = emailRouting.restoreText(browserReceiptText(browserReceipt));
        const reportLimit = Math.max(0, MAX_ASSISTANT_MESSAGE_LENGTH - reply.response.length - 2);
        return { ...reply, response: reply.response.includes(browserReceipt.response) ? reply.response : `${verifiedReport.slice(0, reportLimit)}\n\n${reply.response}`,
          browserWorkflowComplete: true, browserTaskReceipt: browserReceipt };
      }
      return reply;
    } catch (error) {
      let failure: unknown = error;
      for (let depth = 0; depth < 4 && failure instanceof ToolCallError; depth++) failure = failure.error;
      if (scheduled && failure instanceof ScheduledToolStoppedError) return scheduledReport(scheduledHalt ?? "blocked");
      if (scheduled && externalInvoked) return scheduledReport(scheduledHalt ?? "uncertain");
      // Classify failures without logging upstream bodies, messages, or identifiers.
      // Local validation and deliberate cancellation do not need provider diagnostics.
      if (!(failure instanceof AgentChatError || failure instanceof ComposioError || failure instanceof DuplicateEmailSendError) && !signal.aborted) {
        const providerStatus = failure instanceof OpenAI.APIError ? failure.status : undefined;
        const status = typeof providerStatus === "number" && Number.isInteger(providerStatus) && providerStatus >= 100 && providerStatus <= 599 ? providerStatus : null;
        const category = timeout.aborted || failure instanceof OpenAI.APIConnectionTimeoutError ? "provider_timeout"
          : failure instanceof OpenAI.APIConnectionError ? "provider_transport"
          : failure instanceof OpenAI.APIError ? "provider_http" : "executor_failure";
        console.error("[agent-model] Request failed.", { category, status, model: modelConfig.model, externalInvoked });
      }
      if (failure instanceof DuplicateEmailSendError) throw new AgentChatError(failure.message, failure.status, externalInvoked ? false : failure.retryable);
      if (externalInvoked) throw new AgentChatError("A connected tool may have run before this reply stopped. Check its result before repeating the task, then start a new conversation.", 502, false);
      if (failure instanceof AgentChatError) throw failure;
      if (failure instanceof ComposioError) throw new AgentChatError(failure.message, failure.status);
      if (timeout.aborted || failure instanceof OpenAI.APIConnectionTimeoutError) throw new AgentChatError("The reply took too long. Retry your message.", 504);
      if (signal.aborted) throw new AgentChatError("The reply was stopped.", 499);
      if (failure instanceof OpenAI.APIError) {
        if (failure.status === 401 || failure.status === 403) throw new AgentChatError("The model provider denied access. Check its API key and whether it allows server applications.", 503);
        if (failure.status === 429) throw new AgentChatError("The model provider is busy or its quota is reached. Try again shortly.", 429);
      }
      // Upstream error bodies can contain prompts/credentials. Never return or log them.
      throw new AgentChatError("We couldn’t get a reply from the model provider. Retry your message.", 502);
    }
  };
}

export const executeAgentChat = createAgentExecutor();

function browserExecutorReply(receipt: BrowserTaskReceipt): AgentExecutorReply {
  const interaction = browserReceiptInteraction(receipt);
  return { response: browserReceiptText(receipt), ...(interaction ? { interaction } : {}),
    ...(receipt.resultType === "completed" ? { browserTaskReceipt: receipt } : {}),
    ...(receipt.browserLogin ? { browserLogin: receipt.browserLogin } : {}),
    ...(receipt.needsLogin || receipt.needsVerification || receipt.canContinue ? { awaitingBrowserInput: true as const } : {}),
  };
}
