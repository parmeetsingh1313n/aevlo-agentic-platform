import { serve } from 'inngest/next';
import { inngest } from '@/lib/inngest/client';
import { scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory } from '@/lib/inngest/functions';

export const runtime = "nodejs";
export const maxDuration = 60;

// Create an API route that serves Inngest functions
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    scheduleRoutineRuns,
    executeRoutineRun,
    cleanupAgentHistory,
  ],
});
