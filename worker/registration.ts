import { inngest } from "@/lib/inngest/client";
import { scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers } from "@/lib/inngest/functions";
import { db } from "@/db";

export const options = {
  client: inngest,
  functions: [scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers],
  signingKey: process.env.INNGEST_SIGNING_KEY,
  servePath: "/api/inngest",
};

export async function closeResources() { await db.$client.end(); }
