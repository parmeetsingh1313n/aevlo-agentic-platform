import { AgentNotFoundError } from "./agent-validation";
import { AgentDeletionError, assertAgentDeletionIdle, type AgentDeletionState } from "./agent-deletion-state";
import type { BrowserProvider } from "./browser-types";
export { AgentDeletionError } from "./agent-deletion-state";

type Dependencies = {
  getAgent: (email: string, agentId: string) => Promise<unknown | null>;
  state: (email: string, agentId: string) => Promise<AgentDeletionState>;
  closeBrowser: (email: string, agentId: string, provider: BrowserProvider, signal: AbortSignal) => Promise<{ status: string; sessionId: string | null }>;
  closeDesktop: (email: string, agentId: string, signal: AbortSignal) => Promise<{ status: string; sessionId: string | null }>;
  delete: (email: string, agentId: string) => Promise<{ agentId: string }>;
  now?: () => Date;
};

/** Release idle external resources before erasing the identity needed to own them. */
export function createAgentDeletion(deps: Dependencies) {
  return async (email: string, agentId: string, incoming?: AbortSignal) => {
    const signal = AbortSignal.any([...(incoming ? [incoming] : []), AbortSignal.timeout(90_000)]);
    const check = () => { if (signal.aborted) throw new AgentDeletionError("Deletion was interrupted. Refresh the agent before trying again."); };
    check();
    if (!await deps.getAgent(email, agentId)) throw new AgentNotFoundError();
    const state = await deps.state(email, agentId); check();
    assertAgentDeletionIdle(state, deps.now?.() ?? new Date());
    try {
      for (const row of state.browsers) {
        if (!["steel", "playwright"].includes(row.provider) || !row.sessionId && !row.creationKey) continue;
        check();
        const closed = await deps.closeBrowser(email, agentId, row.provider as BrowserProvider, signal);
        if (closed.status !== "stopped" || closed.sessionId) throw new AgentDeletionError();
      }
      for (const row of state.desktops) {
        if (!row.sessionId && !row.creationKey) continue;
        check();
        const closed = await deps.closeDesktop(email, agentId, signal);
        if (closed.status !== "stopped" || closed.sessionId) throw new AgentDeletionError();
      }
    } catch {
      throw new AgentDeletionError("The browser or desktop could not be closed safely. Stop any current task, check its status, then try deleting the agent again.");
    }
    check();
    // The database checks the fences and sessions again while holding row
    // locks; a task that began during cleanup cannot lose its live identity.
    return deps.delete(email, agentId);
  };
}
