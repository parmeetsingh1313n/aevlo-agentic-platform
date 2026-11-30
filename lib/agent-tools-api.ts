import type { Session } from "next-auth";
import { isAgentId } from "./agent-validation";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import type { ToolCatalogItem } from "./tool-catalog";
import { agentToolConnectionState } from "./agent-tool-readiness";

type ToolAgent = { agentId: string; tools: string[]; composioSessionId: string | null };
type Dependencies = {
  getSession: () => Promise<Session | null>;
  get: (email: string, agentId: string) => Promise<ToolAgent | null>;
  list: () => Promise<ToolCatalogItem[]>;
  update: (email: string, agentId: string, slug: string, enabled: boolean) => Promise<ToolAgent | null>;
  configured: () => boolean;
  status: (agent: ToolAgent, email: string, signal: AbortSignal) => Promise<{ slug: string; connected: boolean; status: string }[]>;
  connect: (agent: ToolAgent, email: string, slug: string, signal: AbortSignal, callbackUrl: string) => Promise<string>;
  disconnect: (agent: ToolAgent, email: string, slug: string, signal: AbortSignal) => Promise<{ connected: boolean; status: string }>;
  callbackOrigin: () => string | undefined;
  allowLocalCallback: boolean;
};
const headers = { "Cache-Control": "no-store" };

/** OAuth returns to the owned agent, never to a browser-supplied destination. */
export function agentConnectionCallbackUrl(requestUrl: string, agentId: string, slug: string, configuredOrigin?: string, allowLocal = false) {
  const configurationError = () => new AgentChatError("The workspace authorization return address is not configured. Check NEXTAUTH_URL on the server.", 503);
  let candidate: URL;
  try { candidate = new URL(configuredOrigin?.trim() || requestUrl); }
  catch { throw configurationError(); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(candidate.hostname);
  if (candidate.username || candidate.password ||
    (!configuredOrigin?.trim() && !(allowLocal && local)) ||
    (candidate.protocol !== "https:" && !(allowLocal && local && candidate.protocol === "http:"))) {
    throw configurationError();
  }
  const callback = new URL(`/workspace/${agentId}`, candidate.origin);
  callback.searchParams.set("toolConnection", slug);
  return callback.href;
}

export function createAgentToolsHandlers(deps: Dependencies) {
  async function handle(request: Request, method: "GET" | "PUT" | "POST" | "DELETE") {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to manage tools." }, { status: 401, headers });
      const body: unknown = method === "GET" ? { agentId: new URL(request.url).searchParams.get("agentId") } : await readAgentChatBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AgentChatError("Choose a valid agent and tool.", 400);
      const input = body as Record<string, unknown>;
      const agentId = typeof input.agentId === "string" ? input.agentId.trim().toLowerCase() : "";
      if (!isAgentId(agentId)) throw new AgentChatError("Choose a valid agent.", 400);
      const agent = await deps.get(email, agentId);
      if (!agent) throw new AgentChatError("This agent is unavailable.", 404);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
      if (method === "GET") {
        const catalog = await deps.list();
        let states: Awaited<ReturnType<Dependencies["status"]>> = [];
        let connectionError = "";
        const configured = deps.configured();
        const statusRequested = configured && agent.tools.length > 0;
        if (statusRequested) {
          try { states = await deps.status(agent, email, signal); }
          catch { connectionError = "Connection status is unavailable. Refresh to check again."; }
        }
        const tools = catalog.map((tool) => {
          const enabled = agent.tools.includes(tool.slug);
          const matches = states.filter((item) => item.slug === tool.slug);
          // A successful HTTP response can still omit a toolkit or return
          // conflicting duplicates. Neither confirms account disconnection.
          const state = matches.length === 1 ? matches[0] : undefined;
          const unknown = statusRequested && enabled && agentToolConnectionState(state) === "unavailable";
          if (unknown) connectionError = "Connection status is unavailable for one or more enabled tools. Refresh to check again.";
          return { ...tool, enabled, connected: unknown ? false : state?.connected ?? false,
            connectionStatus: unknown ? "UNKNOWN" : state?.status ?? "NOT_CONNECTED" };
        });
        return Response.json({ configured, connectionError, tools }, { headers });
      }
      const slug = typeof input.slug === "string" ? input.slug.trim() : "";
      const catalog = await deps.list();
      if (!catalog.some((tool) => tool.slug === slug && (tool.isActive || method === "DELETE" || (method === "PUT" && input.enabled === false)))) throw new AgentChatError("Choose an available tool.", 400);
      if (method === "PUT") {
        if (typeof input.enabled !== "boolean") throw new AgentChatError("Choose whether this tool is enabled.", 400);
        const updated = await deps.update(email, agentId, slug, input.enabled);
        if (!updated) throw new AgentChatError("This agent or tool is unavailable.", 404);
        return Response.json({ tools: updated.tools }, { headers });
      }
      if (!agent.tools.includes(slug)) throw new AgentChatError("Enable this tool for your agent before managing its connection.", 400);
      if (!deps.configured()) throw new AgentChatError("Add COMPOSIO_API_KEY on the server and restart the app to connect tools.", 503);
      if (method === "DELETE") {
        const state = await deps.disconnect(agent, email, slug, signal);
        return Response.json({ slug, connected: state.connected, connectionStatus: state.status }, { headers });
      }
      // An account can become ready in another tab or agent while this UI still
      // shows Connect. Verify it before creating another consent flow.
      let states: Awaited<ReturnType<Dependencies["status"]>> = [];
      try { states = await deps.status(agent, email, signal); }
      catch {
        // Explicit Connect requests may recover from a failed status read.
        // The connect adapter still verifies the session owner and selection;
        // creating a consent link does not establish account access.
      }
      const matches = states.filter((state) => state.slug === slug);
      const state = matches.length === 1 ? matches[0] : undefined;
      const connection = agentToolConnectionState(state);
      if (signal.aborted) {
        throw new AgentChatError("The connection request took too long or was stopped. Try connecting again.", 504);
      }
      if (connection === "ready" && state) return Response.json({ slug, connected: true, connectionStatus: state.status }, { headers });
      const callbackUrl = agentConnectionCallbackUrl(request.url, agentId, slug, deps.callbackOrigin(), deps.allowLocalCallback);
      const redirectUrl = await deps.connect(agent, email, slug, signal, callbackUrl);
      const url = new URL(redirectUrl);
      if (url.protocol !== "https:" || url.username || url.password) throw new AgentChatError("The service did not return a usable connection link.", 502);
      return Response.json({ redirectUrl: url.href }, { headers });
    } catch (error) {
      if (error instanceof AgentChatError) return Response.json({ error: error.message }, { status: error.status, headers });
      return Response.json({ error: method === "DELETE"
        ? "We couldn’t verify the disconnect result. Refresh the connections before trying again."
        : "We couldn’t complete the tool request. Try again." }, { status: 502, headers });
    }
  }
  return { GET: (request: Request) => handle(request, "GET"), PUT: (request: Request) => handle(request, "PUT"), POST: (request: Request) => handle(request, "POST"), DELETE: (request: Request) => handle(request, "DELETE") };
}
