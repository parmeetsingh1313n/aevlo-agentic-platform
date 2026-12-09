import { serve } from 'inngest/next';
import { inngest } from '@/lib/inngest/client';
import { scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers } from '@/lib/inngest/functions';

export const runtime = "nodejs";
// Browser routines allow 600s work + 45s cleanup + 120s delivery. The deployment
// must support this route budget; this export alone does not extend host limits.
export const maxDuration = 900;

// Create an API route that serves Inngest functions
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    scheduleRoutineRuns,
    executeRoutineRun,
    cleanupAgentHistory,
    cleanupSteelBrowsers,
  ],
});
