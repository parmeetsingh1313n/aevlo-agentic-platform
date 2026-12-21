import { getServerSession } from "next-auth";
import { getAgentForUser } from "@/db/agents";
import { createMonitorForUser, deleteMonitorForUser, enqueueManualMonitorCheck, getMonitorForUser, listMonitorChecksForUser,
  listMonitorsForUser, saveMonitorPreview, setMonitorActive, updateMonitorForUser } from "@/db/website-monitors";
import { authOptions } from "@/lib/auth";
import { inngest } from "@/lib/inngest/client";
import { collectMonitorSnapshot } from "@/lib/website-monitor-collector";
import { createWebsiteMonitorsHandlers } from "@/lib/website-monitors-api";

export const runtime = "nodejs";
// Vercel Hobby functions are limited to 300 seconds.
export const maxDuration = 300;
const handlers = createWebsiteMonitorsHandlers({
  getSession: () => getServerSession(authOptions), getAgent: getAgentForUser,
  list: listMonitorsForUser, get: getMonitorForUser, create: createMonitorForUser, update: updateMonitorForUser,
  preview: saveMonitorPreview, active: setMonitorActive, remove: deleteMonitorForUser, checks: listMonitorChecksForUser,
  enqueue: enqueueManualMonitorCheck, collect: collectMonitorSnapshot,
  publish: (checkId) => inngest.send({ id: checkId, name: "aevlo/monitor.check", data: { checkId } }),
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
