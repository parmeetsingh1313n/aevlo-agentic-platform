import "server-only";
import type { Tool } from "@openai/agents";
import { getAgentForUser } from "@/db/agents";
import { getAgentToolsForUser, listToolCatalog } from "@/db/tools";
import { authorizeRoutineRunDispatch, type ClaimedRoutineRun } from "@/db/routine-runs";
import { createAgentChatToolsLoader, type AgentChatTools } from "./agent-chat-tools";
import { AgentChatError } from "./agent-chat-validation";
import { executeAgentChat, type AgentExecutorReply, type ExecutableAgent } from "./agent-sdk";
import { adaptSessionTools, ComposioError, getAgentToolSession, readAgentToolConnections, type ToolExecutionPolicy } from "./composio";
import type { ScheduledAgentContext } from "./scheduled-agent";
import type { ToolCatalogItem } from "./tool-catalog";

export type RoutineExecutionResult = { status: "succeeded" | "blocked" | "failed" | "uncertain"; response?: string; error?: string; code?: string };
export type RoutineExecutionDependencies = {
  getAgent: (email: string, agentId: string) => Promise<ExecutableAgent | null>;
  getCatalog: () => Promise<ToolCatalogItem[]>;
  getTools: (email: string, agentId: string, signal: AbortSignal, policy: ToolExecutionPolicy) => Promise<AgentChatTools>;
  execute: (agent: ExecutableAgent, messages: { role: "user"; content: string }[], signal: AbortSignal, tools: Tool[], planning: undefined, scheduled: ScheduledAgentContext) => Promise<AgentExecutorReply>;
  authorize: (claim: ClaimedRoutineRun, phase: "model" | "external") => Promise<boolean>;
};

async function provider<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) {
    if (error instanceof ComposioError) throw new AgentChatError(error.message, error.status);
    throw error;
  }
}

const loadTools = createAgentChatToolsLoader({
  get: getAgentToolsForUser, list: listToolCatalog, configured: () => Boolean(process.env.COMPOSIO_API_KEY?.trim()),
  session: (agent, email, signal) => provider(() => getAgentToolSession(agent, email, signal)),
  status: (session, selected, signal) => provider(() => readAgentToolConnections(session, selected, signal)),
  adapt: (session, signal, policy) => provider(() => adaptSessionTools(session, signal, policy)),
});

const defaults: RoutineExecutionDependencies = {
  getAgent: getAgentForUser, getCatalog: listToolCatalog, getTools: loadTools,
  // Keep the imported binding live across development updates to the SDK.
  execute: (...args) => executeAgentChat(...args),
  authorize: (claim, phase) => authorizeRoutineRunDispatch(claim.runId, new Date(), phase),
};

/** Called only after an occurrence is durably claimed. No retry or task continuation is armed here. */
export async function executeScheduledRoutine(claim: ClaimedRoutineRun, signal: AbortSignal, dependencies: Partial<RoutineExecutionDependencies> = {}): Promise<RoutineExecutionResult> {
  const deps = { ...defaults, ...dependencies };
  let externalStarted = false;
  const authorize = async (phase: "model" | "external") => {
    if (signal.aborted || !await deps.authorize(claim, phase)) throw new AgentChatError("The routine changed or was stopped before this action. No further action was dispatched.", 409);
    if (phase === "external") externalStarted = true;
  };
  try {
    if (signal.aborted) return { status: "blocked", error: "The routine execution was stopped.", code: "ROUTINE_STOPPED" };
    const agent = await deps.getAgent(claim.userEmail, claim.agentId);
    if (!agent) return { status: "blocked", error: "This routine's saved agent is unavailable.", code: "ROUTINE_AGENT_UNAVAILABLE" };
    const required = [...new Set(claim.routine.tools)];
    if (required.length !== claim.routine.tools.length) return { status: "blocked", error: "The saved routine's integration requirements are invalid.", code: "ROUTINE_TOOLS_INVALID" };
    let tools: Tool[] = [];
    if (required.length) {
      const catalog = await deps.getCatalog();
      if (required.some((slug) => !catalog.some((item) => item.slug === slug && item.isActive))) return {
        status: "blocked", error: "A required routine integration is unavailable.", code: "ROUTINE_TOOL_UNAVAILABLE",
      };
      const access = await deps.getTools(claim.userEmail, claim.agentId, signal, { allowedToolkits: required,
        beforeDispatch: (discoveryOnly) => authorize(discoveryOnly ? "model" : "external") });
      if (required.some((slug) => {
        const states = access.readiness.filter((item) => item.slug === slug);
        return states.length !== 1 || !states[0].enabled || states[0].connection !== "ready";
      })) return { status: "blocked", error: "Enable and connect every integration required by this routine before its next run.", code: "ROUTINE_TOOLS_NOT_READY" };
      tools = access.tools;
      if (!tools.length) return { status: "blocked", error: "The required integrations did not expose executable tools.", code: "ROUTINE_TOOLS_NOT_READY" };
    }
    await authorize("model");
    const result = await deps.execute(agent, [{ role: "user", content: claim.routine.instructions }], signal, tools, undefined, {
      routineName: claim.routine.name, goal: claim.routine.goal, scheduledFor: new Date(claim.scheduledFor).toISOString(),
      timezone: claim.routine.schedule.timezone, requiredToolkits: required, beforeExternalAction: () => authorize("external"),
    });
    if (result.interaction || result.routine || result.suggestedTools || result.continuation || result.resumeAfterConnection) return {
      status: "blocked", error: "The saved routine needs details or authorization before it can run in the background.", code: "ROUTINE_DETAILS_REQUIRED",
    };
    const status = result.executionStatus;
    if (!status || !["succeeded", "blocked", "failed", "uncertain"].includes(status)) return { status: externalStarted ? "uncertain" : "failed", error: "The agent did not confirm a terminal routine outcome.", code: "ROUTINE_RESULT_UNCONFIRMED" };
    // Partial output and confirmed steps remain useful when a later step fails.
    return { status, response: result.response.slice(0, 8000), ...(status !== "succeeded" ? { error: result.response.slice(0, 1000) } : {}),
      ...(result.executionCode ? { code: result.executionCode } : {}) };
  } catch (error) {
    if (externalStarted) return { status: "uncertain", error: "An external action may have completed before its result was confirmed. Check the connected service before running this occurrence again.", code: "ROUTINE_ACTION_UNCERTAIN" };
    if (error instanceof AgentChatError || error instanceof ComposioError) return {
      status: [400, 401, 403, 404, 409, 499].includes(error.status) ? "blocked" : "failed", error: error.message.slice(0, 1000), code: "ROUTINE_EXECUTION_FAILED",
    };
    return { status: "failed", error: "The routine could not complete. Review its saved details and tool access before trying again.", code: "ROUTINE_EXECUTION_FAILED" };
  }
}
