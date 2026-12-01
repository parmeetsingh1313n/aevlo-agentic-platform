"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createRoutineRunsController, INITIAL_RUNS_SNAPSHOT, isPendingRoutineRun } from "@/lib/routine-runs-client";
import type { RoutineSummary } from "@/lib/agent-routines-validation";

export function useRoutineRuns(agentId?: string) {
  const current = useRef<ReturnType<typeof createRoutineRunsController> | null>(null);
  const [observed, setObserved] = useState({ agentId, snapshot: INITIAL_RUNS_SNAPSHOT });
  useEffect(() => {
    if (!agentId) return;
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { /* Browser privacy settings may disable storage. */ }
    const controller = createRoutineRunsController(agentId, { storage }); current.current = controller;
    const stop = controller.subscribe((snapshot) => setObserved({ agentId, snapshot }));
    const refresh = () => { if (document.visibilityState === "visible") void controller.refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      refresh();
      const snapshot = controller.getSnapshot();
      timer = setTimeout(poll, snapshot.accepted || snapshot.runs.some((run) => isPendingRoutineRun(run.status)) ? 5_000 : 30_000);
    };
    poll();
    return () => { clearTimeout(timer); stop(); controller.dispose(); current.current = null; window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [agentId]);
  const refresh = useCallback(() => current.current?.refresh(), []);
  const loadMore = useCallback(() => current.current?.loadMore(), []);
  const runNow = useCallback((routine: RoutineSummary) => current.current?.runNow(routine) ?? Promise.resolve(false), []);
  return { ...(observed.agentId === agentId ? observed.snapshot : INITIAL_RUNS_SNAPSHOT), refresh, loadMore, runNow };
}
