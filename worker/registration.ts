import { inngest } from "@/lib/inngest/client";
import { scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers, scheduleWebsiteMonitors, executeWebsiteMonitorCheck, deliverWebsiteMonitorEvent } from "@/lib/inngest/functions";
import { db } from "@/db";
import { compactSchedule, dispatchDueScans } from "@/lib/inngest/scan-schedule";

const minuteScan = compactSchedule ? inngest.createFunction(
  { id: "discover-worker-work", name: "Check for Due Worker Jobs", retries: 2, concurrency: 1 },
  { cron: "* * * * *" },
  async ({ runId }) => {
    const { readDueScans } = await import("@/db/worker-schedule");
    return dispatchDueScans(runId, readDueScans, events => inngest.send(events));
  },
) : undefined;

export const options = {
  client: inngest,
  functions: [scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers, scheduleWebsiteMonitors,
    executeWebsiteMonitorCheck, deliverWebsiteMonitorEvent, ...(minuteScan ? [minuteScan] : [])],
  signingKey: process.env.INNGEST_SIGNING_KEY,
  servePath: "/api/inngest",
};

export async function closeResources() { await db.$client.end(); }
