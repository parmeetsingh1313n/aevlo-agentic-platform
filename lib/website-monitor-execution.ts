import { evaluateMonitor, normalizeMonitorSnapshot, type ClaimedMonitorCheck, type MonitorConfig, type MonitorOutcome, type MonitorSnapshot } from "./website-monitor";
import type { ClaimedMonitorDelivery, MonitorDeliveryOutcome } from "@/db/website-monitors";
import type { MonitorCollectionScope } from "./website-monitor-collector";

type Dependencies = {
  authorize: (claim: ClaimedMonitorCheck) => Promise<boolean>;
  collect: (scope: MonitorCollectionScope) => Promise<unknown>;
  evaluateAI: (config: MonitorConfig, baseline: MonitorSnapshot | null, snapshot: MonitorSnapshot, signal: AbortSignal) => Promise<{ matched: boolean; message: string }>;
  authorizeDelivery: (claim: ClaimedMonitorDelivery) => Promise<boolean>;
  deliver: (claim: ClaimedMonitorDelivery, signal: AbortSignal, beforeAction: () => Promise<void>) => Promise<MonitorDeliveryOutcome>;
};
export function createMonitorExecutor(deps: Dependencies) {
  return {
    async executeCheck(claim: ClaimedMonitorCheck, signal: AbortSignal): Promise<MonitorOutcome> {
      const authorize = async () => !signal.aborted && await deps.authorize(claim) && !signal.aborted;
      try {
        if (!await authorize()) return { status: "could-not-check", message: "The monitor changed or was stopped.", code: "MONITOR_CANCELLED" };
        const raw = await deps.collect({ userEmail: claim.userEmail, agentId: claim.agentId, config: claim.config, signal, authorize });
        if (!await authorize()) return { status: "could-not-check", message: "The monitor changed or was stopped.", code: "MONITOR_CANCELLED" };
        if (raw && typeof raw === "object" && (raw as { authenticationVerified?: boolean }).authenticationVerified === false)
          return { status: "reconnection-required", message: "Reconnect this website before checking again.", code: "MONITOR_RECONNECTION_REQUIRED" };
        const snapshot = normalizeMonitorSnapshot(claim.config, raw);
        if (!snapshot) return { status: "could-not-check", message: "The reviewed extraction was incomplete or invalid. Its baseline was preserved.", code: "MONITOR_INCOMPLETE" };
        const outcome = evaluateMonitor(claim.config, claim.baseline, snapshot);
        if (!outcome.snapshot) return outcome;
        if (claim.config.evaluation.mode === "ai") {
          const result = await deps.evaluateAI(claim.config, claim.baseline, snapshot, signal);
          if (typeof result?.matched !== "boolean" || typeof result.message !== "string" || !result.message.trim() || result.message.length > 2000) throw new Error("MONITOR_MODEL_INVALID");
          // Evaluate every valid observation, but keep initial and repeated states
          // silent. The model can refine a change; it cannot fabricate extraction.
          outcome.matched = Boolean(claim.baseline && outcome.status === "changed" && result.matched);
          if (claim.baseline) outcome.message = result.message.trim();
        }
        if (!await authorize()) return { status: "could-not-check", message: "The monitor changed or was stopped.", code: "MONITOR_CANCELLED" };
        return outcome;
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        if (["MONITOR_RECONNECTION_REQUIRED", "BROWSER_LOGIN_REQUIRED"].includes(code))
          return { status: "reconnection-required", message: "Reconnect this website before checking again.", code: "MONITOR_RECONNECTION_REQUIRED" };
        return { status: "could-not-check", message: "The monitor could not finish a valid observation and evaluation. Its baseline was preserved.",
          code: signal.aborted ? "MONITOR_CANCELLED" : "MONITOR_CHECK_FAILED" };
      }
    },
    async deliverEvent(claim: ClaimedMonitorDelivery, signal: AbortSignal): Promise<MonitorDeliveryOutcome> {
      const authorize = async () => {
        if (signal.aborted || !await deps.authorizeDelivery(claim) || signal.aborted) throw new Error("MONITOR_DELIVERY_CANCELLED");
      };
      try {
        await authorize();
        const result = await deps.deliver(claim, signal, authorize);
        if (!["delivered", "failed", "uncertain"].includes(result?.status)) throw new Error("MONITOR_DELIVERY_INVALID");
        return result;
      } catch { return { status: "uncertain", message: "Notification delivery could not be confirmed. Review its destination before sending again." }; }
    },
  };
}

async function executor() {
  const [store, collector, model] = await Promise.all([import("@/db/website-monitors"), import("./website-monitor-collector"), import("./website-monitor-model")]);
  return createMonitorExecutor({ authorize: store.authorizeMonitorCheck, collect: collector.collectMonitorSnapshot,
    evaluateAI: model.evaluateMonitorWithAI, authorizeDelivery: store.authorizeMonitorDelivery, deliver: model.deliverMonitorNotification });
}
export async function executeMonitorCheck(claim: ClaimedMonitorCheck, signal: AbortSignal) { return (await executor()).executeCheck(claim, signal); }
export async function deliverMonitorEvent(claim: ClaimedMonitorDelivery, signal: AbortSignal) { return (await executor()).deliverEvent(claim, signal); }
