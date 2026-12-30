import type { Session } from "next-auth";
import type { createAgent, deleteAgentForUser, getAgentForUser, listAgentsForUser, updateAgentForUser } from "@/db/agents";
import { AgentConflictError, AgentNotFoundError, AgentUpdateConflictError, isAgentId, validateCreateAgentInput, validateUpdateAgentInput } from "./agent-validation";
import { AgentDeletionError } from "./agent-deletion-state";
import type { generateAgentStarters } from "./agent-starter-generation";
import { parseGeneratedStarters, starterCreationError } from "./agent-starters";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  generateStarters: typeof generateAgentStarters;
  create: typeof createAgent;
  list: typeof listAgentsForUser;
  get: typeof getAgentForUser;
  update: typeof updateAgentForUser;
  delete: (email: string, agentId: string, signal?: AbortSignal) => ReturnType<typeof deleteAgentForUser>;
};
const headers = { "Cache-Control": "no-store" };

export function createAgentHandlers(dependencies: Dependencies) {
  return {
    async GET(request?: Request) {
      try {
        const session = await dependencies.getSession();
        const email = session?.user?.email?.trim();
        if (!email) return Response.json({ error: "Sign in to see your agents." }, { status: 401, headers });
        const searchParams = request ? new URL(request.url).searchParams : null;
        if (searchParams?.has("agentId")) {
          const agentId = searchParams.get("agentId")?.trim().toLowerCase();
          if (searchParams.getAll("agentId").length !== 1 || !isAgentId(agentId)) {
            return Response.json({ error: "Choose a valid agent." }, { status: 400, headers });
          }
          const agent = await dependencies.get(email, agentId);
          if (!agent) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
          return Response.json(agent, { headers });
        }
        return Response.json(await dependencies.list(email), { headers });
      } catch {
        console.error("[agents] Could not load the agent list.");
        return Response.json({ error: "We couldn’t load your agents. Please try again." }, { status: 500, headers });
      }
    },
    async POST(request: Request) {
      try {
        const session = await dependencies.getSession();
        const email = session?.user?.email?.trim();
        if (!email) return Response.json({ error: "Sign in to create an agent." }, { status: 401, headers });
        let body: unknown;
        try { body = await request.json(); }
        catch { return Response.json({ error: "Send valid agent details." }, { status: 400, headers }); }
        const result = validateCreateAgentInput(body);
        if (!result.ok) return Response.json({ error: "Check your agent details.", fieldErrors: result.fieldErrors }, { status: 400, headers });
        const stopped = () => Response.json({ error: "Agent creation was stopped." }, { status: 499, headers });
        if (request.signal.aborted) return stopped();
        // Complete the entire model batch before the first database write.
        // A retry reuses the form's creation ID and the normal replay check.
        const { name, description } = result.value;
        let starters;
        try {
          starters = parseGeneratedStarters(await dependencies.generateStarters({ name, description: description ?? "" }, request.signal));
        } catch { starters = null; }
        if (request.signal.aborted) return stopped();
        if (!starters) return Response.json({ error: starterCreationError }, { status: 503, headers });
        const saved = await dependencies.create(result.value, { email, name: session?.user?.name });
        return Response.json({ message: "Agent saved to your workspace.", agent: saved.agent, starters }, { status: saved.created ? 201 : 200, headers });
      } catch (error) {
        if (error instanceof AgentConflictError) return Response.json({ error: "This creation request is already in use. Refresh the form and try again." }, { status: 409, headers });
        console.error("[agents] Could not save the agent.");
        return Response.json({ error: "We couldn’t save your agent. Please try again." }, { status: 500, headers });
      }
    },
    async PUT(request: Request) {
      try {
        const session = await dependencies.getSession();
        const email = session?.user?.email?.trim();
        if (!email) return Response.json({ error: "Sign in to save this agent." }, { status: 401, headers });
        let body: unknown;
        try { body = await request.json(); }
        catch { return Response.json({ error: "Send valid agent details." }, { status: 400, headers }); }
        const result = validateUpdateAgentInput(body);
        if (!result.ok) {
          return "fieldErrors" in result
            ? Response.json({ error: "Check your agent details.", fieldErrors: result.fieldErrors }, { status: 400, headers })
            : Response.json({ error: result.error }, { status: 400, headers });
        }
        const agent = await dependencies.update(result.value, email);
        return Response.json({ message: "Agent configuration saved.", agent }, { headers });
      } catch (error) {
        if (error instanceof AgentNotFoundError) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
        if (error instanceof AgentUpdateConflictError) return Response.json({ error: "This agent changed in another session. Reload its saved details before saving again." }, { status: 409, headers });
        console.error("[agents] Could not update the agent configuration.");
        return Response.json({ error: "We couldn’t save this agent. Please try again." }, { status: 500, headers });
      }
    },
    async DELETE(request: Request) {
      try {
        const email = (await dependencies.getSession())?.user?.email?.trim().toLowerCase();
        if (!email) return Response.json({ error: "Sign in to delete this agent." }, { status: 401, headers });
        let body: unknown;
        try { body = await request.json(); }
        catch { return Response.json({ error: "Choose a valid agent." }, { status: 400, headers }); }
        const agentId = body && typeof body === "object" && !Array.isArray(body) && "agentId" in body && typeof body.agentId === "string"
          ? body.agentId.trim().toLowerCase() : undefined;
        if (!isAgentId(agentId)) return Response.json({ error: "Choose a valid agent." }, { status: 400, headers });
        const deleted = await dependencies.delete(email, agentId, request.signal);
        return Response.json({ deleted: true, agentId: deleted.agentId }, { headers });
      } catch (error) {
        if (error instanceof AgentNotFoundError) return Response.json({ error: "This agent is unavailable." }, { status: 404, headers });
        if (error instanceof AgentDeletionError) return Response.json({ error: error.message }, { status: error.status, headers });
        console.error("[agents] Could not delete the agent.");
        return Response.json({ error: "We couldn’t delete this agent. Please try again." }, { status: 500, headers });
      }
    },
  };
}
