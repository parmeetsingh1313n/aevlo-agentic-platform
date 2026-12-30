import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { getAgentChatArchive, getAgentChatHistory, clearAgentChatHistory, updateAgentChatContext } from "@/db/agent-chat-history";
import { revokeAgentContinuations } from "@/db/agent-continuations";
import { createAgentChatHistoryHandlers } from "@/lib/agent-chat-history-api";
import { listAgentChatSessions } from "@/db/chat-sessions";
import { scheduleCheckpoint } from "../checkpoint";

export const runtime = "nodejs";
export const maxDuration = 120;
export const { GET, DELETE, PATCH } = createAgentChatHistoryHandlers({
  getSession: () => getServerSession(authOptions), get: getAgentForUser,
  load: getAgentChatHistory, archive: getAgentChatArchive, sessions: listAgentChatSessions, update: updateAgentChatContext,
  clear: (email, agentId, revision, now, database, resume) =>
    clearAgentChatHistory(email, agentId, revision, now, database, resume, head => scheduleCheckpoint(email, agentId, head)),
  revokeContinuations: revokeAgentContinuations,
});
