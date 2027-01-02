import { parseRoutineProposal, type RoutineProposal, type RoutineSchedule } from "./agent-routine";
import { routineScheduleUpdateProposal } from "./routine-schedule-editor";
import { sameRoutineBrowser, sameRoutineSchedule, type RoutineSummary } from "./agent-routines-validation";
import { isAgentId, isAgentVersion } from "./agent-validation";
import { routineFeedbackDraft, type RoutineFeedbackEvent } from "./agent-routine-feedback-client";
import type { PrivateLogin } from "./private-login";

export type RoutinesSnapshot = {
  routines: RoutineSummary[];
  loading: boolean;
  busy: { routineId: string; action: "create" | "update" | "activate" | "delete" } | null;
  error: string;
  savedProposals: Record<string, string>;
  editFeedback?: RoutineFeedbackEvent;
};
export const INITIAL_ROUTINES_SNAPSHOT: RoutinesSnapshot = { routines: [], loading: true, busy: null, error: "", savedProposals: {} };

function loginSaveError(code: string) {
  switch (code) {
    case "INVALID_PRIVATE_LOGIN": return "Check the sign-in website, username and password.";
    case "PRIVATE_LOGIN_UNAVAILABLE": return "Private login storage is unavailable. Check the server encryption settings or save without a login.";
    case "ROUTINE_CONFLICT": return "The routine changed while you were editing it. Refresh before saving the login.";
    case "ROUTINE_TOOLS_NOT_READY": return "Enable and connect all required integrations before saving.";
    case "INVALID_ROUTINE_SCHEDULE": return "Choose a valid schedule with a future run.";
    default: return "The private login change could not be confirmed. Refresh your routines to check the saved state.";
  }
}

export function parseRoutineSummary(value: unknown): RoutineSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!isAgentId(row.routineId) || !isAgentId(row.agentId) || !isAgentVersion(row.version) ||
    row.hasPrivateLogin !== undefined && typeof row.hasPrivateLogin !== "boolean" ||
    typeof row.isActive !== "boolean" || typeof row.createdAt !== "string" || !Number.isFinite(Date.parse(row.createdAt)) ||
    !(row.nextRunAt === null || typeof row.nextRunAt === "string" && Number.isFinite(Date.parse(row.nextRunAt)))) return null;
  const proposal = parseRoutineProposal({ id: row.routineId, name: row.name, goal: row.goal, instructions: row.instructions, schedule: row.schedule, tools: row.tools, ...(row.browser !== undefined ? { browser: row.browser } : {}) });
  if (!proposal || row.hasPrivateLogin && !proposal.browser) return null;
  return { routineId: row.routineId, agentId: row.agentId, version: row.version, isActive: row.isActive, createdAt: row.createdAt,
    ...(row.hasPrivateLogin === undefined ? {} : { hasPrivateLogin: row.hasPrivateLogin }),
    nextRunAt: row.nextRunAt as string | null, name: proposal.name, goal: proposal.goal, instructions: proposal.instructions, schedule: proposal.schedule, tools: proposal.tools, ...(proposal.browser ? { browser: proposal.browser } : {}) };
}

export function parseAgentRoutines(value: unknown, agentId: string): RoutineSummary[] {
  const body = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (!Array.isArray(body.routines)) throw new Error("We couldn’t read your routines. Refresh to try again.");
  const rows = body.routines.map(parseRoutineSummary);
  if (rows.some((row) => !row || row.agentId !== agentId) || new Set(rows.map((row) => row?.routineId)).size !== rows.length) {
    throw new Error("We couldn’t read your routines. Refresh to try again.");
  }
  return rows as RoutineSummary[];
}

/** Cards and the Schedule tab share confirmed saves and one request lifecycle. */
export function createAgentRoutinesController(agentId: string, fetcher: typeof fetch = fetch) {
  let snapshot = INITIAL_ROUTINES_SNAPSHOT;
  let request: AbortController | null = null;
  const listeners = new Set<(next: RoutinesSnapshot) => void>();
  const emit = (next: RoutinesSnapshot) => { snapshot = next; listeners.forEach((receive) => receive(next)); };
  const upsert = (routine: RoutineSummary) => [routine, ...snapshot.routines.filter((item) => item.routineId !== routine.routineId)];
  const refresh = async () => {
    if (request || snapshot.busy) return;
    const controller = new AbortController(); request = controller;
    emit({ ...snapshot, loading: true, error: "" });
    try {
      const response = await fetcher(`/api/agent/routines?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "We couldn’t read your routines. Refresh to try again.");
      const routines = parseAgentRoutines(body, agentId);
      if (!controller.signal.aborted) emit({ ...snapshot, routines, loading: false,
        savedProposals: Object.fromEntries(Object.entries(snapshot.savedProposals).filter(([, id]) => routines.some((item) => item.routineId === id))) });
    } catch (error) {
      if (!controller.signal.aborted) emit({ ...snapshot, loading: false, error: error instanceof Error ? error.message : "We couldn’t read your routines. Refresh to try again." });
    } finally { if (request === controller) request = null; }
  };
  const mutate = async (action: NonNullable<RoutinesSnapshot["busy"]>["action"], routineId: string, payload: object, proposalId?: string, editProposal?: RoutineProposal, scheduleIntent?: RoutineSchedule, routineIntent?: RoutineProposal): Promise<boolean> => {
    if (snapshot.busy) return false;
    request?.abort();
    const controller = new AbortController(); request = controller;
    emit({ ...snapshot, loading: false, busy: { routineId, action }, error: "", editFeedback: undefined });
    let failureCode = "ROUTINE_UPDATE_UNCONFIRMED";
    const changingLogin = "privateLogin" in payload && payload.privateLogin !== undefined;
    try {
      const response = await fetcher("/api/agent/routines", { method: action === "create" ? "POST" : action === "delete" ? "DELETE" : "PATCH",
        headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal, body: JSON.stringify({ agentId, ...payload }) });
      const body = await response.json();
      if (controller.signal.aborted) return false;
      if (!response.ok) {
        failureCode = typeof body.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(body.code) ? body.code : "ROUTINE_UPDATE_FAILED";
        const current = response.status === 409 ? parseRoutineSummary(body.routine) : null;
        if (current?.agentId === agentId) emit({ ...snapshot, routines: upsert(current) });
        else if (response.status === 409 && body.code === "ROUTINE_CONFLICT") {
          // A read can reconcile a conflicting write; never repeat the mutation.
          try {
            const latest = await fetcher(`/api/agent/routines?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store", signal: controller.signal });
            if (latest.ok) {
              const routines = parseAgentRoutines(await latest.json(), agentId);
              if (!controller.signal.aborted) emit({ ...snapshot, routines });
            }
          } catch { /* Preserve the original conflict and the user's draft. */ }
        }
        throw new Error(typeof body.error === "string" ? body.error : "We couldn’t save this change. Refresh the routines before trying again.");
      }
      if (action === "delete") {
        if (body.deleted !== true || body.routineId !== routineId) throw new Error("The deletion could not be verified. Refresh your routines before trying again.");
        emit({ ...snapshot, routines: snapshot.routines.filter((item) => item.routineId !== routineId),
          savedProposals: Object.fromEntries(Object.entries(snapshot.savedProposals).filter(([, id]) => id !== routineId)) });
      } else {
        const routine = parseRoutineSummary(body.routine);
        if (!routine || routine.agentId !== agentId || routine.routineId !== routineId) throw new Error("The saved routine could not be verified. Refresh your routines before trying again.");
        if (scheduleIntent && !sameRoutineSchedule(routine.schedule, scheduleIntent)) throw new Error("The saved schedule did not match your changes. Refresh the routine to check its saved state.");
        if (routineIntent && !sameRoutineBrowser(routine.browser, routineIntent.browser)) throw new Error("The saved browser settings did not match your reviewed draft. Refresh the routine to check its saved state.");
        if (changingLogin && Boolean(routine.hasPrivateLogin) !== Boolean(payload.privateLogin)) throw new Error("The private login change could not be confirmed. Refresh your routines to check its saved state.");
        emit({ ...snapshot, routines: upsert(routine), savedProposals: proposalId ? { ...snapshot.savedProposals, [proposalId]: routine.routineId } : snapshot.savedProposals });
      }
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        // Never forward error text from a request carrying private fields into chat feedback.
        const message = changingLogin ? loginSaveError(failureCode)
          : (error instanceof Error ? error.message : "The change could not be verified. Refresh your routines before trying again.").slice(0, 1000);
        emit({ ...snapshot, error: message, ...(editProposal && !changingLogin ? { editFeedback: { agentId, routineId, proposalId: editProposal.id,
          feedback: { draft: routineFeedbackDraft(editProposal), issues: [{ severity: "error", code: failureCode, message }] } } } : {}) });
      }
      return false;
    } finally { if (request === controller) { request = null; emit({ ...snapshot, busy: null }); } }
  };
  const save = (proposal: RoutineProposal, privateLogin?: PrivateLogin | null) => {
    const { edit, ...routine } = proposal;
    const routineId = edit?.routineId ?? routine.id;
    if ((!edit && snapshot.routines.some((item) => item.routineId === routineId)) || snapshot.savedProposals[proposal.id]) return Promise.resolve(true);
    return edit ? mutate("update", routineId, { routineId, expectedVersion: edit.expectedVersion, routine, privateLogin }, proposal.id, proposal, undefined, proposal)
      : mutate("create", routineId, { routine, privateLogin }, proposal.id, undefined, undefined, proposal);
  };
  return {
    getSnapshot: () => snapshot, refresh, save,
    updateSchedule: (routine: RoutineSummary, schedule: RoutineSchedule, privateLogin?: PrivateLogin | null) => {
      const proposal = routineScheduleUpdateProposal(routine, schedule);
      return mutate("update", routine.routineId, { routineId: routine.routineId, expectedVersion: routine.version, routine: proposal, privateLogin }, undefined, undefined, schedule, proposal);
    },
    activate: (routine: RoutineSummary, isActive: boolean) => mutate("activate", routine.routineId, { routineId: routine.routineId, expectedVersion: routine.version, isActive }),
    remove: (routine: RoutineSummary) => mutate("delete", routine.routineId, { routineId: routine.routineId, expectedVersion: routine.version }),
    subscribe(receive: (next: RoutinesSnapshot) => void) { listeners.add(receive); receive(snapshot); return () => { listeners.delete(receive); }; },
    dispose() { request?.abort(); request = null; listeners.clear(); },
  };
}
