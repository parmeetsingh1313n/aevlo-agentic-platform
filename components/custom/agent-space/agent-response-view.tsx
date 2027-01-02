"use client";

import type { AgentInteraction } from "@/lib/agent-interaction";
import type { RoutineProposal, ToolSuggestion } from "@/lib/agent-routine";
import { AgentQuestionCard } from "./agent-question-card";
import { AgentRoutineCard } from "./agent-routine-card";
import { ToolSuggestionCard } from "./tool-suggestion-card";
import { AgentMarkdown } from "./agent-markdown";
import { ExecutionChoiceCard } from "./execution-choice-card";
import type { HistoricalExecutionChoice, HistoricalExecutionMode, ExecutionMode } from "@/lib/agent-execution-choice";
import type { HistoricalBrowserLoginChallenge } from "@/lib/browser-login-types";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { BrowserLoginCard } from "./browser-login-card";
import { LoadingMark } from "@/components/brand-loader";
import { Button } from "@/components/ui/button";
import type { BrowserRoutineCapture } from "@/lib/routine-capture";
import type { PrivateLogin } from "@/lib/private-login";

type Response = { response: string; interaction?: AgentInteraction; routine?: RoutineProposal; routineCapture?: BrowserRoutineCapture; suggestedTools?: ToolSuggestion[]; executionChoice?: HistoricalExecutionChoice; browserLogin?: HistoricalBrowserLoginChallenge };

export function AgentResponseView({ agentId, response, initialPrivateLogin, disabled = false, answered = false, executionSelectedMode = null, executionSuperseded = false, browserLoginSuperseded = false, questionInComposer = false, executionInComposer = false, browserLoginInComposer = false, routineSuperseded = false, animate = false, onSubmit, onChooseExecution, onSubmitBrowserLogin, onContinueBrowserLogin, browserLoginResult, onCaptureRoutine, capturePending = false, captureError = "" }: {
  agentId: string;
  response: Response;
  initialPrivateLogin?: PrivateLogin;
  disabled?: boolean;
  answered?: boolean;
  executionSelectedMode?: HistoricalExecutionMode | null;
  executionSuperseded?: boolean;
  browserLoginSuperseded?: boolean;
  questionInComposer?: boolean;
  executionInComposer?: boolean;
  browserLoginInComposer?: boolean;
  routineSuperseded?: boolean;
  animate?: boolean;
  onSubmit: (message: string) => boolean;
  onChooseExecution?: (choiceId: string, mode: ExecutionMode) => boolean;
  onSubmitBrowserLogin?: SubmitBrowserLogin;
  browserLoginResult?: BrowserLoginSubmission;
  onContinueBrowserLogin?: (id: string) => boolean;
  onCaptureRoutine?: () => void;
  capturePending?: boolean;
  captureError?: string;
}) {
  const tools = [...new Map([...(response.routine?.tools ?? []), ...(response.suggestedTools ?? [])].map((tool) => [tool.slug, tool])).values()];
  return (
    <>
      {response.response && <AgentMarkdown
        text={response.response}
        copyable={!response.browserLogin}
        animate={animate && !response.interaction && !response.executionChoice && !response.browserLogin && !response.routine && !tools.length}
      />}
      {response.executionChoice && !executionInComposer && <ExecutionChoiceCard choice={response.executionChoice} disabled={disabled} selectedMode={executionSelectedMode} superseded={executionSuperseded} onChoose={onChooseExecution} />}
      {response.browserLogin && !browserLoginInComposer && <BrowserLoginCard key={response.browserLogin.id} challenge={response.browserLogin} initialPrivateLogin={initialPrivateLogin} savedResult={browserLoginResult} disabled={disabled} superseded={browserLoginSuperseded} onSubmit={onSubmitBrowserLogin} onContinue={onContinueBrowserLogin} />}
      {response.interaction && !questionInComposer && <AgentQuestionCard interaction={response.interaction} disabled={disabled} answered={answered} onSubmit={onSubmit} />}
      {response.routine && <AgentRoutineCard key={`${agentId}:${response.routine.id}`} agentId={agentId} routine={response.routine} initialPrivateLogin={initialPrivateLogin} disabled={disabled || routineSuperseded} />}
      {tools.map((tool) => <ToolSuggestionCard key={tool.slug} agentId={agentId} tool={tool} disabled={disabled} />)}
      {response.routineCapture && onCaptureRoutine && !response.routine && !response.interaction && !response.executionChoice && !response.browserLogin && !tools.length && <div className="mt-3" data-agent-routine-capture={response.routineCapture.id}>
        <Button type="button" variant="outline" size="sm" disabled={disabled || capturePending} onClick={onCaptureRoutine}>
          {capturePending && <LoadingMark />}
          {capturePending ? "Loading verified task…" : "Make this a routine"}
        </Button>
        {captureError && <p className="mt-2 text-sm text-destructive" role="alert">{captureError}</p>}
      </div>}
    </>
  );
}
