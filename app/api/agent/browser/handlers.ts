import "server-only";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { appendBrowserSessionNote, listBrowserSessionSummaries } from "@/db/browser-session-summaries";
import { createBrowserHandlers } from "@/lib/browser-api";
import { forgetSteelLogin, steelLoginSites } from "@/db/private-logins";
import { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, captureBrowserPreview } from "@/lib/browser-runtime";

export const browserHandlers = createBrowserHandlers({
  getSession: () => getServerSession(authOptions), getAgent: getAgentForUser,
  summaries: listBrowserSessionSummaries,
  loginSites: steelLoginSites, forgetLogin: forgetSteelLogin,
  inspect: getBrowserSession, start: startBrowserSession, reconnect: reconnectBrowserSession, close: closeBrowserSession, reset: resetBrowserSession,
  heartbeat: async (email, agentId, provider, signal) => (await performBrowserAction(email, agentId, provider, { type: "heartbeat" }, signal)).session,
  preview: captureBrowserPreview,
  navigate: async (email, agentId, provider, url, signal, expectedSessionId) => {
    const result = await performBrowserAction(email, agentId, provider, { type: "open_url", url }, signal, undefined, expectedSessionId);
    if (result.session.sessionId && result.url) {
      await appendBrowserSessionNote(email, agentId, provider, result.session.sessionId, `Opened ${new URL(result.url).hostname}.`)
        .catch(() => console.warn("[browser-summary] Could not record a navigation."));
    }
    return result;
  },
});
