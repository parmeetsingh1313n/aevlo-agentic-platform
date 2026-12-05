import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { createDesktopHandlers } from "@/lib/desktop-api";
import { captureDesktopPreview, getDesktopSession, startDesktopSession, reconnectDesktopSession, pauseDesktopSession, resetDesktopSession, performDesktopAction } from "@/lib/desktop-runtime";

export const runtime = "nodejs";
export const maxDuration = 60;
const handlers = createDesktopHandlers({
  getSession: () => getServerSession(authOptions),
  getAgent: getAgentForUser,
  inspect: getDesktopSession,
  start: startDesktopSession,
  reconnect: reconnectDesktopSession,
  pause: pauseDesktopSession,
  reset: resetDesktopSession,
  heartbeat: async (email, agentId, signal) => (await performDesktopAction(email, agentId, { type: "heartbeat" }, signal)).session,
  capturePreview: captureDesktopPreview,
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
