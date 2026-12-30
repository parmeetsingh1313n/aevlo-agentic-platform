import "server-only";
import { z } from "zod";
import type { Tool } from "@openai/agents";
import { AgentChatError, type ChatMessage } from "./agent-chat-validation";
import type { ToolCatalogItem } from "./tool-catalog";
import type { AgentToolReadiness } from "./agent-tool-readiness";
import { executionModeSchema, type ExecutionMode, type ExecutionTask } from "./agent-execution-choice";
import type { SavedMemoryReference } from "./agent-memory-profile";
import { previousConversationContext } from "./agent-memory-context";
import { configuredAiServiceOptions, createAiServiceClient, type AiServiceOptions } from "./ai-service";

const assessmentSchema = z.object({
  kind: z.enum(["conversation", "task"]), summary: z.string().trim().min(1).max(1200),
  matchingTools: z.array(z.string().min(1).max(180)).max(60),
  continuesTask: z.boolean().optional(),
  requestedMode: executionModeSchema.optional(),
  prefersConnectedTools: z.boolean().optional(),
  requiresBrowser: z.boolean().optional(),
}).strict();
export type TaskAssessment = z.infer<typeof assessmentSchema>;
export type AssessmentContext = {
  tools: Tool[]; catalog?: ToolCatalogItem[]; readiness?: AgentToolReadiness[]; activeTask?: ExecutionTask;
  memory?: string;
  savedMemories?: SavedMemoryReference[];
  liveBrowser?: "playwright" | "steel";
  executionPreference?: ExecutionMode; browserAvailability?: { playwright: boolean; steel: boolean }; steering?: boolean;
};
function stoppedAssessment(): never { throw new AgentChatError("The task assessment was stopped.", 499); }
export function checkedTaskAssessment(value: unknown, tools: Tool[]): TaskAssessment {
  const result = assessmentSchema.safeParse(value);
  if (!result.success) throw new AgentChatError("The task assessment was unclear. Please retry your request.", 502);
  const names = new Set(tools.filter((tool) => tool.type === "function").map((tool) => tool.name));
  if (new Set(result.data.matchingTools).size !== result.data.matchingTools.length || result.data.matchingTools.some((name) => !names.has(name)))
    throw new AgentChatError("The task assessment selected an unavailable tool. Please retry your request.", 502);
  const { requestedMode, prefersConnectedTools, requiresBrowser, ...assessment } = result.data;
  if (assessment.kind === "conversation") return { ...assessment, matchingTools: [] };
  return { ...assessment, ...(requestedMode ? { requestedMode } : {}),
    ...(prefersConnectedTools !== undefined ? { prefersConnectedTools } : {}),
    ...(requiresBrowser !== undefined ? { requiresBrowser } : {}) };
}
export function createTaskAssessor(options: { service?: AiServiceOptions } = {}) {
  return async (messages: ChatMessage[], context: AssessmentContext, signal: AbortSignal): Promise<TaskAssessment> => {
    if (signal.aborted) stoppedAssessment();
    const service = options.service ?? configuredAiServiceOptions();
    const available = context.catalog?.filter((item) => item.isActive).slice(0, 160)
      .map(({ slug, name, description, category }) => ({ slug, name, description: description.slice(0, 1500), category })) ?? [];
    const availableSlugs = new Set(available.map(({ slug }) => slug));
    const readiness = context.readiness?.filter(({ slug }) => availableSlugs.has(slug))
      .map(({ slug, enabled, connection }) => ({ slug, enabled, connection })) ?? [];
    const connected = available.filter((item) => readiness.some((state) => state.slug === item.slug && state.enabled && state.connection === "ready"))
      .map(({ slug, name, description }) => ({ slug, name, description }));
    const previousConversation = previousConversationContext(context.memory);
    const tools = context.tools.filter((item) => item.type === "function").slice(0, 160);
    const request = createAiServiceClient(service);
    const result = await request<unknown>("/v1/assessments", {
      ...(previousConversation ? { previousConversation } : {}),
      ...(context.savedMemories?.length ? { savedMemories: context.savedMemories } : {}),
      conversation: messages,
      ...(context.liveBrowser ? { liveBrowser: context.liveBrowser } : {}),
      executableTools: tools
        .map((item) => ({ name: item.name, description: item.description.slice(0, 1500) })),
      readyIntegrations: connected, availableIntegrations: available, integrationReadiness: readiness,
      activeTask: context.activeTask ?? null, executionPreference: context.executionPreference ?? null,
      browserAvailability: context.browserAvailability ?? null, steering: context.steering === true,
    }, signal);
    try {
      const assessment = checkedTaskAssessment(result, tools);
      if (assessment.continuesTask && !context.activeTask) throw new Error("Continuation requires an active task");
      return assessment;
    } catch {
      throw new AgentChatError("The Python AI service returned an invalid task assessment.", 502);
    }
  };
}
export const assessAgentTask = createTaskAssessor();
