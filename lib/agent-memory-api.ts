import type { Session } from "next-auth";
import type { changeAgentMemory, readAgentMemory, readMemoryHistory } from "@/db/agent-memories";
import type { loadCheckpointContext } from "./chat-checkpoints";
import { AgentChatError, readAgentChatBody } from "./agent-chat-validation";
import { MemoryError, memoryRequest, type AgentMemorySnapshot } from "./agent-memory-profile";
import { isAgentId } from "./agent-validation";
import { memoryFilter } from "./memory-exclusions";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  read: typeof readAgentMemory;
  change: typeof changeAgentMemory;
  history: typeof readMemoryHistory;
  preview: typeof loadCheckpointContext;
};
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const failure = (error: string, status: number) => Response.json({ error }, { headers, status });

export function createMemoryHandlers(store: Dependencies) {
  async function handle(request: Request, write: boolean) {
    try {
      const email = (await store.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return failure("Sign in to manage memories.", 401);
      let agentId: string;
      let profile: Awaited<ReturnType<typeof readAgentMemory>>;
      if (write) {
        if (request.headers.get("sec-fetch-site") === "cross-site") return failure("Use the workspace to update memories.", 403);
        if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return failure("Send a JSON request.", 415);
        }
        const parsed = memoryRequest.safeParse(await readAgentChatBody(request));
        if (!parsed.success) return failure("Check the memory details and try again.", 400);
        const { agentId: id, revision, ...action } = parsed.data;
        agentId = id.toLowerCase();
        profile = await store.change(email, agentId, revision, action);
      } else {
        const id = new URL(request.url).searchParams.get("agentId");
        if (!isAgentId(id)) return failure("Choose a valid agent.", 400);
        agentId = id.toLowerCase();
        profile = await store.read(email, agentId);
      }
      const { enabled, suggestionsEnabled, historyEnabled, items } = profile.data;
      const filter = memoryFilter(profile.data);
      const snapshot: AgentMemorySnapshot = { revision: profile.revision, enabled, suggestionsEnabled, historyEnabled, items,
        ...(filter && { excludedIds: items.filter(row => filter.matches(row.text)).map(row => row.id) }),
        context: "", recap: null, updating: false };
      try {
        const { head, sessionId, firstActive, updating, recap } = await store.history(email, agentId);
        snapshot.recap = recap && { ...recap, text: filter?.clean(recap.text) ?? recap.text };
        snapshot.updating = updating;
        // Preview only. The foreground legacy loader can trigger a model call and write a new summary.
        const { memory } = await store.preview(email, agentId, head, sessionId, request.signal, firstActive, profile.data);
        const prefix = [recap, snapshot.recap].flatMap(item => item?.text ? ["Earlier conversation summary\n" + item.text] : [])
          .find(label => memory === label || memory.startsWith(label + "\n\n"));
        const additional = prefix ? memory.slice(prefix.length).trim() : memory;
        snapshot.context = filter?.clean(additional) ?? additional;
        if (!snapshot.recap?.text) snapshot.recap = null;
      } catch {
        // Do not report a committed write as failed if a separate preview cannot load.
        snapshot.contextUnavailable = true;
      }
      return Response.json(snapshot, { headers });
    } catch (error) {
      if (error instanceof MemoryError) return failure(error.message, error.status);
      if (error instanceof AgentChatError) return failure("Send a valid memory request.", error.status);
      return failure("Could not access memories. Please try again.", 503);
    }
  }
  return { GET: (request: Request) => handle(request, false), PATCH: (request: Request) => handle(request, true) };
}
