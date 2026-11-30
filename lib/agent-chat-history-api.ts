import type { Session } from "next-auth";
import type { getAgentForUser } from "@/db/agents";
import type { getAgentChatHistory, clearAgentChatHistory, updateAgentChatContext } from "@/db/agent-chat-history";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import { isAgentId } from "./agent-validation";
import { parseChatHistorySnapshot } from "./agent-chat-history";

type Dependencies = { getSession: () => Promise<Session | null>; get: typeof getAgentForUser;
  load: typeof getAgentChatHistory; clear: typeof clearAgentChatHistory; update: typeof updateAgentChatContext;
  revokeContinuations?: (email: string, agentId: string) => Promise<unknown> };
const headers = { "Cache-Control": "no-store" };

export function createAgentChatHistoryHandlers(dependencies: Dependencies) {
  async function handle(request: Request, method: "GET" | "DELETE" | "PATCH") {
    try {
      const session = await dependencies.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to view saved conversations." }, { status: 401, headers });
      const body = method === "GET" ? { agentId: new URL(request.url).searchParams.get("agentId") } : await readAgentChatBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AgentChatError("Send a valid history request.", 400);
      const input = body as Record<string, unknown>;
      const agentId = typeof input.agentId === "string" ? input.agentId.trim().toLowerCase() : "";
      if (!isAgentId(agentId) || method !== "GET" && !isAgentId(input.expectedRevision) ||
        method === "PATCH" && input.exitRoutineEdit !== true) throw new AgentChatError("Send a valid history request.", 400);
      if (!await dependencies.get(email, agentId)) throw new AgentChatError("This agent is unavailable.", 404, false);
      const history = method === "GET" ? await dependencies.load(email, agentId) : method === "DELETE"
        ? await dependencies.clear(email, agentId, input.expectedRevision as string)
        : await dependencies.update(email, agentId, input.expectedRevision as string, { exitRoutineEdit: true });
      // clear owns the atomic history/context transaction. Revoking after it
      // releases its lock could remove a newer conversation's waiting task.
      return Response.json({ history }, { headers });
    } catch (error) {
      if (error instanceof AgentChatError) {
        const history = "history" in error ? parseChatHistorySnapshot(error.history) : null;
        return Response.json({ error: error.message, ...(history ? { code: "CHAT_HISTORY_CONFLICT", history, retryable: false } : {}) }, { status: error.status, headers });
      }
      console.error("[chat-history] Could not access saved conversation.");
      return Response.json({ error: "We could not load the saved conversation. Please try again." }, { status: 500, headers });
    }
  }
  return { GET: (request: Request) => handle(request, "GET"), DELETE: (request: Request) => handle(request, "DELETE"), PATCH: (request: Request) => handle(request, "PATCH") };
}
