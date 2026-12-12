import type { Session } from "next-auth";
import type { ChatHistorySnapshot } from "./agent-chat-history";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import { isAgentId } from "./agent-validation";
import { parseBrowserRoutineCapture } from "./routine-capture";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  get: (email: string, agentId: string) => Promise<unknown>;
  load: (email: string, agentId: string) => Promise<ChatHistorySnapshot>;
};
const headers = { "Cache-Control": "no-store" };

/** This endpoint reads an owned completion; it never runs or saves work. */
export function createRoutineCaptureHandler(deps: Dependencies) {
  return async (request: Request): Promise<Response> => {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) throw new AgentChatError("Sign in to capture this routine.", 401, false);
      const body = await readAgentChatBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AgentChatError("Choose a saved browser result.", 400, false);
      const input = body as Record<string, unknown>;
      if (Object.keys(input).some(key => !["agentId", "sourceMessageId", "expectedRevision"].includes(key)) || !isAgentId(input.agentId) ||
          !isAgentId(input.expectedRevision) || !Number.isSafeInteger(input.sourceMessageId) || Number(input.sourceMessageId) < 1)
        throw new AgentChatError("Choose a saved browser result.", 400, false);
      const agentId = input.agentId as string;
      if (!await deps.get(email, agentId)) throw new AgentChatError("This agent is unavailable.", 404, false);
      const history = await deps.load(email, agentId);
      if (history.revision !== input.expectedRevision || history.pending || history.editRoutineId || history.error)
        throw new AgentChatError("The conversation changed. Reload history before capturing this task.", 409, false);
      const source = history.messages.find(message => message.id === input.sourceMessageId);
      const capture = source?.role === "assistant" && !source.example && !source.source && !source.routine && !source.browserLogin &&
        !source.interaction && !source.executionChoice && parseBrowserRoutineCapture(source.routineCapture);
      if (!capture) throw new AgentChatError("This verified browser result is no longer available. Complete the task again before capturing it.", 404, false);
      return Response.json({ capture, sourceMessageId: source!.id, revision: history.revision }, { headers });
    } catch (error) {
      if (error instanceof AgentChatError) return Response.json({ error: error.message }, { status: error.status, headers });
      return Response.json({ error: "The routine capture could not be loaded. Reload history to try again." }, { status: 503, headers });
    }
  };
}
