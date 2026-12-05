"use client";

import { useEffect, useId, useState } from "react";
import { CalendarClock, Check, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useAgentTools } from "@/hooks/use-agent-tools";
import type { RoutineProposal } from "@/lib/agent-routine";
import { sameRoutineSchedule } from "@/lib/agent-routines-validation";
import { routineScheduleIssues } from "@/lib/routine-schedule-editor";
import { routineEditDraftIssues, routineFeedbackDraft, ROUTINE_EDIT_FEEDBACK_EVENT } from "@/lib/agent-routine-feedback-client";
import type { RoutineEditFeedback } from "@/lib/agent-routine-feedback";
import { RoutineScheduleEditor, RoutineWeekdayBoxes } from "./routine-schedule-editor";
import styles from "./agent-routine-card.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatRoutineSchedule(schedule: RoutineProposal["schedule"]): string {
  if (schedule.frequency === "once") return "Once";
  const every = schedule.repeatEvery ?? 1;
  const interval = every > 1 ? `Every ${every} ${schedule.frequency === "daily" ? "days" : schedule.frequency === "weekly" ? "weeks" : "months"}` : schedule.frequency === "daily" ? "Daily" : schedule.frequency === "weekly" ? "Weekly" : "Monthly";
  if (schedule.frequency === "daily") return schedule.days.length === 7 ? `${interval} · Every day` : `${interval} · ${schedule.days.map((day) => weekdays[day]).join(", ")}`;
  if (schedule.frequency === "monthly") return `${interval} · Day ${schedule.monthDay}`;
  return `${interval} · ${schedule.days.map((day) => weekdays[day]).join(", ")}`;
}

function formatDate(date: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`));
}

export function AgentRoutineCard({ routine, agentId, disabled = false }: { routine: RoutineProposal; agentId?: string; disabled?: boolean }) {
  const headingId = useId();
  const records = useAgentRoutines(agentId);
  const connections = useAgentTools(agentId);
  const targetId = routine.edit?.routineId ?? routine.id;
  const current = records.routines.find((item) => item.routineId === targetId);
  const saved = Boolean(current && (!routine.edit || records.savedProposals[routine.id]));
  const displayed = saved && current ? current : routine;
  const [local, setLocal] = useState({ id: routine.id, schedule: routine.schedule, edited: false });
  const schedule = local.id === routine.id && local.edited ? local.schedule : saved && current ? current.schedule : routine.schedule;
  const scheduleChanged = !sameRoutineSchedule(schedule, saved && current ? current.schedule : routine.schedule);
  const draft = { ...routine, schedule };
  const scheduleNeedsFuture = routine.edit && current ? !sameRoutineSchedule(schedule, current.schedule) : !saved || scheduleChanged;
  const scheduleErrors = agentId ? routineScheduleIssues(schedule, new Date(), scheduleNeedsFuture) : [];
  const required = displayed.tools.map((tool) => connections.state.tools.find((item) => item.slug === tool.slug));
  const toolsReady = required.every((tool) => tool?.isActive && tool.enabled && tool.connected);
  const checking = records.loading || routine.tools.length > 0 && connections.loading;
  const saving = records.busy?.routineId === targetId;
  const action = saved ? "Save schedule" : routine.edit ? "Update routine" : "Create routine";
  const issues: RoutineEditFeedback["issues"] = routineEditDraftIssues(draft, current);
  if (routine.edit && !saved) {
    if (records.editFeedback?.proposalId === routine.id) issues.push(...records.editFeedback.feedback.issues);
    else if (records.error && !records.editFeedback) issues.push({ severity: "error", code: "ROUTINES_UNAVAILABLE", message: records.error.slice(0, 1000) });
    const toolError = routine.tools.length ? connections.error || (!toolsReady ? connections.state.connectionError : "") : "";
    if (toolError) issues.push({ severity: "error", code: "ROUTINE_TOOL_ACCESS_ERROR", message: toolError.slice(0, 1000) });
    else if (!checking && !toolsReady) issues.push({ severity: "warning", code: "ROUTINE_TOOLS_NOT_READY", message: "Enable and connect the required tools below before saving this routine." });
  }
  const uniqueIssues = [...new Map(issues.map((issue) => [issue.code, issue])).values()].slice(0, 5);
  const issueKey = JSON.stringify(uniqueIssues);
  useEffect(() => {
    if (!agentId || !routine.edit || saved || disabled || checking || records.busy) return;
    const diagnostics = JSON.parse(issueKey) as RoutineEditFeedback["issues"];
    if (diagnostics.length) window.dispatchEvent(new CustomEvent(ROUTINE_EDIT_FEEDBACK_EVENT, { detail: {
      agentId, routineId: routine.edit.routineId, proposalId: routine.id, feedback: { draft: routineFeedbackDraft({ ...routine, schedule }), issues: diagnostics },
    } }));
  }, [agentId, routine, schedule, saved, disabled, checking, records.busy, issueKey]);
  const save = async () => {
    const okay = saved && current ? await records.updateSchedule(current, schedule) : await records.save(draft);
    if (okay) setLocal({ id: routine.id, schedule, edited: false });
    if (okay && routine.edit) {
      window.dispatchEvent(new CustomEvent("aevlo:routine-updated", { detail: { agentId, routineId: routine.edit.routineId } }));
    }
  };
  return (
    <section className={styles.card} aria-labelledby={headingId} data-agent-routine-id={routine.id}>
      <div className={styles.heading}>
        <CalendarClock size={19} aria-hidden="true" />
        <div>
          <h3 id={headingId}>{displayed.name}</h3>
          <p className={styles.state}>{saved ? routine.edit ? "Routine updated" : "Routine saved" : routine.edit ? "Routine update draft" : "Routine draft"}</p>
        </div>
      </div>
      <p className={styles.goal}>{displayed.goal}</p>
      <dl className={styles.schedule}>
        <div><dt>Frequency</dt><dd>{formatRoutineSchedule(schedule)}</dd></div>
        <div><dt>Start date</dt><dd>{schedule.startDate && !Number.isNaN(Date.parse(`${schedule.startDate}T00:00:00Z`)) ? <time dateTime={schedule.startDate}>{formatDate(schedule.startDate)}</time> : "Choose a date"}</dd></div>
        <div><dt>Time</dt><dd>{schedule.time || "Choose a time"}</dd></div>
        <div><dt>Time zone</dt><dd>{schedule.timezone || "Choose a time zone"}</dd></div>
        {schedule.endDate && <div><dt>End date</dt><dd>{schedule.endDate}</dd></div>}
      </dl>
      {agentId ? <RoutineScheduleEditor schedule={schedule} showPreview={scheduleNeedsFuture || !(routine.edit && current && !saved)} disabled={disabled || checking || Boolean(records.busy)} onChange={(value) => setLocal({ id: routine.id, schedule: value, edited: true })} /> : <RoutineWeekdayBoxes schedule={schedule} />}
      <div className={styles.instructions}>
        <h4>Instructions</h4>
        <p>{displayed.instructions}</p>
      </div>
      <p className={styles.notice}>{saved ? current?.isActive ? "Active. Runs in the background at the saved schedule." : "Saved and inactive. Activate it in Schedule when you’re ready." : "This draft is not saved or scheduled. Create it, then activate it in Schedule."}{saved && scheduleChanged ? " Schedule changes are not saved yet." : ""}</p>
      {agentId && <div className={styles.actions}>
        {saved && !scheduleChanged ? <p role="status" className={styles.saved}><Check size={15} aria-hidden="true" />{routine.edit ? "Update saved" : "Routine saved"}</p> : <Button type="button" className={styles.save} disabled={disabled || checking || Boolean(records.busy) || !toolsReady || Boolean(scheduleErrors.length) || uniqueIssues.some((issue) => issue.code === "ROUTINE_RECIPIENT_PLACEHOLDER")} onClick={() => void save()}>{saving && <LoaderCircle size={15} className={styles.spinner} aria-hidden="true" />}{saving ? "Saving…" : action}</Button>}
        {saved && scheduleChanged && <Button type="button" variant="ghost" className={styles.save} disabled={disabled || Boolean(records.busy)} onClick={() => setLocal({ id: routine.id, schedule: current!.schedule, edited: false })}>Cancel changes</Button>}
        {!saved && checking && <p className={styles.notice} role="status">Checking saved routines and tool access…</p>}
        {!routine.edit && !saved && !checking && !toolsReady && <p className={styles.notice}>Enable and connect the required tools below before saving this routine.</p>}
      </div>}
      {agentId && !routine.edit && records.error && <p className={styles.error} role="alert">{records.error}</p>}
      {scheduleErrors.filter((message) => message.startsWith("This schedule has no future run")).map((message) => <p key={message} className={styles.error} role="alert">{message}</p>)}
      {agentId && !saved && uniqueIssues.map((issue) => <p key={issue.code} className={issue.severity === "error" ? styles.error : styles.notice} role={issue.severity === "error" ? "alert" : "status"}>{issue.message}</p>)}
    </section>
  );
}
