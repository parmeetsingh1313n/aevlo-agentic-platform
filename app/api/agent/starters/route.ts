import { getServerSession } from "next-auth";
import { getAgentForUser } from "@/db/agents";
import { authOptions } from "@/lib/auth";
import { generateAgentStarters } from "@/lib/agent-starter-generation";
import { createAgentStartersHandler } from "@/lib/agent-starters-api";

export const runtime = "nodejs";
export const maxDuration = 45;
export const POST = createAgentStartersHandler({
  getSession: () => getServerSession(authOptions),
  get: getAgentForUser,
  generate: generateAgentStarters,
});
