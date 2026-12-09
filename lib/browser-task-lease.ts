import "server-only";
import { BROWSER_TASK_LEASE_MS, browserTaskLeaseStore, type BrowserTaskLeaseStore } from "@/db/browser-task-leases";
import { runWithBrowserTaskContext, type BrowserTaskScope } from "./browser-task-context";
import { BrowserRuntimeError } from "./browser-types";

export type BrowserTaskLeaseOptions = BrowserTaskScope & {
  signal?: AbortSignal;
  cleanup?: (signal: AbortSignal) => Promise<void>;
};
type BrowserTaskLeaseRunnerDependencies = {
  store?: BrowserTaskLeaseStore;
  leaseMs?: number;
  heartbeatMs?: number;
  cleanupMs?: number;
  releaseMs?: number;
};
const cancelled = () => new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
const leaseLost = () => new BrowserRuntimeError("Browser task ownership was lost. Verify the website before retrying.", 409, "BROWSER_TASK_LEASE_LOST");

export function createBrowserTaskLeaseRunner({ store = browserTaskLeaseStore, leaseMs = BROWSER_TASK_LEASE_MS, heartbeatMs = 30_000,
  cleanupMs = 45_000, releaseMs = 10_000 }: BrowserTaskLeaseRunnerDependencies = {}) {
  if ([leaseMs, heartbeatMs, cleanupMs, releaseMs].some(value => !Number.isFinite(value) || value <= 0) || heartbeatMs >= leaseMs) {
    throw new Error("BROWSER_TASK_LEASE_TIMING_INVALID");
  }
  return async function withBrowserTaskLease<T>(options: BrowserTaskLeaseOptions, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (options.signal?.aborted) throw cancelled();
    const scope: BrowserTaskScope = { ownerEmail: options.ownerEmail.trim().toLowerCase(), agentId: options.agentId, provider: options.provider };
    const claimedAt = Date.now(), lease = await store.acquire(scope, leaseMs);
    if (!lease) throw new BrowserRuntimeError("Another task is using this browser. Try again shortly.", 409, "BROWSER_BUSY");
    const controller = new AbortController();
    let active = true, ended = false, lost = false, expiresAt = claimedAt + leaseMs;
    let heartbeat: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;
    let failure: unknown, result: T | undefined;
    const loseLease = () => { if (!ended) { lost = true; controller.abort(leaseLost()); } };
    const assertLease = () => { if (!active || lost || Date.now() >= expiresAt) { loseLease(); throw leaseLost(); } };
    const expire = () => {
      if (expiry) clearTimeout(expiry);
      expiry = setTimeout(loseLease, Math.max(0, expiresAt - Date.now())); expiry.unref?.();
    };
    const renew = () => {
      heartbeat = setTimeout(() => {
        const startedAt = Date.now();
        void store.renew(scope, lease.taskLeaseId, leaseMs).then(() => {
          if (ended || lost) return;
          expiresAt = startedAt + leaseMs; expire(); renew();
        }).catch(loseLease);
      }, heartbeatMs); heartbeat.unref?.();
    };
    const abort = () => controller.abort(options.signal?.reason ?? cancelled());
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    expire(); renew();
    try {
      // Await the actual task. Releasing after a raced rejection would allow
      // another task to act while this callback is still doing browser work.
      try {
        assertLease();
        result = await runWithBrowserTaskContext({ ...scope, taskLeaseId: lease.taskLeaseId, signal: controller.signal, assertLease }, () => run(controller.signal));
        assertLease();
        if (controller.signal.aborted) throw cancelled();
      } catch (error) { failure = error; }
      if (options.cleanup) {
        const cleanupController = new AbortController();
        const deadline = setTimeout(() => cleanupController.abort(new BrowserRuntimeError("Browser cleanup timed out.", 504, "BROWSER_TASK_CLEANUP_FAILED")), cleanupMs);
        deadline.unref?.();
        try {
          assertLease();
          await runWithBrowserTaskContext({ ...scope, taskLeaseId: lease.taskLeaseId, signal: cleanupController.signal, assertLease }, () => options.cleanup!(cleanupController.signal));
          if (cleanupController.signal.aborted) throw cleanupController.signal.reason;
        } catch { failure = lost ? leaseLost() : new BrowserRuntimeError("Browser cleanup could not be confirmed. Verify the website before retrying.", 409, "BROWSER_TASK_CLEANUP_FAILED"); }
        finally { clearTimeout(deadline); }
      }
    } finally {
      ended = true; active = false;
      if (heartbeat) clearTimeout(heartbeat); if (expiry) clearTimeout(expiry);
      options.signal?.removeEventListener("abort", abort);
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([store.release(scope, lease.taskLeaseId), new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error("BROWSER_TASK_RELEASE_TIMEOUT")), releaseMs); deadline.unref?.();
        })]);
      } catch { failure = new BrowserRuntimeError("Browser task release could not be confirmed. Verify the website before retrying.", 409, "BROWSER_TASK_RELEASE_FAILED"); }
      finally { if (deadline) clearTimeout(deadline); }
    }
    if (lost) throw leaseLost();
    if (failure) throw failure;
    return result as T;
  };
}

export const withBrowserTaskLease = createBrowserTaskLeaseRunner();
