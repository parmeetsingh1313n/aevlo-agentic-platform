"use client";

import { useState } from "react";
import { CalendarClock, Pencil, Play, Power, RefreshCw, Trash2 } from "lucide-react";
import { BrandLoader, LoadingMark } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useRoutineRuns } from "@/hooks/use-routine-runs";
import { isPendingRoutineRun } from "@/lib/routine-runs-client";
import type { RoutineRunStatus, RoutineRunSummary } from "@/lib/routine-run-validation";
import type { RoutineSummary } from "@/lib/agent-routines-validation";
import { formatRoutineSchedule } from "./agent-routine-card";
import type { RoutineSchedule } from "@/lib/agent-routine";
import { routineSignInNote, withRoutineSignInNote } from "@/lib/credential-privacy";
import type { PrivateLogin } from "@/lib/private-login";
import { useRoutinePrivateLogin } from "./routine-private-login";
import { sameRoutineSchedule } from "@/lib/agent-routines-validation";
import { routineScheduleIssues } from "@/lib/routine-schedule-editor";
import { RoutineScheduleEditor, RoutineWeekdayBoxes } from "./routine-schedule-editor";
import { WebsiteMonitors } from "./website-monitors";

type ConfirmAction = { routine: RoutineSummary; kind: "delete" | "activate" | "run" };
type SaveSchedule = (routine: RoutineSummary, schedule: RoutineSchedule, privateLogin?: PrivateLogin | null) => Promise<boolean>;

const runLabels: Record<RoutineRunStatus, string> = { queued: "Queued", running: "Running", succeeded: "Completed", blocked: "Needs attention", failed: "Failed", uncertain: "Check connected service", cancelled: "Cancelled" };

export function RoutineRunFeedback({ run }: { run: Pick<RoutineRunSummary, "status"> & Partial<RoutineRunSummary> }) {
  return <div role="status" aria-live="polite" className="mt-3 text-xs leading-5">
    <p className="flex items-center gap-2 font-medium">{isPendingRoutineRun(run.status) && <LoadingMark />}{runLabels[run.status]}{run.trigger && <span className="font-normal text-muted-foreground">· {run.trigger === "manual" ? "Run now" : "Scheduled"}</span>}</p>
    {run.status === "queued" && <p className="mt-1 text-muted-foreground">Waiting for the background worker. You can leave this page.</p>}
    {run.error && <p className="mt-1 wrap-anywhere text-muted-foreground">{run.error}</p>}
    {run.response && <details className="mt-1"><summary className="min-h-11 cursor-pointer py-3">View latest result</summary><p className="whitespace-pre-wrap wrap-anywhere">{run.response}</p></details>}
  </div>;
}

export function formatNextRoutineRun(routine: RoutineSummary): string {
  if (!routine.nextRunAt) return "No future run time";
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: routine.schedule.timezone }).format(new Date(routine.nextRunAt));
}

export function RoutineList({ routines, disabled, editDisabled = false, runs = [], accepted, onEdit, onConfirm, onScheduleSave }: { routines: RoutineSummary[]; disabled: boolean; editDisabled?: boolean;
  runs?: RoutineRunSummary[]; accepted?: { routineId: string; status: RoutineRunStatus } | null;
  onEdit: (routine: RoutineSummary) => void; onConfirm: (value: ConfirmAction) => void; onScheduleSave?: SaveSchedule }) {
  return <ul className="mt-3 divide-y divide-border">
    {routines.map((routine) => { const run = accepted?.routineId === routine.routineId ? accepted : runs.find((run) => run.routineId === routine.routineId);
      return <RoutineListItem key={`${routine.routineId}:${routine.version}`} routine={routine} run={run} disabled={disabled} editDisabled={editDisabled} onEdit={onEdit} onConfirm={onConfirm} onScheduleSave={onScheduleSave} />;
    })}
  </ul>;
}

function RoutineListItem({ routine, run, disabled, editDisabled, onEdit, onConfirm, onScheduleSave }: { routine: RoutineSummary; run?: Pick<RoutineRunSummary, "status"> & Partial<RoutineRunSummary>; disabled: boolean; editDisabled: boolean;
  onEdit: (routine: RoutineSummary) => void; onConfirm: (value: ConfirmAction) => void; onScheduleSave?: SaveSchedule }) {
  const [local, setLocal] = useState<{ schedule: RoutineSchedule; edited: boolean }>({ schedule: routine.schedule, edited: false });
  const [savingSchedule, setSavingSchedule] = useState(false);
  const schedule = local.edited ? local.schedule : routine.schedule;
  const changed = !sameRoutineSchedule(schedule, routine.schedule);
  const pending = Boolean(run && isPendingRoutineRun(run.status));
  const locked = disabled || savingSchedule || editDisabled;
  const login = useRoutinePrivateLogin({ disabled: locked, saved: routine.hasPrivateLogin, active: routine.isActive,
    website: routine.browser?.binding?.websiteUrl, steel: routine.browser?.provider === "steel" });
  const issues = changed ? routineScheduleIssues(schedule) : [];
  const saveSchedule = async () => {
    if (!onScheduleSave || issues.length || locked || login.invalid) return;
    setSavingSchedule(true);
    try {
      if (await onScheduleSave(routine, schedule, login.read())) {
        login.reset();
        setLocal({ schedule, edited: false });
      }
    }
    finally { setSavingSchedule(false); }
  };
  return <li data-saved-routine-id={routine.routineId} className="py-4">
      <div className="flex items-start justify-between gap-3"><h4 className="min-w-0 text-[13px] font-semibold wrap-anywhere">{routine.name}</h4><p className="shrink-0 text-xs text-muted-foreground">{routine.isActive ? "Active" : "Inactive"}</p></div>
      <p className="mt-2 text-xs leading-5 text-muted-foreground wrap-anywhere">{routine.goal}</p>
      <p className="mt-3 text-xs leading-5">{formatRoutineSchedule(schedule)} · {schedule.time}</p>
      {routine.browser && <p className="mt-1 text-xs leading-5 text-muted-foreground">{routine.browser.provider === "steel" ? "Cloud Steel" : "Local Playwright"} · {routine.browser.maxActions} planning/actions · {routine.browser.timeoutSeconds} seconds</p>}
      <p className="mt-1 text-xs leading-5 text-muted-foreground">Next scheduled run: {formatNextRoutineRun(routine)}<br />{routine.schedule.timezone}</p>
      {onScheduleSave ? <RoutineScheduleEditor schedule={schedule} showPreview={changed} disabled={locked} onChange={(value) => setLocal({ schedule: value, edited: true })} /> : <RoutineWeekdayBoxes schedule={schedule} />}
      {routine.browser && onScheduleSave && login.editor}
      {(changed || login.changed) && <div className="mt-3">
        {changed && <p className="text-xs leading-5 text-muted-foreground">Schedule changes are not saved yet.</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" className="min-h-11 text-xs" disabled={locked || login.invalid || Boolean(issues.length)} onClick={() => void saveSchedule()}>{savingSchedule ? "Saving…" : login.changed ? "Save changes" : "Save schedule"}</Button>
          <Button type="button" variant="ghost" className="min-h-11 text-xs" disabled={savingSchedule} onClick={() => {
            login.reset();
            setLocal({ schedule: routine.schedule, edited: false });
          }}>Cancel changes</Button>
        </div>
        {issues.filter((message) => message.startsWith("This schedule has no future run")).map((message) => <p key={message} role="alert" className="mt-2 text-xs leading-5 text-destructive">{message}</p>)}
      </div>}
      {run && <RoutineRunFeedback run={run} />}
      <details className="mt-3 text-xs leading-5">
        <summary className="min-h-11 cursor-pointer py-3 font-medium">View routine details</summary>
        <p className="mt-1 font-medium">Instructions</p><p className="mt-1 whitespace-pre-wrap wrap-anywhere">{withRoutineSignInNote(routine.instructions, "")}</p>
        {routineSignInNote(routine.instructions) && <>
          <p className="mt-3 font-medium">Sign-in note</p>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{routineSignInNote(routine.instructions)}</p>
        </>}
        <p className="mt-3 font-medium">Required tools</p><p className="mt-1 wrap-anywhere">{routine.tools.map((tool) => tool.name).join(", ") || "None"}</p>
        <p className="mt-3 text-muted-foreground">Starts {routine.schedule.startDate}</p>
        {routine.schedule.endDate && <p className="mt-1 text-muted-foreground">Ends {routine.schedule.endDate}</p>}
      </details>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11 text-xs" disabled={disabled || pending} aria-label={`Run ${routine.name} now`} onClick={() => onConfirm({ routine, kind: "run" })}><Play size={13} aria-hidden="true" />Run now</Button>
        <Button type="button" variant="outline" className="min-h-11 text-xs" disabled={disabled || editDisabled} aria-label={`Edit ${routine.name}`} onClick={() => onEdit(routine)}><Pencil size={13} aria-hidden="true" />Edit</Button>
        <Button type="button" variant="outline" className="min-h-11 text-xs" disabled={disabled} aria-label={`${routine.isActive ? "Deactivate" : "Activate"} ${routine.name}`} onClick={() => onConfirm({ routine, kind: "activate" })}><Power size={13} aria-hidden="true" />{routine.isActive ? "Deactivate" : "Activate"}</Button>
        <Button type="button" variant="ghost" className="min-h-11 text-xs text-destructive" disabled={disabled} aria-label={`Delete ${routine.name}`} onClick={() => onConfirm({ routine, kind: "delete" })}><Trash2 size={13} aria-hidden="true" />Delete</Button>
      </div>
    </li>;
}

export function ScheduleTab({ agentId, editDisabled = false, editDisabledReason = "" }: { agentId?: string; editDisabled?: boolean; editDisabledReason?: string }) {
  const { routines, loading, busy, error, refresh, activate, remove, updateSchedule } = useAgentRoutines(agentId);
  const execution = useRoutineRuns(agentId);
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  // Refresh on window focus also sets loading, even for a confirmed empty list.
  const [loadedAgent, setLoadedAgent] = useState<string>();
  if (!loading && loadedAgent !== agentId) setLoadedAgent(agentId);
  const { visible, ref } = useLoadingCycle(loading && !routines.length && loadedAgent !== agentId);
  const blocked = visible || loading || Boolean(busy) || Boolean(execution.busy);
  const runningNow = confirmation?.kind === "run";
  const deleting = confirmation?.kind === "delete";
  const verb = runningNow ? "Run" : deleting ? "Delete" : confirmation?.routine.isActive ? "Deactivate" : "Activate";
  const confirm = async () => {
    if (!confirmation) return;
    const okay = runningNow ? await execution.runNow(confirmation.routine) : confirmation.kind === "delete" ? await remove(confirmation.routine) : await activate(confirmation.routine, !confirmation.routine.isActive);
    if (okay) setConfirmation(null);
  };
  return <div>
    <div className={visible ? "relative min-h-44" : undefined}>
      <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">Recurring work</h3><Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Refresh routines" disabled={blocked || !agentId} onClick={() => { void refresh(); void execution.refresh(); }}><RefreshCw size={15} aria-hidden="true" /></Button></div>
      <p className="mt-1.5 text-xs leading-5 text-muted-foreground">Create a routine in chat. Pick its days, time, repeat interval, and time zone here.</p>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">Active routines run in the background at their saved schedule. Run now executes a saved routine once, including when it is inactive.</p>
      {visible && <BrandLoader ref={ref} variant="cover" label="Loading routines…" />}
    </div>
    {!visible && <>
      {error && <p role="alert" className="mt-3 text-xs leading-5 text-destructive">{error}</p>}
      {execution.error && <p role="alert" className="mt-3 text-xs leading-5 text-destructive">{execution.error}</p>}
      {routines.length > 0 && editDisabled && editDisabledReason && <p role="status" className="mt-3 text-xs leading-5 text-muted-foreground">{editDisabledReason}</p>}
      <RoutineList routines={routines} disabled={blocked} editDisabled={editDisabled} runs={execution.runs} accepted={execution.accepted} onConfirm={setConfirmation} onScheduleSave={async (routine, schedule, privateLogin) => { const okay = await updateSchedule(routine, schedule, privateLogin); if (okay) void execution.refresh(); return okay; }} onEdit={(routine) => window.dispatchEvent(new CustomEvent("aevlo:edit-routine", { detail: { agentId, routineId: routine.routineId } }))} />
      {!error && !routines.length && <div className="py-8 text-center"><CalendarClock size={30} className="mx-auto text-muted-foreground" strokeWidth={1.5} aria-hidden="true" /><h4 className="mt-4 text-sm font-medium">No routines yet</h4><p className="mx-auto mt-2 max-w-60 text-xs leading-5 text-muted-foreground">Ask your agent to prepare a recurring task, review the draft, then choose Create routine.</p></div>}
    </>}
    <WebsiteMonitors agentId={agentId} routines={routines} loadingRoutines={visible} editDisabled={editDisabled} onConverted={() => { void refresh(); void execution.refresh(); }} />
    <AlertDialog open={Boolean(confirmation)} onOpenChange={(open) => { if (!open && !busy && !execution.busy) setConfirmation(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{verb} {confirmation?.routine.name}{runningNow ? " now" : ""}?</AlertDialogTitle><AlertDialogDescription>{runningNow ? `This executes the saved instructions once in the background and may take actions in ${confirmation?.routine.browser ? "websites and connected services" : "connected services"}. Your regular schedule stays as saved.` : deleting ? "This removes the saved routine and cancels pending work. This cannot be undone." : confirmation?.routine.isActive ? "This stops future scheduled actions. Actions already sent to a connected service cannot be undone here." : `This enables background execution at the saved schedule.${confirmation?.routine.browser ? " It authorizes the reviewed website instructions and browser method." : ""} Required tools must be enabled and connected.`}</AlertDialogDescription></AlertDialogHeader>
        {(runningNow ? execution.error : error) && <p role="alert" className="text-xs leading-5 text-destructive">{runningNow ? execution.error : error}</p>}
        <AlertDialogFooter><AlertDialogCancel className="min-h-11" disabled={Boolean(busy || execution.busy)}>Cancel</AlertDialogCancel><Button type="button" variant={deleting ? "destructive" : "default"} className="min-h-11" disabled={Boolean(busy || execution.busy)} onClick={() => void confirm()}>{execution.busy ? "Queueing…" : busy ? "Saving…" : runningNow ? "Run now" : `${verb} routine`}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
