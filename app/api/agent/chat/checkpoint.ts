import { after } from "next/server";
import { processChatCheckpoints } from "@/lib/chat-checkpoints";

// The transaction has already saved the reply and its input delta. If the
// host stops early, the next checkpoint will drain unfinished parents first.
export function scheduleCheckpoint(email: string, agentId: string, head: number) {
  after(async () => {
    try { await processChatCheckpoints(email, agentId, head, AbortSignal.timeout(90_000)); }
    catch { console.warn("[chat] Summary deferred. Saved conversation is intact."); }
  });
}
