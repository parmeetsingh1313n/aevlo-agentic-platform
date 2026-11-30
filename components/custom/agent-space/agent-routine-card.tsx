"use client";

import { useEffect, useId } from "react";
import { CalendarClock, Check, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useAgentTools } from "@/hooks/use-agent-tools";
import type { RoutineProposal } from "@/lib/agent-routine";
import { routineEditDraftIssues, routineFeedbackDraft, ROUTINE_EDIT_FEEDBACK_EVENT } from "@/lib/agent-routine-feedback-client";
import type { RoutineEditFeedback } from "@/lib/agent-routine-feedback";
import styles from "./agent-routine-card.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatRoutineSchedule(schedule: RoutineProposal["schedule"]): string {
  if (schedule.frequency === "once") return "Once";
  if (schedule.frequency === "daily") return schedule.days.length === 7 ? "Daily · Every day" : `Daily · ${schedule.days.map((day) => weekdays[day]).join(", ")}`;
  if (schedule.frequency === "monthly") return `Monthly · Day ${schedule.monthDay}`;
  return `Weekly · ${schedule.days.map((day) => weekdays[day]).join(", ")}`;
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
  const required = routine.tools.map((tool) => connections.state.tools.find((item) => item.slug === tool.slug));
  const toolsReady = required.every((tool) => tool?.isActive && tool.enabled && tool.connected);
  const checking = records.loading || routine.tools.length > 0 && connections.loading;
  const saving = records.busy?.routineId === targetId;
  const action = routine.edit ? "Update routine" : "Create routine";
  const issues: RoutineEditFeedback["issues"] = routineEditDraftIssues(routine, current);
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
      agentId, routineId: routine.edit.routineId, proposalId: routine.id, feedback: { draft: routineFeedbackDraft(routine), issues: diagnostics },
    } }));
  }, [agentId, routine, saved, disabled, checking, records.busy, issueKey]);
  const save = async () => {
    if (await records.save(routine) && routine.edit) {
      window.dispatchEvent(new CustomEvent("aevlo:routine-updated", { detail: { agentId, routineId: routine.edit.routineId } }));
    }
  };
  return (
    <section className={styles.card} aria-labelledby={headingId} data-agent-routine-id={routine.id}>
      <div className={styles.heading}>
        <CalendarClock size={19} aria-hidden="true" />
        <div>
          <h3 id={headingId}>{routine.name}</h3>
          <p className={styles.state}>{saved ? routine.edit ? "Routine updated" : "Routine saved" : routine.edit ? "Routine update draft" : "Routine draft"}</p>
        </div>
      </div>
      <p className={styles.goal}>{routine.goal}</p>
      <dl className={styles.schedule}>
        <div><dt>Frequency</dt><dd>{formatRoutineSchedule(routine.schedule)}</dd></div>
        <div><dt>Start date</dt><dd><time dateTime={routine.schedule.startDate}>{formatDate(routine.schedule.startDate)}</time></dd></div>
        <div><dt>Time</dt><dd>{routine.schedule.time}</dd></div>
        <div><dt>Time zone</dt><dd>{routine.schedule.timezone}</dd></div>
      </dl>
      <div className={styles.instructions}>
        <h4>Instructions</h4>
        <p>{routine.instructions}</p>
      </div>
      <p className={styles.notice}>{saved ? "Saved to this agent. Scheduled execution is not connected yet." : "This draft is not saved or scheduled."}</p>
      {agentId && <div className={styles.actions}>
        {saved ? <p role="status" className={styles.saved}><Check size={15} aria-hidden="true" />{routine.edit ? "Update saved" : "Routine saved"}</p> : <Button type="button" className={styles.save} disabled={disabled || checking || Boolean(records.busy) || !toolsReady || uniqueIssues.some((issue) => issue.code === "ROUTINE_RECIPIENT_PLACEHOLDER")} onClick={() => void save()}>{saving && <LoaderCircle size={15} className={styles.spinner} aria-hidden="true" />}{saving ? "Saving…" : action}</Button>}
        {!saved && checking && <p className={styles.notice} role="status">Checking saved routines and tool access…</p>}
        {!routine.edit && !saved && !checking && !toolsReady && <p className={styles.notice}>Enable and connect the required tools below before saving this routine.</p>}
      </div>}
      {agentId && !routine.edit && records.error && <p className={styles.error} role="alert">{records.error}</p>}
      {agentId && !saved && uniqueIssues.map((issue) => <p key={issue.code} className={issue.severity === "error" ? styles.error : styles.notice} role={issue.severity === "error" ? "alert" : "status"}>{issue.message}</p>)}
    </section>
  );
}
