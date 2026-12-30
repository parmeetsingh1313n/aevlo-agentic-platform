import { getServerSession } from "next-auth";
import { changeAgentMemory, readAgentMemory, readMemoryHistory } from "@/db/agent-memories";
import { createMemoryHandlers } from "@/lib/agent-memory-api";
import { authOptions } from "@/lib/auth";
import { loadCheckpointContext } from "@/lib/chat-checkpoints";

export const runtime = "nodejs";
export const { GET, PATCH } = createMemoryHandlers({
  getSession: () => getServerSession(authOptions),
  read: readAgentMemory,
  change: changeAgentMemory,
  history: readMemoryHistory,
  preview: loadCheckpointContext,
});
