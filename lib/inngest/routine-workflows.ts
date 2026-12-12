import { isAgentId } from "../agent-validation";
import type { ClaimedRoutineRun, RoutineRunOutcome } from "../../db/routine-runs";

type Step = {
  run: (id: string, callback: () => Promise<unknown>) => Promise<unknown>;
  sendEvent: (id: string, events: { id: string; name: string; data: { runId: string } }[]) => Promise<unknown>;
};
type Dependencies = {
  reserve: (now: Date) => Promise<unknown>;
  queued: () => Promise<{ runId: string }[]>;
  claim: (runId: string) => Promise<ClaimedRoutineRun | null>;
  execute: (claim: ClaimedRoutineRun, signal: AbortSignal) => Promise<RoutineRunOutcome>;
  finish: (runId: string, outcome: RoutineRunOutcome, executionId: string) => Promise<{ runId: string; status: string } | null>;
  recover: (runId: string, message: string) => Promise<unknown>;
  recoverInterrupted: (runId: string, message: string) => Promise<unknown>;
};

export function routineRunEvent(runId: string) {
  return { id: runId, name: "aevlo/routine.run", data: { runId } };
}

/** Match the reviewed browser limit while leaving time to close and deliver. */
function executionTimeoutMs(claim: ClaimedRoutineRun): number {
  const routine = claim.routine;
  if (!routine?.browser) return 50_000;
  const savedSeconds = routine.browser.timeoutSeconds;
  const seconds = Number.isFinite(savedSeconds) ? Math.min(900, Math.max(30, savedSeconds)) : 300;
  return seconds * 1000 + 45_000 + (routine.tools?.length ? 120_000 : 0);
}

/** Successful step results persist; an interrupted claimed action is never repeated. */
export function createRoutineWorkflows(deps: Dependencies) {
  const recover = (runId: string) => deps.recover(runId, "The worker stopped before its result was confirmed. Review this run before repeating its work.");
  return {
    recover,
    validEvent(data: unknown): data is { runId: string } {
      return Boolean(data && typeof data === "object" && !Array.isArray(data) &&
        Object.keys(data).length === 1 && isAgentId((data as { runId: unknown }).runId));
    },
    async scan(step: Step) {
      await step.run("reserve-due-occurrences", () => deps.reserve(new Date()));
      const queued = await step.run("load-queued-outbox", () => deps.queued()) as { runId: string }[];
      if (queued.length) await step.sendEvent("publish-routine-occurrences", queued.map(({ runId }) => routineRunEvent(runId)));
      return { queued: queued.length };
    },
    async run(runId: string, step: Pick<Step, "run">) {
      // Claim and action share one step. A retried unfinished step must claim
      // again, which fails closed after any earlier committed dispatch.
      const executed = await step.run("claim-and-execute-routine", async () => {
        const claim = await deps.claim(runId);
        if (!claim) { await deps.recoverInterrupted(runId, "An earlier worker stopped before confirming this occurrence. No action was repeated."); return null; }
        const outcome = await deps.execute(claim, AbortSignal.timeout(executionTimeoutMs(claim)));
        return { executionId: claim.executionId, outcome };
      }) as { executionId: string; outcome: RoutineRunOutcome } | null;
      if (!executed) return { runId, skipped: true };
      const finished = await step.run("record-routine-outcome", () => deps.finish(runId, executed.outcome, executed.executionId)) as { runId: string; status: string } | null;
      return finished ? { runId: finished.runId, status: finished.status } : { runId, unconfirmed: true };
    },
  };
}
