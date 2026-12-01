import type { RoutineSummary } from "./agent-routines-validation";
import { isAgentId } from "./agent-validation";
import { formatRoutineHistoryCursor, routineHistoryCursor, parseRoutineRun, ROUTINE_HISTORY_RETENTION_MS, ROUTINE_RUN_STATUSES, type RoutineRunStatus, type RoutineRunSummary } from "./routine-run-validation";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export type RunsSnapshot = {
  runs: RoutineRunSummary[]; loading: boolean; busy: string | null; error: string;
  loadingMore: boolean; nextCursor: string | null;
  accepted: { routineId: string; runId: string; status: RoutineRunStatus } | null;
};
export const INITIAL_RUNS_SNAPSHOT: RunsSnapshot = { runs: [], loading: true, loadingMore: false, nextCursor: null, busy: null, error: "", accepted: null };
export const isPendingRoutineRun = (status: RoutineRunStatus) => status === "queued" || status === "running";

export function createRoutineRunsController(agentId: string, options: { fetcher?: typeof fetch; storage?: Storage; uuid?: () => string; now?: () => number } = {}) {
  const fetcher = options.fetcher ?? fetch;
  const listeners = new Set<(snapshot: RunsSnapshot) => void>();
  const identities = new Map<string, string>();
  let snapshot = INITIAL_RUNS_SNAPSHOT;
  let reading: AbortController | null = null;
  let writing: AbortController | null = null;
  let writeError = "";
  let loadedMore = false;
  const emit = (next: RunsSnapshot) => { snapshot = next; listeners.forEach((listener) => listener(next)); };
  const key = (routineId: string) => `aevlo:run-request:${agentId}:${routineId}`;
  const forget = (routineId: string) => {
    identities.delete(routineId);
    try { options.storage?.removeItem(key(routineId)); } catch { /* In-memory identity remains sufficient for this page. */ }
  };
  const identity = (routineId: string) => {
    let runId = identities.get(routineId);
    try { runId ??= options.storage?.getItem(key(routineId)) ?? undefined; } catch { /* Storage may be unavailable. */ }
    if (!isAgentId(runId)) runId = options.uuid?.() ?? crypto.randomUUID();
    identities.set(routineId, runId!);
    try { options.storage?.setItem(key(routineId), runId!); } catch { /* Preserve in memory. */ }
    return runId!;
  };
  const comesBefore = (a: Pick<RoutineRunSummary, "createdAt" | "runId">, b: Pick<RoutineRunSummary, "createdAt" | "runId">) =>
    Date.parse(a.createdAt) < Date.parse(b.createdAt) || Date.parse(a.createdAt) === Date.parse(b.createdAt) && a.runId < b.runId;
  const fetchPage = async (controller: AbortController, before?: string) => {
    const response = await fetcher(`/api/agent/routines/runs?agentId=${encodeURIComponent(agentId)}&limit=20${before ? `&before=${encodeURIComponent(before)}` : ""}`, { cache: "no-store", signal: controller.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Run status could not be loaded. Refresh to try again.");
    if (!Array.isArray(body.runs) || body.runs.length > 50) throw new Error("Run status could not be verified. Refresh to try again.");
    const parsed = body.runs.map(parseRoutineRun) as (RoutineRunSummary | null)[];
    if (parsed.some((run) => !run || run.agentId !== agentId) || new Set(parsed.map((run) => run?.runId)).size !== parsed.length) throw new Error("Run status could not be verified. Refresh to try again.");
    const runs = parsed as RoutineRunSummary[];
    const boundary = before ? routineHistoryCursor(before) : null;
    if (runs.some((run, index) => index > 0 && !comesBefore(run, runs[index - 1]) || boundary && !comesBefore(run, boundary)))
      throw new Error("Routine history order could not be verified. Refresh to try again.");
    const nextCursor = body.nextCursor ?? null;
    if (!(nextCursor === null || routineHistoryCursor(nextCursor) && runs.length && nextCursor === formatRoutineHistoryCursor(runs[runs.length - 1])) || nextCursor === before)
      throw new Error("Routine history could not be verified. Refresh to try again.");
    return { runs, nextCursor: nextCursor as string | null, boundary };
  };
  const readPage = async (before?: string) => {
    if (reading || writing) return;
    const controller = new AbortController(); reading = controller;
    if (before) emit({ ...snapshot, loadingMore: true, error: "" });
    try {
      const page = await fetchPage(controller, before);
      if (controller.signal.aborted) return;
      const { runs, nextCursor } = page;
      const overlaps = runs.some((run) => snapshot.runs.some((previous) => previous.runId === run.runId));
      const preserveOlder = before || loadedMore && overlaps;
      const combined = new Map<string, RoutineRunSummary>();
      if (preserveOlder) snapshot.runs.forEach((run) => combined.set(run.runId, run));
      runs.forEach((run) => combined.set(run.runId, run));
      const verified = new Map(runs.map((run) => [run.runId, run]));
      if (!before && preserveOlder) {
        // Completion leaves createdAt unchanged. Poll pending receipts on loaded
        // older pages too, without repeatedly downloading immutable terminal pages.
        const pages = [page];
        const covers = (candidate: typeof page, run: RoutineRunSummary) => (!candidate.boundary || comesBefore(run, candidate.boundary)) &&
          (!candidate.nextCursor || candidate.runs.length > 0 && !comesBefore(run, candidate.runs[candidate.runs.length - 1]));
        for (const [index, previous] of snapshot.runs.entries()) {
          if (!isPendingRoutineRun(previous.status) || verified.has(previous.runId)) continue;
          let covered = pages.some((candidate) => covers(candidate, previous));
          let cursor = index > 0 ? formatRoutineHistoryCursor(snapshot.runs[index - 1]) : undefined;
          while (!covered) {
            const refreshed = await fetchPage(controller, cursor);
            if (controller.signal.aborted) return;
            pages.push(refreshed);
            refreshed.runs.forEach((run) => { verified.set(run.runId, run); if (combined.has(run.runId)) combined.set(run.runId, run); });
            covered = covers(refreshed, previous);
            cursor = refreshed.nextCursor ?? undefined;
          }
          // An absent receipt is removed only after the verified page range
          // covers its full timestamp/UUID tuple, including same-time ties.
          if (!verified.has(previous.runId)) combined.delete(previous.runId);
        }
      }
      if (controller.signal.aborted) return;
      for (const run of verified.values()) {
        let saved = identities.get(run.routineId);
        try { saved ??= options.storage?.getItem(key(run.routineId)) ?? undefined; } catch { /* In memory only. */ }
        if (saved === run.runId) writeError = "";
        if (saved === run.runId && !isPendingRoutineRun(run.status)) forget(run.routineId);
      }
      const acceptedRun = snapshot.accepted && verified.get(snapshot.accepted.runId);
      if (before) loadedMore = true;
      else if (!preserveOlder) loadedMore = false;
      const cutoff = (options.now?.() ?? Date.now()) - ROUTINE_HISTORY_RETENTION_MS;
      const ordered = Array.from(combined.values()).filter((run) => isPendingRoutineRun(run.status) || Date.parse(run.finishedAt || run.createdAt) > cutoff)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.runId.localeCompare(a.runId));
      emit({ ...snapshot, runs: ordered, loading: false, loadingMore: false, nextCursor: before || !preserveOlder ? nextCursor : snapshot.nextCursor,
        error: writeError, accepted: acceptedRun ? null : snapshot.accepted });
    } catch (error) {
      if (!controller.signal.aborted) emit({ ...snapshot, loading: false, loadingMore: false, error: error instanceof Error ? error.message : "Run status could not be loaded." });
    } finally { if (reading === controller) reading = null; }
  };
  const refresh = () => readPage();
  const loadMore = () => snapshot.nextCursor ? readPage(snapshot.nextCursor) : Promise.resolve();
  const runNow = async (routine: RoutineSummary) => {
    if (writing || snapshot.runs.some((run) => run.routineId === routine.routineId && isPendingRoutineRun(run.status)) ||
      snapshot.accepted?.routineId === routine.routineId && isPendingRoutineRun(snapshot.accepted.status)) return false;
    const runId = identity(routine.routineId);
    reading?.abort(); reading = null;
    const controller = new AbortController(); writing = controller;
    writeError = "";
    emit({ ...snapshot, loading: false, busy: routine.routineId, error: "" });
    try {
      const response = await fetcher("/api/agent/routines/run", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ agentId, routineId: routine.routineId, expectedVersion: routine.version, runId }) });
      const body = await response.json();
      if (controller.signal.aborted) return false;
      if (!response.ok) {
        // Known validation/conflict responses did not enqueue this identity.
        // Unknown outcomes retain it across retries and page reloads.
        if ([400, 401, 404, 409].includes(response.status)) forget(routine.routineId);
        throw new Error(typeof body.error === "string" ? body.error : "The run request was not confirmed. Refresh before trying again.");
      }
      if (body.run?.runId !== runId || !ROUTINE_RUN_STATUSES.includes(body.run.status)) throw new Error("The run request was not confirmed. Refresh before trying again.");
      if (!isPendingRoutineRun(body.run.status)) forget(routine.routineId);
      emit({ ...snapshot, accepted: { routineId: routine.routineId, runId, status: body.run.status } });
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        writeError = error instanceof Error ? error.message : "The run request was not confirmed. Refresh before trying again.";
        emit({ ...snapshot, error: writeError });
      }
      return false;
    } finally {
      if (writing === controller) { writing = null; emit({ ...snapshot, busy: null }); void refresh(); }
    }
  };
  return {
    refresh, loadMore, runNow, getSnapshot: () => snapshot,
    subscribe(listener: (snapshot: RunsSnapshot) => void) { listeners.add(listener); listener(snapshot); return () => { listeners.delete(listener); }; },
    dispose() { reading?.abort(); writing?.abort(); reading = null; writing = null; listeners.clear(); },
  };
}
