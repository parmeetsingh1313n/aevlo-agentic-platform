import { inngest } from "./client";
import { NonRetriableError } from "inngest";
import { claimRoutineRun, enqueueDueRoutineRuns, finishRoutineRun, listQueuedRoutineRuns, recoverRoutineRunFailure, recoverInterruptedRoutineRun, pruneRoutineRunHistory } from "@/db/routine-runs";
import { recoverStaleAgentChatRequests } from "@/db/agent-chat-history";
import { executeScheduledRoutine } from "@/lib/routine-execution";
import { createRoutineWorkflows } from "./routine-workflows";
import { createMonitorWorkflows } from "./monitor-workflows";
import { scanTrigger } from "./scan-schedule";
import { enqueueDueMonitorChecks, listQueuedMonitorChecks, claimMonitorCheck, finishMonitorCheck, recoverInterruptedMonitorCheck,
  listPendingMonitorDeliveries, claimMonitorDelivery, finishMonitorDelivery, recoverInterruptedMonitorDelivery, pruneMonitorHistory } from "@/db/website-monitors";
import { executeMonitorCheck, deliverMonitorEvent } from "@/lib/website-monitor-execution";

const workflows = createRoutineWorkflows({
  reserve: enqueueDueRoutineRuns, queued: listQueuedRoutineRuns, claim: claimRoutineRun,
  execute: executeScheduledRoutine, finish: (runId, outcome, executionId) => finishRoutineRun(runId, outcome, new Date(), executionId),
  recover: recoverRoutineRunFailure, recoverInterrupted: recoverInterruptedRoutineRun,
});
const monitorWorkflows = createMonitorWorkflows({ reserve: enqueueDueMonitorChecks, queued: listQueuedMonitorChecks,
  claim: claimMonitorCheck, execute: executeMonitorCheck, finish: finishMonitorCheck, recover: recoverInterruptedMonitorCheck,
  pending: listPendingMonitorDeliveries, claimDelivery: claimMonitorDelivery, deliver: deliverMonitorEvent,
  finishDelivery: finishMonitorDelivery, recoverDelivery: recoverInterruptedMonitorDelivery });

export const cleanupAgentHistory = inngest.createFunction(
  { id: "cleanup-agent-history", name: "Prune Expired Agent History", retries: 3, concurrency: 1 },
  { cron: "0 3 * * *" },
  async ({ step }) => {
    const now = await step.run("history-retention-cutoff", async () => new Date().toISOString());
    const chats = await step.run("recover-abandoned-chat-requests", () => recoverStaleAgentChatRequests(new Date(now)));
    const runs = await step.run("prune-expired-routine-details", () => pruneRoutineRunHistory(new Date(now)));
    const monitors = await step.run("prune-expired-monitor-details", () => pruneMonitorHistory(new Date(now)));
    return { chats, runs, monitors };
  },
);

export const cleanupSteelBrowsers = inngest.createFunction(
  { id: "cleanup-steel-browsers", name: "Reconcile Steel Browser Sessions", retries: 2, concurrency: 1 },
  scanTrigger("steel"),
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
  scanTrigger("routines"),
  async ({ step }) => workflows.scan(step),
);

// Inngest Cloud rejects the entire app sync if any function exceeds the plan limit.
const maxConcurrentSteps = 5;

export const executeRoutineRun = inngest.createFunction(
  {
    id: "execute-routine-run", name: "Execute Saved Routine", retries: 3,
    concurrency: [{ limit: 1, key: "event.data.runId" }, { limit: maxConcurrentSteps }],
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

export const scheduleWebsiteMonitors = inngest.createFunction(
  { id: "schedule-website-monitors", name: "Discover Website Monitor Checks", retries: 3, concurrency: 1 },
  scanTrigger("monitors"), async ({ step }) => monitorWorkflows.scan(step),
);
export const executeWebsiteMonitorCheck = inngest.createFunction(
  { id: "execute-website-monitor-check", name: "Check Website Monitor", retries: 3,
    concurrency: [{ limit: 1, key: "event.data.checkId" }, { limit: maxConcurrentSteps }],
    onFailure: async ({ event, step }) => {
      const data = event.data.event?.data;
      if (monitorWorkflows.validCheckEvent(data)) await step.run("recover-interrupted-monitor-check", () => monitorWorkflows.recover(data.checkId));
    },
  }, { event: "aevlo/monitor.check" }, async ({ event, step }) => {
    if (!monitorWorkflows.validCheckEvent(event.data)) throw new NonRetriableError("A monitor check reference is required.");
    return monitorWorkflows.run(event.data.checkId, step);
  },
);
export const deliverWebsiteMonitorEvent = inngest.createFunction(
  { id: "deliver-website-monitor-event", name: "Deliver Website Monitor Notification", retries: 3,
    concurrency: [{ limit: 1, key: "event.data.eventId" }, { limit: maxConcurrentSteps }],
    onFailure: async ({ event, step }) => {
      const data = event.data.event?.data;
      if (monitorWorkflows.validDeliveryEvent(data)) await step.run("recover-interrupted-monitor-delivery", () => monitorWorkflows.recoverDelivery(data.eventId));
    },
  }, { event: "aevlo/monitor.deliver" }, async ({ event, step }) => {
    if (!monitorWorkflows.validDeliveryEvent(event.data)) throw new NonRetriableError("A monitor notification reference is required.");
    return monitorWorkflows.deliver(event.data.eventId, step);
  },
);
