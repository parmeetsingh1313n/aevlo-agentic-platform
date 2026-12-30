import { getServerSession } from "next-auth";
import { createAgent, deleteAgentForUser, getAgentForUser, listAgentsForUser, readAgentDeletionState, updateAgentForUser } from "@/db/agents";
import { createAgentHandlers } from "@/lib/agent-api";
import { createAgentDeletion } from "@/lib/agent-deletion";
import { authOptions } from "@/lib/auth";
import { generateAgentStarters } from "@/lib/agent-starter-generation";

export const runtime = "nodejs";
export const maxDuration = 45;

const handlers = createAgentHandlers({
  getSession: () => getServerSession(authOptions),
  generateStarters: generateAgentStarters,
  create: createAgent,
  list: listAgentsForUser,
  get: getAgentForUser,
  update: updateAgentForUser,
  delete: createAgentDeletion({
    getAgent: getAgentForUser, state: readAgentDeletionState, delete: deleteAgentForUser,
    closeBrowser: async (...args) => (await import("@/lib/browser-runtime")).closeBrowserSession(...args),
    closeDesktop: async (...args) => (await import("@/lib/desktop-runtime")).closeDesktopSession(...args),
  }),
});

export function GET(request: Request) {
  return handlers.GET(request);
}
export const POST = handlers.POST;
export const PUT = handlers.PUT;
export const DELETE = handlers.DELETE;
