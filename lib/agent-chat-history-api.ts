import type { Session } from "next-auth";
import type { getAgentForUser } from "@/db/agents";
import type { listAgentChatSessions } from "@/db/chat-sessions";
import type { getAgentChatArchive, getAgentChatHistory, clearAgentChatHistory, updateAgentChatContext } from "@/db/agent-chat-history";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import { isAgentId } from "./agent-validation";
import { parseChatHistorySnapshot } from "./agent-chat-history";

type Dependencies = { getSession: () => Promise<Session | null>; get: typeof getAgentForUser;
  load: typeof getAgentChatHistory; archive: typeof getAgentChatArchive; clear: typeof clearAgentChatHistory; update: typeof updateAgentChatContext;
  sessions?: typeof listAgentChatSessions;
  revokeContinuations?: (email: string, agentId: string) => Promise<unknown> };
const headers = { "Cache-Control": "no-store" };

export function createAgentChatHistoryHandlers(dependencies: Dependencies) {
  async function handle(request: Request, method: "GET" | "DELETE" | "PATCH") {
    try {
      const session = await dependencies.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to view saved conversations." }, { status: 401, headers });
      const query = new URL(request.url).searchParams;
      const body = method === "GET" ? { agentId: query.get("agentId") } : await readAgentChatBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AgentChatError("Send a valid history request.", 400);
      const input = body as Record<string, unknown>;
      const agentId = typeof input.agentId === "string" ? input.agentId.trim().toLowerCase() : "";
      if (!isAgentId(agentId) || method !== "GET" && !isAgentId(input.expectedRevision) ||
        method === "PATCH" && (input.resumeSessionId === undefined ? input.exitRoutineEdit !== true :
          !isAgentId(input.resumeSessionId) || input.exitRoutineEdit !== undefined)) throw new AgentChatError("Send a valid history request.", 400);
      if (!await dependencies.get(email, agentId)) throw new AgentChatError("This agent is unavailable.", 404, false);
      if (method === "GET" && (query.get("archive") === "1" || query.get("sessions") === "1")) {
        const before = query.get("before");
        if (before !== null && (!/^[1-9]\d{0,9}$/.test(before) || Number(before) > 2147483647))
          throw new AgentChatError("Invalid archive cursor.", 400);
        const cursor = before === null ? undefined : Number(before);
        if (query.get("sessions") === "1") {
          if (query.has("archive") || query.has("sessionId")) throw new AgentChatError("Choose one conversation list.", 400);
          if (!dependencies.sessions) throw new AgentChatError("Conversations are unavailable.", 503, false);
          return Response.json({ page: await dependencies.sessions(email, agentId, cursor) }, { headers });
        }
        const sessionId = query.get("sessionId");
        if (sessionId !== null && !isAgentId(sessionId)) throw new AgentChatError("Invalid conversation.", 400);
        const archive = sessionId ? await dependencies.archive(email, agentId, cursor, undefined, sessionId)
          : await dependencies.archive(email, agentId, cursor);
        return Response.json({ archive }, { headers });
      }
      const history = method === "GET" ? await dependencies.load(email, agentId) : method === "DELETE"
        ? await dependencies.clear(email, agentId, input.expectedRevision as string)
        : isAgentId(input.resumeSessionId) ? await dependencies.clear(email, agentId, input.expectedRevision as string, undefined, undefined, input.resumeSessionId)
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
