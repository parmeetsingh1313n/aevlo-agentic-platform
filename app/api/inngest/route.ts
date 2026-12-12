import { serve } from 'inngest/next';
import { inngest } from '@/lib/inngest/client';
import { scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers, scheduleWebsiteMonitors, executeWebsiteMonitorCheck, deliverWebsiteMonitorEvent } from '@/lib/inngest/functions';
import { appOwnsInngest } from '@/worker/ownership';
import type { RequestHandler } from 'inngest/next';

export const runtime = "nodejs";
// Browser routines allow 900s work + 45s cleanup + 120s delivery. The deployment
// must support this route budget; this export alone does not extend host limits.
export const maxDuration = 1200;

// Create an API route that serves Inngest functions
let handlers: ReturnType<typeof serve> | undefined;
function handler(method: 'GET' | 'POST' | 'PUT'): RequestHandler {
  return async (request, context) => {
    if (!appOwnsInngest(process.env)) return Response.json({ error: 'Inngest registration belongs to the worker deployment.' }, { status: 503 });
    handlers ??= serve({ client: inngest, functions: [scheduleRoutineRuns, executeRoutineRun, cleanupAgentHistory, cleanupSteelBrowsers, scheduleWebsiteMonitors, executeWebsiteMonitorCheck, deliverWebsiteMonitorEvent] });
    return handlers[method](request, context);
  };
}

export const GET = handler('GET');
export const POST = handler('POST');
export const PUT = handler('PUT');
