import { isAgentId } from "../agent-validation";
import type { ClaimedMonitorCheck, MonitorOutcome } from "../website-monitor";
import type { ClaimedMonitorDelivery, MonitorDeliveryOutcome } from "../../db/website-monitors";
type Event = { id: string; name: string; data: { checkId: string } | { eventId: string } };
type Step = { run: (id: string, run: () => Promise<unknown>) => Promise<unknown>; sendEvent: (id: string, events: Event[]) => Promise<unknown> };
type Dependencies = {
  reserve: (now: Date) => Promise<unknown>;
  queued: () => Promise<{ checkId: string }[]>;
  pending: () => Promise<{ eventId: string }[]>;
  claim: (checkId: string) => Promise<ClaimedMonitorCheck | null>;
  execute: (claim: ClaimedMonitorCheck, signal: AbortSignal) => Promise<MonitorOutcome>;
  finish: (claim: ClaimedMonitorCheck, outcome: MonitorOutcome) => Promise<boolean>;
  recover: (checkId: string, message: string) => Promise<unknown>;
  claimDelivery: (eventId: string) => Promise<ClaimedMonitorDelivery | null>;
  deliver: (claim: ClaimedMonitorDelivery, signal: AbortSignal) => Promise<MonitorDeliveryOutcome>;
  finishDelivery: (eventId: string, executionId: string, outcome: MonitorDeliveryOutcome) => Promise<boolean>;
  recoverDelivery: (eventId: string, message: string) => Promise<unknown>;
};
export const monitorCheckEvent = (checkId: string) => ({ id: checkId, name: "aevlo/monitor.check", data: { checkId } });
export const monitorDeliveryEvent = (eventId: string) => ({ id: eventId, name: "aevlo/monitor.deliver", data: { eventId } });
function validReference(value: unknown, key: string) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && isAgentId((value as Record<string, unknown>)[key]));
}
export function createMonitorWorkflows(deps: Dependencies) {
  const recover = (checkId: string) => deps.recover(checkId, "The worker stopped before confirming this check. Its previous baseline was preserved and no observation was repeated.");
  const recoverDelivery = (eventId: string) => deps.recoverDelivery(eventId, "The worker stopped before confirming notification delivery. No external action was repeated.");
  return {
    recover, recoverDelivery,
    validCheckEvent(value: unknown): value is { checkId: string } { return validReference(value, "checkId"); },
    validDeliveryEvent(value: unknown): value is { eventId: string } { return validReference(value, "eventId"); },
    async scan(step: Step) {
      await step.run("reserve-due-monitor-checks", () => deps.reserve(new Date()));
      const checks = await step.run("load-monitor-check-outbox", deps.queued) as { checkId: string }[];
      if (checks.length) await step.sendEvent("publish-monitor-checks", checks.map(({ checkId }) => monitorCheckEvent(checkId)));
      const deliveries = await step.run("load-monitor-delivery-outbox", deps.pending) as { eventId: string }[];
      if (deliveries.length) await step.sendEvent("publish-monitor-deliveries", deliveries.map(({ eventId }) => monitorDeliveryEvent(eventId)));
      return { checks: checks.length, deliveries: deliveries.length };
    },
    async run(checkId: string, step: Pick<Step, "run">) {
      const executed = await step.run("claim-and-observe-monitor", async () => {
        const claim = await deps.claim(checkId);
        if (!claim) { await recover(checkId); return null; }
        const seconds = Math.min(900, Math.max(30, claim.config.limits.timeoutSeconds));
        const outcome = await deps.execute(claim, AbortSignal.timeout(seconds * 1000 + 120_000));
        return { claim, outcome };
      }) as { claim: ClaimedMonitorCheck; outcome: MonitorOutcome } | null;
      if (!executed) return { checkId, skipped: true };
      const claim = { ...executed.claim, scheduledFor: new Date(executed.claim.scheduledFor) };
      const saved = await step.run("record-monitor-outcome", () => deps.finish(claim, executed.outcome));
      return saved ? { checkId, status: executed.outcome.status } : { checkId, unconfirmed: true };
    },
    async deliver(eventId: string, step: Pick<Step, "run">) {
      const executed = await step.run("claim-and-deliver-monitor-notification", async () => {
        const claim = await deps.claimDelivery(eventId);
        if (!claim) { await recoverDelivery(eventId); return null; }
        const outcome = await deps.deliver(claim, AbortSignal.timeout(120_000));
        return { executionId: claim.executionId, outcome };
      }) as { executionId: string; outcome: MonitorDeliveryOutcome } | null;
      if (!executed) return { eventId, skipped: true };
      const saved = await step.run("record-monitor-delivery", () => deps.finishDelivery(eventId, executed.executionId, executed.outcome));
      return saved ? { eventId, status: executed.outcome.status } : { eventId, unconfirmed: true };
    },
  };
}
