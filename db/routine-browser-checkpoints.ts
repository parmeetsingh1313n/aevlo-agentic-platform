import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, agentBrowsers, routineRuns } from "@/db";
import { lockRoutineAndRun, routineRunLeaseActive, routineRunDefinitionAuthorized, type ClaimedRoutineRun } from "./routine-runs";
import { BrowserRuntimeError } from "@/lib/browser-types";
import { MAX_ROUTINE_BROWSER_DISPATCHES, parseRoutineBrowserCheckpoint, routineBrowserDispatchKindSchema,
  routineBrowserReceiptSchema, routineBrowserCleanupStateSchema, type RoutineBrowserCheckpoint, type RoutineBrowserDispatchKind,
  type RoutineBrowserCleanupState, type RoutineBrowserReceipt } from "@/lib/routine-browser-checkpoint";

type CheckpointDatabase = Pick<typeof db, "select" | "update" | "insert" | "transaction">;
export type RoutineBrowserCheckpointCallbacks = {
  beforeDispatch(kind: RoutineBrowserDispatchKind, taskLeaseId: string): Promise<string>;
  afterDispatch(actionId: string, taskLeaseId: string): Promise<void>;
  saveReceipt(receipt: RoutineBrowserReceipt, cleanupState: RoutineBrowserCleanupState, taskLeaseId: string): Promise<void>;
};
const lost = () => new BrowserRuntimeError("Routine browser checkpoint ownership was lost. Verify the website before retrying.", 409, "ROUTINE_BROWSER_CHECKPOINT_LOST");

/** The journal records attempts and receipts; it contains no replayable actions. */
export function createRoutineBrowserCheckpointCallbacks(claim: ClaimedRoutineRun, database: CheckpointDatabase = db, now = () => new Date()): RoutineBrowserCheckpointCallbacks {
  const provider = claim.routine.browser?.provider;
  async function update<T>(taskLeaseId: string, dispatch: boolean, modify: (checkpoint: RoutineBrowserCheckpoint, timestamp: Date) => T): Promise<T> {
    if (!provider || !claim.executionId || !taskLeaseId) throw lost();
    return database.transaction(async transaction => {
      const timestamp = now();
      const { run, routine } = await lockRoutineAndRun(claim.runId, transaction);
      if (!run || run.agentId !== claim.agentId || run.userEmail !== claim.userEmail || run.routineId !== claim.routineId ||
        !routineRunLeaseActive(run, claim.executionId, timestamp) || run.definition?.browser?.provider !== provider ||
        dispatch && !routineRunDefinitionAuthorized(run, routine)) throw lost();
      const [browser] = await transaction.select({ taskLeaseId: agentBrowsers.taskLeaseId, taskLeaseExpiresAt: agentBrowsers.taskLeaseExpiresAt })
        .from(agentBrowsers).where(and(eq(agentBrowsers.userEmail, claim.userEmail), eq(agentBrowsers.agentId, claim.agentId), eq(agentBrowsers.provider, provider))).limit(1).for("update");
      if (!browser || browser.taskLeaseId !== taskLeaseId || !browser.taskLeaseExpiresAt || browser.taskLeaseExpiresAt <= timestamp) throw lost();
      const checkpoint = run.browserCheckpoint ? parseRoutineBrowserCheckpoint(run.browserCheckpoint) : { version: 1 as const, provider, actions: [], cleanupState: "pending" as const };
      if (!checkpoint || checkpoint.provider !== provider) throw lost();
      const result = modify(checkpoint, timestamp);
      if (!parseRoutineBrowserCheckpoint(checkpoint)) throw lost();
      await transaction.update(routineRuns).set({ browserCheckpoint: checkpoint,
        ...(dispatch ? { actionStartedAt: run.actionStartedAt ?? timestamp } : {}) })
        .where(and(eq(routineRuns.runId, run.runId), eq(routineRuns.executionId, claim.executionId), eq(routineRuns.status, "running")));
      return result;
    });
  }
  return {
    beforeDispatch(kind, taskLeaseId) {
      const checked = routineBrowserDispatchKindSchema.parse(kind);
      return update(taskLeaseId, true, (checkpoint, timestamp) => {
        if (checkpoint.receipt || checkpoint.actions.some(action => action.state === "dispatching")) {
          throw new BrowserRuntimeError("An earlier browser action is unconfirmed. No action was repeated.", 409, "ROUTINE_BROWSER_ACTION_UNCONFIRMED");
        }
        if (checkpoint.actions.length >= MAX_ROUTINE_BROWSER_DISPATCHES) throw new BrowserRuntimeError("The browser dispatch journal reached its limit.", 409, "ROUTINE_BROWSER_ACTION_LIMIT");
        const actionId = randomUUID();
        checkpoint.actions.push({ actionId, taskLeaseId, kind: checked, state: "dispatching", startedAt: timestamp.toISOString() });
        return actionId;
      });
    },
    afterDispatch(actionId, taskLeaseId) {
      return update(taskLeaseId, false, (checkpoint, timestamp) => {
        const action = checkpoint.actions.find(action => action.actionId === actionId);
        if (!action || action.taskLeaseId !== taskLeaseId || action.state !== "dispatching") throw lost();
        action.state = "acknowledged"; action.acknowledgedAt = timestamp.toISOString();
      });
    },
    saveReceipt(receipt, cleanupState, taskLeaseId) {
      const checked = routineBrowserReceiptSchema.parse(receipt), cleanup = routineBrowserCleanupStateSchema.parse(cleanupState);
      return update(taskLeaseId, false, (checkpoint, timestamp) => {
        if (checked.provider !== provider || checked.actions > claim.routine.browser!.maxActions ||
          checked.resultType === "completed" && checkpoint.actions.some(action => action.state === "dispatching")) throw lost();
        if (checkpoint.receipt && JSON.stringify(checkpoint.receipt) !== JSON.stringify(checked)) throw lost();
        checkpoint.receipt = checked; checkpoint.receiptSavedAt ??= timestamp.toISOString(); checkpoint.cleanupState = cleanup;
      });
    },
  };
}
