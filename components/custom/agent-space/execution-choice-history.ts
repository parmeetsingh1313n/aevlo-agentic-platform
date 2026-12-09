import type { PreviewMessage } from "@/lib/agent-preview";
import { executionSelectionText, type HistoricalExecutionMode } from "@/lib/agent-execution-choice";

const isChatTurn = (message: PreviewMessage) => !message.source && !message.example;

/** Display saved selection evidence; these states never authorize execution. */
export function getExecutionChoiceHistoryState(messages: PreviewMessage[], choiceIndex: number): { selectedMode: HistoricalExecutionMode | null; superseded: boolean } {
  const message = messages[choiceIndex];
  const choice = message?.role === "assistant" && isChatTurn(message) ? message.executionChoice : undefined;
  if (!choice) return { selectedMode: null, superseded: false };
  const nextIndex = messages.findIndex((item, index) => index > choiceIndex && isChatTurn(item));
  if (nextIndex < 0) return { selectedMode: null, superseded: false };
  const next = messages[nextIndex];
  const option = next.role === "user" && !next.routineEditFeedback
    ? choice.options.find((item) => item.available && next.text === executionSelectionText(item.id))
    : undefined;
  if (option) {
    if (next.automatic) return { selectedMode: option.id, superseded: false };
    // Older selection rows predate automatic stamping. Require saved assistant
    // task metadata as well, so ordinary typed text cannot select an old card.
    const reply = messages.slice(nextIndex + 1).find(isChatTurn);
    if (reply?.role === "assistant" && reply.executionTask?.mode === option.id && reply.executionTask.summary === choice.summary)
      return { selectedMode: option.id, superseded: false };
  }
  return { selectedMode: null, superseded: true };
}

export function getExecutionSelectionMode(messages: PreviewMessage[], userIndex: number): HistoricalExecutionMode | null {
  const user = messages[userIndex];
  if (user?.role !== "user" || !isChatTurn(user)) return null;
  const choiceIndex = messages.findLastIndex((item, index) => index < userIndex && isChatTurn(item));
  return getExecutionChoiceHistoryState(messages, choiceIndex).selectedMode;
}
