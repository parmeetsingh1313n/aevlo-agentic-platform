import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentToolsForUser, listToolCatalog } from "@/db/tools";
import { createRoutineForUser, deleteRoutineForUser, getRoutineForUser, listRoutinesForUser, updateRoutineForUser } from "@/db/routines";
import { createAgentRoutinesHandlers } from "@/lib/agent-routines-api";
import { getAgentToolSession, readAgentToolConnections } from "@/lib/composio";
import { resolveAgentToolReadiness } from "@/lib/agent-tool-readiness";
import { nextRoutineRun } from "@/lib/routine-schedule";

export const runtime = "nodejs";
export const maxDuration = 60;
const handlers = createAgentRoutinesHandlers({
  getSession: () => getServerSession(authOptions), getAgent: getAgentToolsForUser, catalog: listToolCatalog,
  list: listRoutinesForUser, get: getRoutineForUser, create: createRoutineForUser, update: updateRoutineForUser, delete: deleteRoutineForUser,
  nextRun: nextRoutineRun,
  readiness: async (agent, email, catalog, signal) => {
    const session = await getAgentToolSession(agent, email, signal);
    const connections = await readAgentToolConnections(session, agent.tools, signal);
    return resolveAgentToolReadiness(catalog, agent.tools, connections);
  },
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
