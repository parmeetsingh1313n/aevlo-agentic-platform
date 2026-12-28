import { randomUUID } from "node:crypto";
import { AgentChatError } from "./agent-chat-validation";
import { MAX_ASSISTANT_MESSAGE_LENGTH } from "./agent-preview";
import { formatInteractionPrompt, parseQuestionRequest, type AgentInteraction } from "./agent-interaction";
import { formatRoutinePrompt, formatSuggestionPrompt, resolveToolSuggestions, routineToolInputSchema, suggestionToolInputSchema, type RoutineProposal, type ToolSuggestion, type AgentContinuation } from "./agent-routine";
import type { ToolCatalogItem } from "./tool-catalog";
import type { ExecutionChoice, ExecutionTask, ExecutionMode } from "./agent-execution-choice";
import type { BrowserLoginChallenge } from "./browser-login-types";
import type { BrowserRoutineCapture } from "./routine-capture";
import { applyRoutineDefaults, type RoutinePlanningDefaults } from "./agent-routine-planning";

export type AgentReply = { response: string; interaction?: AgentInteraction; browserLogin?: BrowserLoginChallenge; routine?: RoutineProposal; routineCapture?: BrowserRoutineCapture; suggestedTools?: ToolSuggestion[]; continuation?: AgentContinuation; resumeAfterConnection?: true; executionChoice?: ExecutionChoice; executionTask?: ExecutionTask; executionPreference?: ExecutionMode };

/** Text remains text; only validated clarification envelopes become UI controls. */
export function parseAgentReply(text: string, catalog: ToolCatalogItem[] = [], defaults?: RoutinePlanningDefaults): AgentReply {
  let candidate: unknown;
  const source = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, "$1");
  try { candidate = JSON.parse(source); } catch { /* Ordinary readable text. */ }
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate) && ("routine" in candidate || "suggestedTools" in candidate)) {
    const envelope = candidate as Record<string, unknown>;
    const invalid = () => new AgentChatError("The agent returned an unclear routine or tool suggestion. Retry your message.", 502);
    if (Object.keys(envelope).some((key) => !["response", "routine", "suggestedTools", "resumeAfterConnection"].includes(key))) throw invalid();
    if (envelope.resumeAfterConnection !== undefined && (typeof envelope.resumeAfterConnection !== "boolean" || !("suggestedTools" in envelope) || "routine" in envelope)) throw invalid();
    const response = typeof envelope.response === "string" ? envelope.response.trim() : "";
    if (!response || response.length > 2000) throw invalid();
    let routine: RoutineProposal | undefined;
    let suggestedTools: ToolSuggestion[] | undefined;
    if ("routine" in envelope) {
      const parsed = routineToolInputSchema.safeParse({ response, routine: defaults ? applyRoutineDefaults(envelope.routine, defaults) : envelope.routine });
      if (!parsed.success) throw invalid();
      const tools = resolveToolSuggestions(parsed.data.routine.tools, catalog);
      if (!tools) throw invalid();
      routine = { id: randomUUID(), ...parsed.data.routine, tools };
    }
    if ("suggestedTools" in envelope) {
      const parsed = suggestionToolInputSchema.safeParse({ response, suggestedTools: envelope.suggestedTools,
        ...(envelope.resumeAfterConnection !== undefined ? { resumeAfterConnection: envelope.resumeAfterConnection } : {}) });
      if (!parsed.success) throw invalid();
      const tools = resolveToolSuggestions(parsed.data.suggestedTools, catalog);
      if (!tools) throw invalid();
      suggestedTools = tools;
    }
    const content = [response, routine ? formatRoutinePrompt(routine) : "", suggestedTools ? formatSuggestionPrompt(suggestedTools) : ""].filter(Boolean).join("\n\n");
    if (content.length > MAX_ASSISTANT_MESSAGE_LENGTH) throw invalid();
    return { response, ...(routine ? { routine } : {}), ...(suggestedTools ? { suggestedTools } : {}),
      ...(envelope.resumeAfterConnection === true && !routine ? { resumeAfterConnection: true as const } : {}) };
  }
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate) && "interaction" in candidate) {
    const envelope = candidate as Record<string, unknown>;
    const interaction = envelope.interaction;
    const parsed = parseQuestionRequest(interaction);
    const response = typeof envelope.response === "string" ? envelope.response.trim() : "";
    if (Object.keys(envelope).some((key) => key !== "response" && key !== "interaction") || !parsed || !response ||
      response.length + formatInteractionPrompt(parsed.questions).length + 2 > MAX_ASSISTANT_MESSAGE_LENGTH) {
      throw new AgentChatError("The agent returned unclear questions. Retry your message.", 502);
    }
    return { response, interaction: { id: randomUUID(), questions: parsed.questions } };
  }
  if (!text.trim() || text.length > MAX_ASSISTANT_MESSAGE_LENGTH) throw new AgentChatError("The model did not return a usable reply. Retry your message.", 502);
  return { response: text };
}
