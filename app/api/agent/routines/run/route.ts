import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { enqueueManualRoutineRun, listRoutineRunsForUser, listRoutineRunHistoryForUser } from "@/db/routine-runs";
import { inngest } from "@/lib/inngest/client";
import { routineRunEvent } from "@/lib/inngest/routine-workflows";
import { createRoutineRunsHandlers } from "@/lib/routine-runs-api";

export const runtime = "nodejs";
export const maxDuration = 60;
const handlers = createRoutineRunsHandlers({
  getSession: () => getServerSession(authOptions), getAgent: getAgentForUser, enqueue: enqueueManualRoutineRun,
  list: (email, agentId) => listRoutineRunsForUser(email, agentId, undefined, 50),
  listPage: listRoutineRunHistoryForUser,
  publish: (runId) => inngest.send(routineRunEvent(runId)),
});
export const POST = handlers.POST;
export const GET = handlers.GET;
