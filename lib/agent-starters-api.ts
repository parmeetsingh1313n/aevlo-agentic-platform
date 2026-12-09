import type { Session } from "next-auth";
import type { getAgentForUser } from "@/db/agents";
import { isAgentId } from "./agent-validation";
import { DEFAULT_AGENT_STARTERS, hasAgentStarterContext, parseAgentStarters } from "./agent-starters";
import type { AgentStarterDetails, AgentStarterResult } from "./agent-starter-generation";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  get: typeof getAgentForUser;
  generate: (details: AgentStarterDetails, signal: AbortSignal) => Promise<AgentStarterResult>;
};
const headers = { "Cache-Control": "no-store" };
const fallback = (): AgentStarterResult => ({ starters: DEFAULT_AGENT_STARTERS.map(starter => ({ ...starter })), source: "fallback" });
const stopped = () => Response.json({ error: "Starter generation was stopped." }, { status: 499, headers });

/** Reads an owned saved agent; suggestions are returned for browser caching, never written to the database. */
export function createAgentStartersHandler(dependencies: Dependencies) {
  return async (request: Request) => {
    try {
      if (request.signal.aborted) return stopped();
      const session = await dependencies.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to prepare this agent's starters." }, { status: 401, headers });
      let body: unknown;
      try { body = await request.json(); }
      catch { return Response.json({ error: "Choose a valid agent." }, { status: 400, headers }); }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json({ error: "Choose a valid agent." }, { status: 400, headers });
      }
      const id = (body as Record<string, unknown>).agentId;
      const agentId = typeof id === "string" ? id.trim().toLowerCase() : "";
      if (!isAgentId(agentId)) return Response.json({ error: "Choose a valid agent." }, { status: 400, headers });
      if (request.signal.aborted) return stopped();
      const agent = await dependencies.get(email, agentId);
      if (request.signal.aborted) return stopped();
      if (!agent) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
      const details = { name: agent.name, description: agent.description ?? "" };
      let result = fallback();
      if (hasAgentStarterContext(details)) {
        try {
          const generated = await dependencies.generate(details, request.signal);
          if (generated.source === "model") {
            const starters = parseAgentStarters(generated.starters);
            if (starters) result = { starters, source: "model" };
          }
        } catch { /* Optional model failure must not undo a successfully created agent. */ }
      }
      if (request.signal.aborted) return stopped();
      return Response.json(result, { headers });
    } catch {
      if (request.signal.aborted) return stopped();
      return Response.json({ error: "We couldn't prepare this agent's starters. Please try again." }, { status: 500, headers });
    }
  };
}
