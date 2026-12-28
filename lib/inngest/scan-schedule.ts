const scanEvents = {
  routines: "aevlo/scan.routines",
  monitors: "aevlo/scan.monitors",
  steel: "aevlo/scan.steel",
} as const;

type Scan = keyof typeof scanEvents;
type ScanEvent = { id: string; name: typeof scanEvents[Scan]; data: Record<string, never> };
export type DueScans = Record<Scan, boolean>;

// Only the standalone worker can replace the three minute triggers. An
// app-owned deployment must keep its existing scans even if it shares env.
export const compactSchedule = process.env.AEVLO_INNGEST_OWNER === "worker" &&
  process.env.AEVLO_WORKER_SCHEDULE === "compact";

export function scanTrigger(scan: Scan) {
  return compactSchedule ? { event: scanEvents[scan] } : { cron: "* * * * *" };
}

/** An idle minute costs one function invocation and no durable steps.
 * The read is safe to repeat. A lost publish acknowledgement reuses the
 * Inngest run ID, and the next minute can rediscover any outstanding rows.
 * Events request existing scans only. They never authorize browser work.
 */
export async function dispatchDueScans(runId: string, read: () => Promise<DueScans>,
  publish: (events: ScanEvent[]) => Promise<unknown>) {
  const due = await read();
  const scans = (Object.keys(scanEvents) as Scan[]).filter(scan => due[scan]);
  if (scans.length) {
    await publish(scans.map(scan => ({ id: `scan-${runId}-${scan}`, name: scanEvents[scan], data: {} })));
  }
  return { scans };
}
