import { randomUUID } from "node:crypto";
import { isExecutionChoiceExpired, type ChatHistorySnapshot } from "./agent-chat-history";
import { executionLabels, parseExecutionChoice, type ExecutionChoice } from "./agent-execution-choice";
import { continueExecutionScope, createExecutionScope } from "./agent-execution-scope";
import { explicitRoutinePlanningRequest, methodCardAnswer } from "./agent-execution-intent";
import { getPreviewMessageContent } from "./agent-preview";
import type { BrowserProvider } from "./browser-types";

export function methodPicker(task: Pick<ExecutionChoice, "summary" | "scope" | "timezone">,
  configured?: (provider: BrowserProvider) => boolean, explanation = false) {
  const local = configured?.("playwright") ?? false;
  const cloud = configured?.("steel") ?? false;
  const unavailable = "No browser is configured yet. **Act automatically** can still use a connected integration if it supports this task.";
  const prompt = !local && !cloud ? unavailable
    : !cloud ? "Use **Local Playwright** for this site. It opens on the computer running Aevlo. Cloud Steel isn’t configured."
    : !local ? "Use **Cloud Steel** to watch and guide the browser remotely. Local Playwright isn’t enabled on this host."
    : "Choose **Act automatically** if either browser works for you. You can also pick where the browser runs.";
  const recommendation = local && cloud ? "If either works, choose **Act automatically**."
    : local || cloud ? `Only **${local ? executionLabels.playwright : executionLabels.steel}** is configured here.` : unavailable;
  const response = explanation ? [
    "**Local Playwright** opens a browser on the computer running Aevlo. Choose it when you can sign in on that computer.",
    "**Cloud Steel** runs remotely. You can watch the page and take over in the live view, even from another device.",
    recommendation,
  ].join("\n\n") : prompt;
  const executionChoice: ExecutionChoice = {
    id: randomUUID(), ...task,
    options: [
      { id: "automatic", label: executionLabels.automatic, description: "Let Aevlo choose suitable connected tools or an available browser and work autonomously.", available: true },
      { id: "playwright", label: executionLabels.playwright, description: "Open a browser on the computer running Aevlo. Take over there to sign in.", available: local,
        ...(!local ? { unavailableReason: "Local Playwright is not enabled on this app server. Enable it in local setup to use this option." } : {}) },
      { id: "steel", label: executionLabels.steel, description: "Use a remote browser with a live view. Take over in the browser to sign in.", available: cloud,
        ...(!cloud ? { unavailableReason: "Cloud Steel needs its server API key before you can select it." } : {}) },
    ],
  };
  return { response, executionChoice };
}

/** Handle a typed answer like a button click, only on the immediately preceding saved picker. */
export function answerMethodPicker(history: ChatHistorySnapshot, configured?: (provider: BrowserProvider) => boolean,
  newTaskScope = createExecutionScope) {
  const turns = history.messages.filter(message => !message.source && !message.example);
  const latest = turns.at(-1), card = turns.at(-2);
  if (latest?.role !== "user" || latest.automatic || latest.routineEditFeedback || card?.role !== "assistant" ||
    !card.executionChoice || !card.createdAt || isExecutionChoiceExpired(card)) return;
  const choice = parseExecutionChoice(card.executionChoice);
  const mode = methodCardAnswer(latest.text);
  if (!choice || !mode) return;
  const original = turns.at(-3);
  if (!choice.scope && (original?.role !== "user" || original.automatic || original.routineEditFeedback || explicitRoutinePlanningRequest(original.text))) return;
  const prior = turns.slice(0, -2).filter(message => message.role === "user" && !message.automatic && !message.routineEditFeedback);
  const scope = choice.scope ? continueExecutionScope(choice.scope) : newTaskScope(prior.map(getPreviewMessageContent));
  const { summary, timezone } = choice;
  if (mode === "help" || !choice.options.some(option => option.id === mode && option.available) ||
    mode !== "automatic" && !configured?.(mode)) {
    return { reply: methodPicker({ summary, scope, timezone }, configured, true) };
  }
  return { task: { mode, scope, summary } };
}
