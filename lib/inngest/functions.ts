import { inngest } from "./client";
import { NonRetriableError } from "inngest";
import { claimRoutineRun, enqueueDueRoutineRuns, finishRoutineRun, listQueuedRoutineRuns, recoverRoutineRunFailure, recoverInterruptedRoutineRun, pruneRoutineRunHistory } from "@/db/routine-runs";
import { pruneAgentChatHistories } from "@/db/agent-chat-history";
import { executeScheduledRoutine } from "@/lib/routine-execution";
import { createRoutineWorkflows } from "./routine-workflows";

const workflows = createRoutineWorkflows({
  reserve: enqueueDueRoutineRuns, queued: listQueuedRoutineRuns, claim: claimRoutineRun,
  execute: executeScheduledRoutine, finish: (runId, outcome, executionId) => finishRoutineRun(runId, outcome, new Date(), executionId),
  recover: recoverRoutineRunFailure, recoverInterrupted: recoverInterruptedRoutineRun,
});

export const cleanupAgentHistory = inngest.createFunction(
  { id: "cleanup-agent-history", name: "Prune Expired Agent History", retries: 3, concurrency: 1 },
  { cron: "0 3 * * *" },
  async ({ step }) => {
    const now = await step.run("history-retention-cutoff", async () => new Date().toISOString());
    const chats = await step.run("prune-expired-chat-messages", () => pruneAgentChatHistories(new Date(now)));
    const runs = await step.run("prune-expired-routine-details", () => pruneRoutineRunHistory(new Date(now)));
    return { chats, runs };
  },
);

export const cleanupSteelBrowsers = inngest.createFunction(
  { id: "cleanup-steel-browsers", name: "Reconcile Steel Browser Sessions", retries: 2, concurrency: 1 },
  { cron: "* * * * *" },
  async ({ step }) => {
    const outcome = { checked: 0, closed: 0, uncertain: 0, failed: 0 };
    // Give each potentially slow release its own durable invocation budget.
    for (let batch = 0; batch < 2; batch++) {
      const result = await step.run(`close-idle-or-interrupted-cloud-session-${batch}`, async () => {
        const { reconcileSteelBrowserSessions } = await import("@/lib/browser-runtime");
        return reconcileSteelBrowserSessions(1);
      });
      for (const field of ["checked", "closed", "uncertain", "failed"] as const) outcome[field] += result[field];
      if (!result.checked) break;
    }
    return outcome;
  },
);

export const scheduleRoutineRuns = inngest.createFunction(
  { id: "schedule-routine-runs", name: "Discover Due Routines", retries: 3, concurrency: 1 },
  { cron: "* * * * *" },
  async ({ step }) => workflows.scan(step),
);

export const executeRoutineRun = inngest.createFunction(
  {
    id: "execute-routine-run", name: "Execute Saved Routine", retries: 3,
    concurrency: [{ limit: 1, key: "event.data.runId" }, { limit: 10 }],
    onFailure: async ({ event, step }) => {
      const data = event.data.event?.data;
      if (!workflows.validEvent(data)) return;
      await step.run("record-terminal-worker-failure", () => workflows.recover(data.runId));
    },
  },
  { event: "aevlo/routine.run" },
  async ({ event, step }) => {
    if (!workflows.validEvent(event.data)) throw new NonRetriableError("A saved routine run reference is required.");
    return workflows.run(event.data.runId, step);
  },
);
