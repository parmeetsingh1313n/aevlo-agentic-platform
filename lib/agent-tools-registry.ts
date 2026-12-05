import type { createAgentToolsController } from "./agent-tools-client";

type Controller = ReturnType<typeof createAgentToolsController>;
type Resource = { controller: Controller; start: () => void; stop: () => void };
type Entry = Resource & { users: number; expiry: ReturnType<typeof setTimeout> | null };
type Options = {
  retentionMs?: number;
  maxEntries?: number;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
};

/** Memory-only, owner-scoped reuse keeps a returning tool panel stable. */
export function createAgentToolsRegistry(create: (agentId: string) => Resource, options: Options = {}) {
  const entries = new Map<string, Entry>();
  const schedule = options.schedule ?? setTimeout;
  const cancel = options.cancel ?? clearTimeout;
  // Keep verified status for this signed-in browser session. Idle resources
  // stop listening/polling; a bounded cache avoids a loading flash on return.
  const retentionMs = options.retentionMs ?? Infinity;
  const maxEntries = options.maxEntries ?? 32;
  let currentOwner = "";
  const dispose = (key: string, entry: Entry) => {
    if (entry.expiry !== null) cancel(entry.expiry);
    entry.stop();
    entry.controller.dispose();
    entries.delete(key);
  };
  return {
    peek(owner: string, agentId?: string) {
      if (!owner || !agentId || currentOwner !== owner) return undefined;
      return entries.get(JSON.stringify([owner, agentId]))?.controller;
    },
    acquire(owner: string, agentId: string) {
      if (!owner || !agentId) throw new Error("Tool status requires an authenticated owner and agent.");
      if (currentOwner && currentOwner !== owner) {
        for (const [key, entry] of entries) dispose(key, entry);
      }
      currentOwner = owner;
      const key = JSON.stringify([owner, agentId]);
      let entry = entries.get(key);
      if (!entry) {
        for (const [idleKey, idle] of entries) {
          if (entries.size < maxEntries) break;
          if (idle.users === 0) dispose(idleKey, idle);
        }
        entry = { ...create(agentId), users: 0, expiry: null };
        entries.set(key, entry);
      } else {
        // Map order records last access for eviction of idle agents only.
        entries.delete(key);
        entries.set(key, entry);
      }
      if (entry.expiry !== null) { cancel(entry.expiry); entry.expiry = null; }
      if (entry.users++ === 0) entry.start();
      const resource = entry;
      let released = false;
      return {
        controller: resource.controller,
        release() {
          if (released) return;
          released = true;
          if (entries.get(key) !== resource || --resource.users !== 0) return;
          resource.stop();
          if (Number.isFinite(retentionMs)) resource.expiry = schedule(() => {
            if (entries.get(key) === resource && resource.users === 0) dispose(key, resource);
          }, retentionMs);
        },
      };
    },
    clear() {
      for (const [key, entry] of entries) dispose(key, entry);
      currentOwner = "";
    },
  };
}
