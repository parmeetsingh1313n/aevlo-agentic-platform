import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { BrowserRuntimeError, type BrowserProvider } from "./browser-types";

export type BrowserTaskScope = { ownerEmail: string; agentId: string; provider: BrowserProvider };
export type BrowserTaskContext = BrowserTaskScope & {
  taskLeaseId: string;
  signal: AbortSignal;
  /** The runner owns this check; request data cannot establish task ownership. */
  assertLease: () => void;
};

// Separate Next server bundles and development reloads must share the context.
const processContext = globalThis as typeof globalThis & { aevloBrowserTaskContext?: AsyncLocalStorage<BrowserTaskContext> };
const taskContext = processContext.aevloBrowserTaskContext ?? new AsyncLocalStorage<BrowserTaskContext>();
processContext.aevloBrowserTaskContext = taskContext;

export function runWithBrowserTaskContext<T>(context: BrowserTaskContext, run: () => T): T {
  return taskContext.run({ ...context, ownerEmail: context.ownerEmail.trim().toLowerCase() }, run);
}

export function runOutsideBrowserTaskContext<T>(run: () => T): T {
  return taskContext.exit(run);
}

export function getBrowserTaskLeaseId(ownerEmail: string, agentId: string, provider: BrowserProvider): string | undefined {
  const context = taskContext.getStore();
  if (!context) return undefined;
  if (context.ownerEmail !== ownerEmail.trim().toLowerCase() || context.agentId !== agentId || context.provider !== provider) {
    throw new BrowserRuntimeError("This browser task does not own the requested browser.", 403, "BROWSER_TASK_OWNER_MISMATCH");
  }
  context.assertLease();
  return context.taskLeaseId;
}

export function assertBrowserTaskContext(ownerEmail: string, agentId: string, provider: BrowserProvider): void {
  getBrowserTaskLeaseId(ownerEmail, agentId, provider);
}
