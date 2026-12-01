import "server-only";
import OpenAI from "openai";
import { Agent, OpenAIChatCompletionsModel, Runner, ToolCallError, assistant, user, tool, type Tool } from "@openai/agents";
import { AgentChatError, type ChatMessage } from "./agent-chat-validation";
import { MAX_ASSISTANT_MESSAGE_LENGTH } from "./agent-preview";
import { buildAgentInstructions } from "./agent-behavior";
import { parseQuestionRequest, questionToolInputSchema } from "./agent-interaction";
import { parseAgentReply, type AgentReply } from "./agent-response";
import { nativeRoutineDraftSchema, nativeSuggestionToolInputSchema, validTimezone } from "./agent-routine";
import type { ToolCatalogItem } from "./tool-catalog";
import type { AgentToolReadiness } from "./agent-tool-readiness";
import type { RoutineRecordSummary } from "./agent-routines-validation";
import type { RoutineEditFeedback } from "./agent-routine-feedback";
import { createEmailRouting, DuplicateEmailSendError, validateEmailToolArguments } from "./agent-email-safety";
import { ComposioError } from "./composio";
import { buildScheduledAgentInstructions, hasFailedScheduledToolResult, scheduledAgentResultSchema, scheduledToolkitsForCall, type ScheduledAgentContext, type ScheduledAgentResult } from "./scheduled-agent";

export const AGENT_MODEL = "hy4";
export const AGENT_BASE_URL = "https://api.hcnsec.cn/v1";
export const AGENT_TIMEOUT_MS = 120_000;
const readOnlyDiscoveryTools = new Set(["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"]);
export type ExecutableAgent = { name: string; description: string | null };
export type AgentPlanningContext = { toolCatalog: ToolCatalogItem[]; timezone: string; toolReadiness?: AgentToolReadiness[]; editingRoutine?: RoutineRecordSummary; routineEditFeedback?: RoutineEditFeedback; resumingTask?: { requiredTools: string[] } };
export type AgentExecutorReply = AgentReply & { executionStatus?: ScheduledAgentResult["status"]; executionCode?: string };

type Options = {
  getApiKey?: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
};

/** Empty/malformed provider replies must fail once instead of starting another model turn. */
class CheckedChatModel extends OpenAIChatCompletionsModel {
  async getResponse(request: Parameters<OpenAIChatCompletionsModel["getResponse"]>[0]) {
    const result = await super.getResponse(request);
    // stopAtToolNames runs after a batch of function calls has executed. A draft
    // or question must wait for the user, so reject mixed/duplicate stopping
    // calls before the SDK can run a companion external action.
    const calls = result.output.filter((item) => item.type === "function_call");
    const stoppingTools = new Set(["request_user_input", "propose_routine", "suggest_tools", "complete_routine"]);
    if (calls.length > 1 && calls.some((item) => stoppingTools.has(item.name))) {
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
}

/** Client/key creation is lazy: the application can build before a key is configured. */
export function createAgentExecutor(options: Options = {}) {
  const runner = new Runner({ tracingDisabled: true, traceIncludeSensitiveData: false });
  return async (savedAgent: ExecutableAgent, messages: ChatMessage[], signal: AbortSignal, externalTools: Tool[] = [], planning?: AgentPlanningContext, scheduled?: ScheduledAgentContext): Promise<AgentExecutorReply> => {
    const apiKey = options.getApiKey
      ? options.getApiKey()?.trim()
      : process.env.AGENT_API_KEY?.trim() || process.env.NEW_API_KEY?.trim();
    if (!apiKey) throw new AgentChatError("Chat is not configured yet. Add AGENT_API_KEY on the server and restart the app.", 503);
    const timeout = AbortSignal.timeout(AGENT_TIMEOUT_MS);
    const combinedSignal = AbortSignal.any([signal, timeout]);
    let externalInvoked = false;
    // Editing only produces questions and an unsaved draft. External task
    // execution belongs in a separate conversation, after leaving edit mode.
    const executableTools = planning?.editingRoutine ? [] : externalTools;
    const feedback = planning?.editingRoutine ? planning.routineEditFeedback : undefined;
    const emailRouting = createEmailRouting(messages, [
      ...(planning?.editingRoutine ? [planning.editingRoutine.name, planning.editingRoutine.goal, planning.editingRoutine.instructions] : []),
      ...(feedback ? [JSON.stringify(feedback)] : []),
    ]);
    const routedEditingRoutine = planning?.editingRoutine ? { ...planning.editingRoutine,
      name: emailRouting.routeText(planning.editingRoutine.name), goal: emailRouting.routeText(planning.editingRoutine.goal),
      instructions: emailRouting.routeText(planning.editingRoutine.instructions) } : undefined;
    const routedFeedback = feedback ? JSON.parse(emailRouting.routeText(JSON.stringify(feedback))) as RoutineEditFeedback : undefined;
    const serverTime = (options.now?.() ?? new Date()).toISOString();
    const emailSends = new Set<string>();
    try {
      const client = new OpenAI({
        baseURL: AGENT_BASE_URL,
        apiKey,
        timeout: AGENT_TIMEOUT_MS,
        maxRetries: 0,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      let askedQuestions = false;
      let structuredDraft = false;
      let scheduledResult: ScheduledAgentResult | undefined;
      let scheduledToolFailed = false;
      const scheduledToolkitsConfirmed = new Set<string>();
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
        tool({ name: "propose_routine", description: "Present a complete validated routine draft for review. Supply the routine fields directly, including empty tools [] and monthDay null where applicable. This does not save, schedule, or execute it.", parameters: nativeRoutineDraftSchema, errorFunction: null,
          execute: async (input) => {
            const envelope = { response: "Here is a routine draft to review.", routine: input };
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
          ...(planning?.resumingTask ? { resumingTask: planning.resumingTask } : {}),
          ...(planning ? { routinePlanning: { catalog: planning.toolCatalog, timezone: validTimezone(planning.timezone) ? planning.timezone : "UTC",
            toolReadiness: planning.toolReadiness, editingRoutine: routedEditingRoutine, routineEditFeedback: routedFeedback, serverTime } } : {}) }), emailRouting.instructions].filter(Boolean).join("\n\n"),
        tools: [...executableTools.map((external) => external.type === "function" ? { ...external, invoke: async (...args: Parameters<typeof external.invoke>) => {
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
            if (scheduled && !discoveryOnly) {
              if (hasFailedScheduledToolResult(result)) scheduledToolFailed = true;
              else for (const slug of scheduledToolkitsForCall(external.name, args[1], scheduled.requiredToolkits)) scheduledToolkitsConfirmed.add(slug);
            }
            return typeof result === "string" ? emailRouting.routeText(result) : result;
          }
          finally { if (dispatch?.dispatched && !discoveryOnly) externalInvoked = true; }
        } } : external), ...(complete ? [complete] : [questions]), ...planningTools],
        toolUseBehavior: { stopAtToolNames: [complete?.name ?? questions.name, ...planningTools.map((tool) => tool.name)] },
        model: new CheckedChatModel(client, AGENT_MODEL, { strictFeatureValidation: true }),
        modelSettings: { temperature: 0.7, retry: { maxRetries: 0 } },
      });
      const input = emailRouting.messages.map((message) => message.role === "user" ? user(message.content) : assistant(message.content));
      const result = await runner.run(agent, input, { signal: combinedSignal, maxTurns: 8 });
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
            };
            const candidate = scheduledAgentResultSchema.safeParse(value); if (candidate.success) parsed = candidate.data;
          } catch { /* Completion schema below handles missing status. */ }
        }
        if (!parsed) {
          throw new AgentChatError("The routine stopped without a confirmed execution report.", 502);
        }
        const restored = emailRouting.restoreText(parsed.response);
        if (scheduledToolFailed && parsed.status === "succeeded") return { response: "A required tool call did not complete successfully.", executionStatus: "failed", executionCode: "ROUTINE_TOOL_FAILED" };
        if (parsed.status === "succeeded" && scheduled.requiredToolkits.some((slug) => !scheduledToolkitsConfirmed.has(slug))) return {
          response: "The routine did not produce a confirmed tool action for every required integration.", executionStatus: "blocked", executionCode: "ROUTINE_ACTION_UNCONFIRMED",
        };
        return { response: restored, executionStatus: parsed.status };
      }
      const reply = parseAgentReply(emailRouting.restoreText(response), planning?.toolCatalog);
      if (externalInvoked) delete reply.resumeAfterConnection;
      return reply;
    } catch (error) {
      let failure: unknown = error;
      for (let depth = 0; depth < 4 && failure instanceof ToolCallError; depth++) failure = failure.error;
      // Classify failures without logging upstream bodies, messages, or identifiers.
      // Local validation and deliberate cancellation do not need provider diagnostics.
      if (!(failure instanceof AgentChatError || failure instanceof ComposioError || failure instanceof DuplicateEmailSendError) && !signal.aborted) {
        const providerStatus = failure instanceof OpenAI.APIError ? failure.status : undefined;
        const status = typeof providerStatus === "number" && Number.isInteger(providerStatus) && providerStatus >= 100 && providerStatus <= 599 ? providerStatus : null;
        const category = timeout.aborted || failure instanceof OpenAI.APIConnectionTimeoutError ? "provider_timeout"
          : failure instanceof OpenAI.APIConnectionError ? "provider_transport"
          : failure instanceof OpenAI.APIError ? "provider_http" : "executor_failure";
        console.error("[agent-model] Request failed.", { category, status, model: AGENT_MODEL, externalInvoked });
      }
      if (failure instanceof DuplicateEmailSendError) throw new AgentChatError(failure.message, failure.status, externalInvoked ? false : failure.retryable);
      if (externalInvoked) throw new AgentChatError("A connected tool may have run before this reply stopped. Check its result before repeating the task, then start a new conversation.", 502, false);
      if (failure instanceof AgentChatError) throw failure;
      if (failure instanceof ComposioError) throw new AgentChatError(failure.message, failure.status);
      if (timeout.aborted || failure instanceof OpenAI.APIConnectionTimeoutError) throw new AgentChatError("The reply took too long. Retry your message.", 504);
      if (signal.aborted) throw new AgentChatError("The reply was stopped.", 499);
      if (failure instanceof OpenAI.APIError) {
        if (failure.status === 401 || failure.status === 403) throw new AgentChatError("The model provider rejected the server API key. Check AGENT_API_KEY and restart the app.", 503);
        if (failure.status === 429) throw new AgentChatError("The model provider is busy or its quota is reached. Try again shortly.", 429);
      }
      // Upstream error bodies can contain prompts/credentials. Never return or log them.
      throw new AgentChatError("We couldn’t get a reply from the model provider. Retry your message.", 502);
    }
  };
}

export const executeAgentChat = createAgentExecutor();
