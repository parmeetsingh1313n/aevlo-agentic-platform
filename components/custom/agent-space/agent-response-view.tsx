"use client";

import type { AgentInteraction } from "@/lib/agent-interaction";
import type { RoutineProposal, ToolSuggestion } from "@/lib/agent-routine";
import { AgentQuestionCard } from "./agent-question-card";
import { AgentRoutineCard } from "./agent-routine-card";
import { ToolSuggestionCard } from "./tool-suggestion-card";
import { AgentMarkdown } from "./agent-markdown";

type Response = { response: string; interaction?: AgentInteraction; routine?: RoutineProposal; suggestedTools?: ToolSuggestion[] };

export function AgentResponseView({ agentId, response, disabled = false, answered = false, routineSuperseded = false, animate = false, onSubmit }: {
  agentId: string;
  response: Response;
  disabled?: boolean;
  answered?: boolean;
  routineSuperseded?: boolean;
  animate?: boolean;
  onSubmit: (message: string) => boolean;
}) {
  const tools = [...new Map([...(response.routine?.tools ?? []), ...(response.suggestedTools ?? [])].map((tool) => [tool.slug, tool])).values()];
  return (
    <>
      {response.response && <AgentMarkdown text={response.response} animate={animate && !response.interaction && !response.routine && !tools.length} />}
      {response.interaction && <AgentQuestionCard interaction={response.interaction} disabled={disabled} answered={answered} onSubmit={onSubmit} />}
      {response.routine && <AgentRoutineCard agentId={agentId} routine={response.routine} disabled={disabled || routineSuperseded} />}
      {tools.map((tool) => <ToolSuggestionCard key={tool.slug} agentId={agentId} tool={tool} disabled={disabled} />)}
    </>
  );
}
