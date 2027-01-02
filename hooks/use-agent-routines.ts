"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createAgentRoutinesController, INITIAL_ROUTINES_SNAPSHOT } from "@/lib/agent-routines-client";
import type { RoutineProposal, RoutineSchedule } from "@/lib/agent-routine";
import type { RoutineSummary } from "@/lib/agent-routines-validation";
import type { PrivateLogin } from "@/lib/private-login";

type Controller = ReturnType<typeof createAgentRoutinesController>;
const active = new Map<string, { controller: Controller; users: number; stop: () => void }>();
function acquire(agentId: string) {
  let entry = active.get(agentId);
  if (!entry) {
    const controller = createAgentRoutinesController(agentId);
    const refresh = () => { if (document.visibilityState === "visible") void controller.refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    entry = { controller, users: 0, stop: () => { window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); controller.dispose(); } };
    active.set(agentId, entry);
    void controller.refresh();
  }
  entry.users++;
  return { controller: entry.controller, release: () => { if (--entry.users === 0) { entry.stop(); active.delete(agentId); } } };
}

export function useAgentRoutines(agentId?: string) {
  const [observed, setObserved] = useState({ agentId, snapshot: INITIAL_ROUTINES_SNAPSHOT });
  const snapshot = observed.agentId === agentId ? observed.snapshot : INITIAL_ROUTINES_SNAPSHOT;
  const current = useRef<Controller | null>(null);
  useEffect(() => {
    if (!agentId) return;
    const entry = acquire(agentId); current.current = entry.controller;
    const stop = entry.controller.subscribe((next) => setObserved({ agentId, snapshot: next }));
    return () => { current.current = null; stop(); entry.release(); };
  }, [agentId]);
  const refresh = useCallback(() => current.current?.refresh(), []);
  const save = useCallback((routine: RoutineProposal, privateLogin?: PrivateLogin | null) => current.current?.save(routine, privateLogin) ?? Promise.resolve(false), []);
  const activate = useCallback((routine: RoutineSummary, isActive: boolean) => current.current?.activate(routine, isActive) ?? Promise.resolve(false), []);
  const updateSchedule = useCallback((routine: RoutineSummary, schedule: RoutineSchedule, privateLogin?: PrivateLogin | null) =>
    current.current?.updateSchedule(routine, schedule, privateLogin) ?? Promise.resolve(false), []);
  const remove = useCallback((routine: RoutineSummary) => current.current?.remove(routine) ?? Promise.resolve(false), []);
  return { ...snapshot, loading: Boolean(agentId) && snapshot.loading, refresh, save, updateSchedule, activate, remove };
}
