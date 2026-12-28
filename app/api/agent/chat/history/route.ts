import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAgentForUser } from "@/db/agents";
import { getAgentChatArchive, getAgentChatHistory, clearAgentChatHistory, updateAgentChatContext } from "@/db/agent-chat-history";
import { revokeAgentContinuations } from "@/db/agent-continuations";
import { createAgentChatHistoryHandlers } from "@/lib/agent-chat-history-api";

export const runtime = "nodejs";
export const { GET, DELETE, PATCH } = createAgentChatHistoryHandlers({
  getSession: () => getServerSession(authOptions), get: getAgentForUser,
  load: getAgentChatHistory, archive: getAgentChatArchive, clear: clearAgentChatHistory, update: updateAgentChatContext,
  revokeContinuations: revokeAgentContinuations,
});
