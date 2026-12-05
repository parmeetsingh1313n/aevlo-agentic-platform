import "server-only";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { createBrowserHandlers } from "@/lib/browser-api";
import { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, captureBrowserPreview } from "@/lib/browser-runtime";

export const browserHandlers = createBrowserHandlers({
  getSession: () => getServerSession(authOptions), getAgent: getAgentForUser,
  inspect: getBrowserSession, start: startBrowserSession, reconnect: reconnectBrowserSession, close: closeBrowserSession, reset: resetBrowserSession,
  heartbeat: async (email, agentId, provider, signal) => (await performBrowserAction(email, agentId, provider, { type: "heartbeat" }, signal)).session,
  preview: captureBrowserPreview,
  navigate: (email, agentId, provider, url, signal) => performBrowserAction(email, agentId, provider, { type: "open_url", url }, signal),
});
