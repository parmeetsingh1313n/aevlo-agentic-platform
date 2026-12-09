export type AgentDeletionState = {
  browsers: { provider: string; sessionId?: string | null; creationKey?: string | null; leaseExpiresAt?: Date | null; taskLeaseExpiresAt?: Date | null }[];
  desktops: { sessionId?: string | null; creationKey?: string | null; leaseExpiresAt?: Date | null }[];
  runs: { status: string }[];
  chats: { pendingRequestId?: string | null; pendingStartedAt?: Date | null }[];
};

export class AgentDeletionError extends Error {
  constructor(message = "This agent is still working. Stop its current task and try deleting it again.", public readonly status = 409) {
    super(message); this.name = "AgentDeletionError";
  }
}

/** A live fence must outlive the callback it protects. Deletion is not cancellation. */
export function assertAgentDeletionIdle(state: AgentDeletionState, now = new Date()) {
  const live = (expiry?: Date | null) => Boolean(expiry && expiry.getTime() > now.getTime());
  if (state.browsers.some(row => live(row.leaseExpiresAt) || live(row.taskLeaseExpiresAt))
    || state.desktops.some(row => live(row.leaseExpiresAt))
    || state.runs.some(row => row.status === "running")
    || state.chats.some(row => row.pendingRequestId && (!row.pendingStartedAt || now.getTime() - row.pendingStartedAt.getTime() < 23 * 60_000))) {
    throw new AgentDeletionError();
  }
}

export function assertAgentDeletionSessionsClosed(state: AgentDeletionState) {
  if (state.browsers.some(row => ["steel", "playwright"].includes(row.provider) && (row.sessionId || row.creationKey))
    || state.desktops.some(row => row.sessionId || row.creationKey)) {
    throw new AgentDeletionError("A browser or desktop reopened while this agent was being deleted. Close it and try again.");
  }
}
