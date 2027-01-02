import "server-only";
import type { Tool } from "@openai/agents";
import { z } from "zod";
import { getAgentForUser } from "@/db/agents";
import { getAgentToolsForUser, listToolCatalog } from "@/db/tools";
import { authorizeRoutineRunDispatch, type ClaimedRoutineRun } from "@/db/routine-runs";
import { createRoutineBrowserCheckpointCallbacks } from "@/db/routine-browser-checkpoints";
import { createAgentChatToolsLoader, type AgentChatTools } from "./agent-chat-tools";
import { AgentChatError } from "./agent-chat-validation";
import { routineBrowserSchema, type RoutineBrowser } from "./agent-routine";
import { executeAgentChat, type AgentExecutorReply, type ExecutableAgent } from "./agent-sdk";
import { browserLoginChallengeSchema, type BrowserLoginChallenge } from "./browser-login-types";
import { publicBrowserNavigationUrl } from "./browser-navigation";
import { getBrowserSession } from "./browser-runtime";
import { executeBrowserTask, type BrowserTaskContext, type BrowserTaskResult, type BrowserTaskCheckpointHooks } from "./browser-tools";
import { BrowserRuntimeError, type BrowserProvider, type BrowserSession } from "./browser-types";
import { adaptSessionTools, ComposioError, getAgentToolSession, readAgentToolConnections, type ToolExecutionPolicy } from "./composio";
import type { ScheduledAgentContext } from "./scheduled-agent";
import type { ToolCatalogItem } from "./tool-catalog";
import { prepareRoutineBrowserTask } from "./routine-browser-binding";
import { routineBrowserReceiptSchema } from "./routine-browser-checkpoint";
import { sanitizeRoutineRunDetails, type RoutineRunDetails } from "./routine-run-details";

const BROWSER_DELIVERY_TIMEOUT_MS = 120_000;
const browserTools = new Set(["browser_task", "local_browser_task", "cloud_browser_task"]);
export type RoutineExecutionResult = { status: "succeeded" | "blocked" | "failed" | "uncertain"; response?: string; error?: string; code?: string; browserLogin?: BrowserLoginChallenge; details?: RoutineRunDetails };
export type RoutineExecutionDependencies = {
  getAgent: (email: string, agentId: string) => Promise<ExecutableAgent | null>;
  getCatalog: () => Promise<ToolCatalogItem[]>;
  getTools: (email: string, agentId: string, signal: AbortSignal, policy: ToolExecutionPolicy) => Promise<AgentChatTools>;
  execute: (agent: ExecutableAgent, messages: { role: "user"; content: string }[], signal: AbortSignal, tools: Tool[], planning: undefined, scheduled: ScheduledAgentContext) => Promise<AgentExecutorReply>;
  getBrowser: (email: string, agentId: string, provider: BrowserProvider, signal: AbortSignal) => Promise<BrowserSession>;
  executeBrowser: (task: string, context: BrowserTaskContext) => Promise<BrowserTaskResult>;
  authorize: (claim: ClaimedRoutineRun, phase: "model" | "external") => Promise<boolean>;
  checkpoint: (claim: ClaimedRoutineRun) => BrowserTaskCheckpointHooks;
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
export const loadScheduledAgentTools = loadTools;

const defaults: RoutineExecutionDependencies = {
  getAgent: getAgentForUser, getCatalog: listToolCatalog, getTools: loadTools,
  getBrowser: (...args) => getBrowserSession(...args), executeBrowser: (...args) => executeBrowserTask(...args),
  // Keep the imported binding live across development updates to the SDK.
  execute: (...args) => executeAgentChat(...args),
  authorize: (claim, phase) => authorizeRoutineRunDispatch(claim.runId, new Date(), phase, claim.executionId),
  checkpoint: (claim) => {
    const hooks = createRoutineBrowserCheckpointCallbacks(claim);
    return { ...hooks, saveReceipt: (receipt, state, token) => hooks.saveReceipt(routineBrowserReceiptSchema.parse(receipt), state, token) };
  },
};

const evidenceUrlSchema = z.string().url().max(2048).refine((value) => publicBrowserNavigationUrl(value) === value);
/** Scheduled receipts use the reviewed limit; chat receipts keep their own limit. */
function checkedScheduledBrowserResult(value: unknown, browser: RoutineBrowser): BrowserTaskResult | null {
  const parsed = z.object({
    provider: z.literal(browser.provider), resultType: z.enum(["completed", "blocked", "failed", "uncertain"]),
    response: z.string().trim().min(1).max(6000), actions: z.number().int().min(0).max(browser.maxActions),
    needsLogin: z.boolean().optional(), needsVerification: z.boolean().optional(), cleanupFailed: z.boolean().optional(),
    browserLogin: browserLoginChallengeSchema.optional(), canContinue: z.boolean().optional(),
    websiteChoices: z.object({ response: z.string().trim().min(1).max(300), options: z.array(z.object({
      url: evidenceUrlSchema, label: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(160),
    }).strict()).min(2).max(5) }).strict().optional(),
    evidence: z.array(z.object({ url: evidenceUrlSchema, detail: z.string().trim().min(1).max(1000) }).strict()).min(1).max(8).optional(),
  }).strict().safeParse(value);
  if (!parsed.success) return null;
  const receipt = parsed.data;
  if (receipt.resultType === "completed" && (!receipt.evidence?.length || receipt.needsLogin || receipt.needsVerification ||
      receipt.browserLogin || receipt.websiteChoices || receipt.canContinue)) return null;
  if ((receipt.needsLogin || receipt.needsVerification || receipt.browserLogin || receipt.websiteChoices) &&
      receipt.resultType !== "blocked" && !(receipt.resultType === "uncertain" && receipt.cleanupFailed)) return null;
  // A secure login card is a terminal owner handoff, never occurrence authority.
  if (receipt.canContinue || receipt.browserLogin && (receipt.resultType !== "blocked" || receipt.needsLogin !== true ||
      receipt.needsVerification || receipt.browserLogin.provider !== browser.provider)) return null;
  return receipt;
}

function browserResultText(receipt: BrowserTaskResult): string {
  let text = receipt.response;
  for (const source of receipt.evidence ?? []) {
    const line = `\n\n${source.detail}\n${source.url}`;
    if (text.length + line.length > 8000) break;
    text += line;
  }
  return text;
}

/** Called only after an occurrence is durably claimed. No retry or task continuation is armed here. */
export async function executeScheduledRoutine(claim: ClaimedRoutineRun, signal: AbortSignal, dependencies: Partial<RoutineExecutionDependencies> = {}): Promise<RoutineExecutionResult> {
  const deps = { ...defaults, ...dependencies };
  let externalStarted = false;
  let actionSignal = signal;
  let browserResult: BrowserTaskResult | undefined;
  let browserResponse: string | undefined;
  let executionDetails: RoutineRunDetails | undefined;
  const retainBrowser = (outcome: RoutineExecutionResult): RoutineExecutionResult => {
    const details = sanitizeRoutineRunDetails({ version: 1, steps: [
      ...(browserResult ? [{ name: "Website task", phase: "browser", status: browserResult.resultType === "completed" ? "succeeded" : browserResult.resultType },
        { name: browserResult.browserLogin ? "Browser kept open for sign-in" : "Browser cleanup", phase: "cleanup",
          status: browserResult.cleanupFailed ? "uncertain" : browserResult.browserLogin ? "blocked" : "succeeded" }] : []),
      ...(executionDetails?.steps ?? []),
    ], evidence: browserResult?.evidence ?? [], ...(executionDetails?.usage ? { usage: executionDetails.usage } : {}),
      ...(executionDetails?.omittedSteps ? { omittedSteps: executionDetails.omittedSteps } : {}) });
    return { ...outcome, ...(details ? { details } : {}), ...(browserResponse ? {
      response: [browserResponse, outcome.response ?? (outcome.error === browserResult?.response ? undefined : outcome.error)].filter(Boolean).join("\n\n").slice(0, 8000),
    } : {}) };
  };
  const authorize = async (phase: "model" | "external") => {
    if (actionSignal.aborted || !await deps.authorize(claim, phase) || actionSignal.aborted) throw new AgentChatError("The routine changed or was stopped before this action. No further action was dispatched.", 409);
    if (phase === "external") externalStarted = true;
  };
  try {
    if (signal.aborted) return { status: "blocked", error: "The routine execution was stopped.", code: "ROUTINE_STOPPED" };
    const agent = await deps.getAgent(claim.userEmail, claim.agentId);
    if (!agent) return { status: "blocked", error: "This routine's saved agent is unavailable.", code: "ROUTINE_AGENT_UNAVAILABLE" };
    const required = [...new Set(claim.routine.tools)];
    if (required.length !== claim.routine.tools.length) return { status: "blocked", error: "The saved routine's integration requirements are invalid.", code: "ROUTINE_TOOLS_INVALID" };
    const browser = claim.routine.browser == null ? undefined : routineBrowserSchema.safeParse(claim.routine.browser);
    if (browser && !browser.success) return { status: "blocked", error: "The saved routine's browser provider or execution limits are invalid. Review its browser settings.", code: "ROUTINE_BROWSER_INVALID" };
    let preparedBrowser: ReturnType<typeof prepareRoutineBrowserTask> | undefined;
    if (browser?.success) {
      try {
        preparedBrowser = prepareRoutineBrowserTask(claim.routine.instructions, browser.data, new Date(claim.scheduledFor), claim.routine.schedule.timezone);
      } catch {
        return { status: "blocked", error: "The saved website binding or occurrence inputs are invalid. Review the target, scope, inputs and confirmation before running this routine.", code: "ROUTINE_BROWSER_BINDING_INVALID" };
      }
    }
    const instructions = preparedBrowser?.task ?? claim.routine.instructions;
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
    if (browser?.success) {
      const settings = browser.data;
      const session = await deps.getBrowser(claim.userEmail, claim.agentId, settings.provider, signal);
      if (session.provider !== settings.provider || !["stopped", "starting", "running", "expired"].includes(session.status)) return {
        status: "blocked", error: "The routine's selected browser is unavailable. Configure that provider on the app host before running this occurrence.", code: "ROUTINE_BROWSER_UNAVAILABLE",
      };
      await authorize("model");
      const raw = await deps.executeBrowser(instructions, {
        email: claim.userEmail, agentId: claim.agentId, routineId: claim.routineId, provider: settings.provider, signal, scheduled: true,
        authorizedScope: preparedBrowser!.authorizedScope, binding: preparedBrowser?.binding, beforeAction: () => authorize("external"),
        checkpoint: deps.checkpoint(claim),
        maxActions: settings.maxActions, timeoutSeconds: settings.timeoutSeconds,
      });
      const receipt = checkedScheduledBrowserResult(raw, settings);
      if (!receipt) return { status: "uncertain", error: "The browser returned an unconfirmed result. Check the website before repeating this occurrence.", code: "ROUTINE_BROWSER_RESULT_UNCONFIRMED" };
      browserResult = receipt; browserResponse = browserResultText(receipt);
      // The receipt confirms the browser phase. A later failure concerns delivery.
      externalStarted = false;
      if (signal.aborted) return retainBrowser({ status: "blocked", error: "The routine execution was stopped after the browser result. No further work was dispatched.", code: "ROUTINE_STOPPED" });
      if (receipt.cleanupFailed) return retainBrowser({ status: "uncertain", error: "The browser result was returned, but session cleanup could not be confirmed. Check the browser before repeating this occurrence.", code: "ROUTINE_BROWSER_CLEANUP_UNCERTAIN" });
      if (receipt.resultType !== "completed") return retainBrowser({ status: receipt.resultType, error: receipt.response.slice(0, 1000),
        ...(receipt.browserLogin ? { browserLogin: receipt.browserLogin } : {}),
        code: receipt.needsLogin ? "ROUTINE_BROWSER_LOGIN_REQUIRED" : receipt.needsVerification ? "ROUTINE_BROWSER_VERIFICATION_REQUIRED"
          : receipt.resultType === "uncertain" ? "ROUTINE_BROWSER_ACTION_UNCERTAIN" : receipt.resultType === "failed" ? "ROUTINE_BROWSER_FAILED" : "ROUTINE_BROWSER_BLOCKED" });
      if (!required.length) return retainBrowser({ status: "succeeded" });
      tools = tools.filter((tool) => tool.type !== "function" || !browserTools.has(tool.name));
      if (!tools.length) return retainBrowser({ status: "blocked", error: "The required integrations did not expose delivery tools.", code: "ROUTINE_TOOLS_NOT_READY" });
    }
    actionSignal = browserResult ? AbortSignal.any([signal, AbortSignal.timeout(BROWSER_DELIVERY_TIMEOUT_MS)]) : signal;
    await authorize("model");
    const result = await deps.execute(agent, [{ role: "user", content: instructions }], actionSignal, tools, undefined, {
      routineName: claim.routine.name, goal: claim.routine.goal, scheduledFor: new Date(claim.scheduledFor).toISOString(),
      timezone: claim.routine.schedule.timezone, requiredToolkits: required, beforeExternalAction: () => authorize("external"),
      ...(browserResult ? { browserResult } : {}),
    });
    executionDetails = sanitizeRoutineRunDetails(result.executionDetails) ?? undefined;
    if (actionSignal.aborted) throw new AgentChatError("The routine execution was stopped before its final result was confirmed.", 499);
    if (result.interaction || result.routine || result.suggestedTools || result.continuation || result.resumeAfterConnection) return retainBrowser({
      status: "blocked", error: "The saved routine needs details or authorization before it can run in the background.", code: "ROUTINE_DETAILS_REQUIRED",
    });
    const status = result.executionStatus;
    if (!status || !["succeeded", "blocked", "failed", "uncertain"].includes(status)) return retainBrowser({ status: externalStarted ? "uncertain" : "failed", error: "The agent did not confirm a terminal routine outcome.", code: "ROUTINE_RESULT_UNCONFIRMED" });
    // Partial output and confirmed steps remain useful when a later step fails.
    return retainBrowser({ status, response: result.response.slice(0, 8000), ...(status !== "succeeded" ? { error: result.response.slice(0, 1000) } : {}),
      ...(result.executionCode ? { code: result.executionCode } : {}) });
  } catch (error) {
    if (externalStarted) return retainBrowser({ status: "uncertain", error: "An external action may have completed before its result was confirmed. Check the connected service before running this occurrence again.", code: "ROUTINE_ACTION_UNCERTAIN" });
    if (error instanceof BrowserRuntimeError) return retainBrowser({ status: [400, 401, 403, 404, 409, 499].includes(error.status) ? "blocked" : "failed",
      error: error.message.slice(0, 1000), code: "ROUTINE_BROWSER_UNAVAILABLE" });
    if (error instanceof AgentChatError || error instanceof ComposioError) return retainBrowser({
      status: [400, 401, 403, 404, 409, 499].includes(error.status) ? "blocked" : "failed", error: error.message.slice(0, 1000), code: "ROUTINE_EXECUTION_FAILED",
    });
    return retainBrowser({ status: "failed", error: "The routine could not complete. Review its saved details and tool access before trying again.", code: "ROUTINE_EXECUTION_FAILED" });
  }
}
