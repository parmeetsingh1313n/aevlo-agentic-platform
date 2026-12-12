"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isAgentId } from "@/lib/agent-validation";
import { normalizeMonitorSnapshot, parseMonitorConfig, type MonitorConfig, type MonitorSummary, type MonitorCheckSummary } from "@/lib/website-monitor";

type State = { monitors: MonitorSummary[]; loading: boolean; error: string; busy: string | null; checks: Record<string, MonitorCheckSummary[]> };
const initial: State = { monitors: [], loading: true, error: "", busy: null, checks: {} };
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const timestamp = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
function parseCheck(value: unknown, monitorId: string): MonitorCheckSummary | null {
  const row = object(value);
  if (!row || !isAgentId(row.checkId) || row.monitorId !== monitorId ||
    !["queued", "running", "cancelled", "unchanged", "changed", "could-not-check", "reconnection-required"].includes(String(row.status)) ||
    !timestamp(row.scheduledFor) || ![row.startedAt, row.finishedAt].every(value => value === null || timestamp(value)) ||
    ![row.message, row.code].every(value => value === null || typeof value === "string") ||
    !(row.deliveryStatus === undefined || row.deliveryStatus === null || typeof row.deliveryStatus === "string") ||
    !(row.deliveryMessage === undefined || row.deliveryMessage === null || typeof row.deliveryMessage === "string" && row.deliveryMessage.length <= 16_000)) return null;
  return row as MonitorCheckSummary;
}
function parseSummary(value: unknown, agentId: string): MonitorSummary | null {
  const row = object(value);
  if (!row || !isAgentId(row.monitorId) || row.agentId !== agentId || !isAgentId(row.version) || typeof row.name !== "string" ||
    typeof row.isActive !== "boolean" || typeof row.previewReady !== "boolean" || !(row.nextCheckAt === null || typeof row.nextCheckAt === "string" && Number.isFinite(Date.parse(row.nextCheckAt)))) return null;
  const config = parseMonitorConfig(row.config);
  if (!config || row.name !== config.name || !(row.routineId === null || isAgentId(row.routineId))) return null;
  const baseline = row.baseline === null ? null : normalizeMonitorSnapshot(config, row.baseline);
  const previewSnapshot = row.previewSnapshot == null ? null : normalizeMonitorSnapshot(config, row.previewSnapshot);
  const lastCheck = row.lastCheck === null ? null : parseCheck(row.lastCheck, row.monitorId);
  if (row.baseline !== null && !baseline || row.previewSnapshot != null && !previewSnapshot || row.lastCheck !== null && !lastCheck) return null;
  return { ...row, config, baseline, previewSnapshot, lastCheck } as MonitorSummary;
}

/** One owned request lifecycle retains confirmed rows while reporting failures. */
export function useWebsiteMonitors(agentId?: string) {
  const [observed, setObserved] = useState<{ agentId?: string; state: State }>({ agentId, state: initial });
  const state = observed.agentId === agentId ? observed.state : initial;
  const active = useRef<AbortController | null>(null);
  const historyRequests = useRef(new Map<string, AbortController>());
  const busy = useRef(false);
  const update = useCallback((change: (current: State) => State) => setObserved(current => ({ agentId,
    state: change(current.agentId === agentId ? current.state : initial) })), [agentId]);
  const refresh = useCallback(async () => {
    if (!agentId || busy.current) return;
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    try {
      const response = await fetch(`/api/agent/monitors?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store", signal: controller.signal });
      const body = object(await response.json());
      if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "Website monitoring could not be loaded.");
      const rows = Array.isArray(body?.monitors) ? body.monitors.map(value => parseSummary(value, agentId)) : null;
      if (!rows || rows.some(row => !row) || new Set(rows.map(row => row?.monitorId)).size !== rows.length) throw new Error("The monitor list could not be verified. Refresh to try again.");
      if (!controller.signal.aborted) update(current => ({ ...current, monitors: rows as MonitorSummary[], loading: false, error: "" }));
    } catch (error) {
      if (!controller.signal.aborted) update(current => ({ ...current, loading: false, error: error instanceof Error ? error.message : "Website monitoring could not be loaded." }));
    } finally { if (active.current === controller) active.current = null; }
  }, [agentId, update]);
  useEffect(() => {
    if (!agentId) return;
    void refresh();
    const visibleRefresh = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", visibleRefresh);
    const timer = window.setInterval(visibleRefresh, 15_000);
    const requests = historyRequests.current;
    return () => {
      active.current?.abort(); active.current = null; busy.current = false;
      requests.forEach(controller => controller.abort()); requests.clear();
      window.removeEventListener("focus", visibleRefresh); window.clearInterval(timer);
    };
  }, [agentId, refresh]);
  const mutate = useCallback(async (method: "POST" | "PATCH" | "DELETE", payload: { monitorId?: string; [key: string]: unknown }, key: string) => {
    if (!agentId || busy.current) return false;
    busy.current = true; active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    update(current => ({ ...current, loading: false, busy: key, error: "" }));
    try {
      const response = await fetch("/api/agent/monitors", { method, cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, ...payload }) });
      const body = object(await response.json());
      if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "The monitoring change could not be confirmed. Refresh to check its saved state.");
      if (controller.signal.aborted) return false;
      if (method === "DELETE") {
        if (body?.deleted !== true || body.monitorId !== payload.monitorId) throw new Error("The monitor deletion could not be verified.");
        update(current => ({ ...current, monitors: current.monitors.filter(row => row.monitorId !== body.monitorId) }));
      } else if (body?.check) {
        const check = object(body.check);
        if (!check || !isAgentId(check.checkId) || check.monitorId !== payload.monitorId || !["queued", "running"].includes(String(check.status))) throw new Error("The check request could not be verified. Refresh its history before trying again.");
      } else {
        const monitor = parseSummary(body?.monitor, agentId);
        if (!monitor || payload.monitorId && monitor.monitorId !== payload.monitorId) throw new Error("The saved monitor could not be verified. Refresh to check its saved state.");
        update(current => ({ ...current, monitors: [monitor, ...current.monitors.filter(row => row.monitorId !== monitor.monitorId)] }));
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) update(current => ({ ...current, error: error instanceof Error ? error.message : "The monitoring change could not be completed." }));
      return false;
    } finally {
      if (active.current === controller) { busy.current = false; active.current = null; update(current => ({ ...current, busy: null })); }
    }
  }, [agentId, update]);
  const history = useCallback(async (monitorId: string) => {
    if (!agentId || busy.current) return;
    historyRequests.current.get(monitorId)?.abort();
    const controller = new AbortController(); historyRequests.current.set(monitorId, controller);
    try {
      const response = await fetch(`/api/agent/monitors?agentId=${encodeURIComponent(agentId)}&monitorId=${encodeURIComponent(monitorId)}`, { cache: "no-store", signal: controller.signal });
      const body = object(await response.json());
      if (!response.ok || !Array.isArray(body?.checks)) throw new Error(typeof body?.error === "string" ? body.error : "Check history could not be loaded.");
      const checks = body.checks.map(value => parseCheck(value, monitorId));
      if (checks.some(check => !check) || new Set(checks.map(check => check?.checkId)).size !== checks.length) throw new Error("Check history could not be verified. Close and reopen it to try again.");
      if (!controller.signal.aborted) update(current => ({ ...current, checks: { ...current.checks, [monitorId]: checks as MonitorCheckSummary[] } }));
    } catch (error) { if (!controller.signal.aborted) update(current => ({ ...current, error: error instanceof Error ? error.message : "Check history could not be loaded." })); }
    finally { if (historyRequests.current.get(monitorId) === controller) historyRequests.current.delete(monitorId); }
  }, [agentId, update]);
  return { ...state, loading: Boolean(agentId) && state.loading, refresh, history,
    create: (config: MonitorConfig, conversion?: { routineId: string; expectedVersion: string }) => mutate("POST", { config, ...conversion }, "create"),
    edit: (monitor: MonitorSummary, config: MonitorConfig) => mutate("PATCH", { monitorId: monitor.monitorId, expectedVersion: monitor.version, action: "edit", config }, monitor.monitorId),
    action: (monitor: MonitorSummary, action: "preview" | "activate" | "pause" | "check-now") => mutate("PATCH", { monitorId: monitor.monitorId, expectedVersion: monitor.version, action }, monitor.monitorId),
    remove: (monitor: MonitorSummary) => mutate("DELETE", { monitorId: monitor.monitorId, expectedVersion: monitor.version }, monitor.monitorId),
  };
}
