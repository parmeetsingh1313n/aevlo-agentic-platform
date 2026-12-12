import { getServerSession } from "next-auth";
import { getAgentForUser } from "@/db/agents";
import { getAgentChatHistory } from "@/db/agent-chat-history";
import { authOptions } from "@/lib/auth";
import { createRoutineCaptureHandler } from "@/lib/routine-capture-api";

export const runtime = "nodejs";
export const maxDuration = 60;
export const POST = createRoutineCaptureHandler({ getSession: () => getServerSession(authOptions), get: getAgentForUser, load: getAgentChatHistory });
