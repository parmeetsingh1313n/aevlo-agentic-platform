export type PreviewAgent = {
  agentId: string;
  name: string;
  description: string | null;
  agentImage: string;
  createdAt: string;
  version?: string;
};
import { formatInteractionPrompt, type AgentInteraction } from "./agent-interaction";
import { formatRoutinePrompt, formatSuggestionPrompt, type RoutineProposal, type ToolSuggestion } from "./agent-routine";
import type { RoutineEditFeedback } from "./agent-routine-feedback";
import { executionLabels, isRetiredExecutionMode, formatExecutionChoicePrompt, type ExecutionChoice, type ExecutionMode, type HistoricalExecutionChoice, type HistoricalExecutionTask, type HistoricalExecutionMode } from "./agent-execution-choice";
import type { BrowserLoginChallenge, HistoricalBrowserLoginChallenge } from "./browser-login-types";
import { isBrowserResumeAcknowledgement } from "./agent-browser-resume";
import type { BrowserRoutineCapture } from "./routine-capture";

export type AgentDraft = {
  name: string;
  description: string;
  agentImage: string;
};
export type PreviewMessage = {
  documentIds?: string[];
  browserTarget?: import("./browser-types").BrowserTarget;
  id: number;
  role: "user" | "assistant";
  text: string;
  example: boolean;
  automatic?: boolean;
  routineEditFeedback?: RoutineEditFeedback;
  interaction?: AgentInteraction;
  routine?: RoutineProposal;
  routineCapture?: BrowserRoutineCapture;
  suggestedTools?: ToolSuggestion[];
  executionChoice?: HistoricalExecutionChoice;
  executionTask?: HistoricalExecutionTask;
  executionContext?: HistoricalExecutionTask;
  executionPreference?: HistoricalExecutionMode;
  browserLogin?: HistoricalBrowserLoginChallenge;
  createdAt?: string;
  source?: { type: "routine"; runId: string; name: string };
};
export type AgentPreviewState = {
  active: boolean;
  messages: PreviewMessage[];
  example: boolean;
  notice: string;
  pending: boolean;
  error: string;
  retryable: boolean;
  capacityReached: boolean;
};
export type AgentPreviewAction =
  | { type: "toggle" | "clear" | "example" | "retry" }
  | { type: "send"; text: string; documentIds?: string[]; browserTarget?: PreviewMessage["browserTarget"]; automatic?: boolean; executionMode?: ExecutionMode; routineEditFeedback?: RoutineEditFeedback }
  | { type: "reply"; text: string; interaction?: AgentInteraction; routine?: RoutineProposal; routineCapture?: BrowserRoutineCapture; suggestedTools?: ToolSuggestion[]; executionChoice?: ExecutionChoice; browserLogin?: BrowserLoginChallenge }
  | { type: "fail"; error: string; retryable?: boolean };
export const MAX_PREVIEW_MESSAGE_LENGTH = 4000;
export const MAX_PREVIEW_MESSAGES = 100;
export const MAX_ASSISTANT_MESSAGE_LENGTH = 16000;
export const MAX_CHAT_HISTORY_LENGTH = 64000;

/** A saved continuation cannot turn a retired provider pause into a new run. */
export function isRetiredExecutionRetry(messages: PreviewMessage[]): boolean {
  const retired = (message: PreviewMessage | undefined) => Boolean(message?.executionTask?.retired || message?.executionContext?.retired ||
    isRetiredExecutionMode(message?.executionTask?.mode) || isRetiredExecutionMode(message?.executionContext?.mode) ||
    isRetiredExecutionMode(message?.executionPreference) || message?.executionChoice?.retired || message?.browserLogin?.retired ||
    isRetiredExecutionMode(message?.browserLogin?.provider) || message?.executionChoice?.options.some(option => isRetiredExecutionMode(option.id)));
  const turns = messages.filter(message => !message.source && !message.example);
  const latest = turns.at(-1);
  return retired(latest) || latest?.role === "user" && !latest.routineEditFeedback &&
    (latest.automatic === true || isBrowserResumeAcknowledgement(latest.text)) && retired(turns.at(-2));
}

/** Questions remain part of model history while the interface renders their controls separately. */
export function getPreviewMessageContent(message: Pick<PreviewMessage, "role" | "text" | "interaction" | "routine" | "suggestedTools" | "executionChoice">): string {
  if (message.role !== "assistant") return message.text;
  return [message.text, message.interaction ? formatInteractionPrompt(message.interaction.questions) : "",
    message.routine ? formatRoutinePrompt(message.routine) : "", message.suggestedTools ? formatSuggestionPrompt(message.suggestedTools) : "",
    message.executionChoice ? formatExecutionChoicePrompt(message.executionChoice) : ""].filter(Boolean).join("\n\n");
}
export const exampleMessages: PreviewMessage[] = [
  {
    id: 1,
    role: "user",
    text: "Help me turn tomorrow’s planning notes into a short brief.",
    example: true,
  },
  {
    id: 2,
    role: "assistant",
    text: "Let’s make the meeting easier to prepare for. A useful brief starts with three things: what needs a decision, what’s blocking progress, and who owns the next step.",
    example: true,
  },
  {
    id: 3,
    role: "user",
    text: "The focus is onboarding improvements and the next product launch. Keep it practical.",
    example: true,
  },
  {
    id: 4,
    role: "assistant",
    text: "Here’s a simple structure to work from:\n\n1. Onboarding — friction points and proposed improvements\n2. Launch — milestones, owners, and open risks\n3. Decisions — what the team needs to agree on\n\nShare your notes when you’re ready, and we can fill in the details.",
    example: true,
  },
];
export function createAgentPreview(): AgentPreviewState {
  return {
    active: true,
    messages: exampleMessages.map((message) => ({ ...message })),
    example: true,
    notice: "",
    pending: false,
    error: "",
    retryable: true,
    capacityReached: false,
  };
}
/** Browser conversation state; only completed replies from the server become assistant messages. */
export function agentPreviewReducer(
  state: AgentPreviewState,
  action: AgentPreviewAction,
  persistHistory = false,
): AgentPreviewState {
  switch (action.type) {
    case "toggle":
      return {
        ...state,
        active: !state.active,
        notice: state.active
          ? "Message entry paused."
          : "Message entry resumed.",
      };
    case "clear":
      return {
        ...state,
        messages: [],
        example: false,
        pending: false,
        error: "",
        retryable: true,
        capacityReached: false,
        notice: "New conversation.",
      };
    case "example":
      if (state.pending) return state;
      return {
        ...state,
        messages: exampleMessages.map((message) => ({ ...message })),
        example: true,
        error: "",
        retryable: true,
        capacityReached: false,
        notice: "Showing illustrative messages, not live AI responses.",
      };
    case "send": {
      const text = action.text.trim();
      if (!state.active || state.pending || state.capacityReached || !text || text.length > MAX_PREVIEW_MESSAGE_LENGTH)
        return state;
      const messages = state.example ? [] : state.messages;
      const chatMessages = messages.filter((message) => !message.source);
      if (chatMessages.at(-1)?.role === "user" && !state.error) return state;
      // Only saved sessions can archive prior turns before sending.
      if (!persistHistory && (chatMessages.length > MAX_PREVIEW_MESSAGES - 2 ||
        chatMessages.reduce((total, message) => total + getPreviewMessageContent(message).length, 0) + text.length + MAX_ASSISTANT_MESSAGE_LENGTH > MAX_CHAT_HISTORY_LENGTH))
        return {
          ...state,
          capacityReached: true,
          notice: "This conversation is full. Start a new conversation to continue.",
        };
      return {
        ...state,
        example: false,
        pending: true,
        error: "",
        retryable: true,
        messages: [
          ...messages,
          {
            id: (messages.at(-1)?.id || 0) + 1,
            role: "user",
            text,
            example: false,
            ...(action.automatic ? { automatic: true } : {}),
            ...(action.documentIds ? { documentIds: action.documentIds } : {}),
            ...(action.browserTarget ? { browserTarget: action.browserTarget } : {}),
            ...(action.routineEditFeedback ? { routineEditFeedback: action.routineEditFeedback } : {}),
          },
        ],
        notice: action.routineEditFeedback ? "Your agent is reviewing the routine issue." : action.executionMode
          ? `${executionLabels[action.executionMode]} selected. Your agent is continuing your task.`
          : action.automatic ? "Tools connected. Your agent is continuing your request." : "Your agent is thinking.",
      };
    }
    case "reply": {
      if (!state.pending) return state;
      const text = action.text.trim();
      if (!text || getPreviewMessageContent({ role: "assistant", text, interaction: action.interaction, routine: action.routine, suggestedTools: action.suggestedTools, executionChoice: action.executionChoice }).length > MAX_ASSISTANT_MESSAGE_LENGTH)
        return agentPreviewReducer(state, { type: "fail", error: "We couldn’t read the reply. Please retry your message." });
      return {
        ...state,
        pending: false,
        error: "",
        retryable: true,
        messages: [...state.messages, {
          id: (state.messages.at(-1)?.id || 0) + 1,
          role: "assistant",
          text,
          example: false,
          ...(action.interaction ? { interaction: action.interaction } : {}),
          ...(action.routine ? { routine: action.routine } : {}),
          ...(action.routineCapture ? { routineCapture: action.routineCapture } : {}),
          ...(action.suggestedTools ? { suggestedTools: action.suggestedTools } : {}),
          ...(action.executionChoice ? { executionChoice: action.executionChoice } : {}),
          ...(action.browserLogin ? { browserLogin: action.browserLogin } : {}),
        }],
        notice: "Your agent replied.",
      };
    }
    case "fail":
      if (!state.pending) return state;
      return { ...state, pending: false, error: action.error, retryable: action.retryable !== false, notice: action.error };
    case "retry":
      if (!state.active || state.pending || !state.error || !state.retryable || state.messages.filter((message) => !message.source).at(-1)?.role !== "user") return state;
      return { ...state, pending: true, error: "", notice: "Retrying your message." };
  }
}
