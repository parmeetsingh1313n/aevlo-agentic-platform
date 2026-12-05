"use client";

import { useId } from "react";
import type { RoutineSchedule } from "@/lib/agent-routine";
import { applyRoutineSchedulePreset, ROUTINE_WEEKDAYS, routineScheduleIssues, toggleRoutineWeekday, type RoutineSchedulePreset } from "@/lib/routine-schedule-editor";
import { nextRoutineRun } from "@/lib/routine-schedule";
import styles from "./routine-schedule-editor.module.css";

const presets: { value: RoutineSchedulePreset; label: string }[] = [
  { value: "daily", label: "Every day" }, { value: "weekdays", label: "Weekdays" },
  { value: "weekends", label: "Weekends" }, { value: "weekly", label: "Custom days" },
  { value: "once", label: "One time" }, { value: "monthly", label: "Monthly" },
];
const zones = ["UTC", "Asia/Kolkata", "America/New_York", "America/Chicago", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];

export function RoutineWeekdayBoxes({ schedule, onChange, disabled = false }: { schedule: RoutineSchedule; onChange?: (value: RoutineSchedule) => void; disabled?: boolean }) {
  if (schedule.frequency === "once" || schedule.frequency === "monthly") return null;
  return <div className={styles.days} role="group" aria-label="Days to run">
    {ROUTINE_WEEKDAYS.map(({ day, letter, name }) => onChange
      ? <button key={day} type="button" className={styles.day} data-selected={schedule.days.includes(day)} aria-label={name} aria-pressed={schedule.days.includes(day)} title={name} disabled={disabled} onClick={() => onChange(toggleRoutineWeekday(schedule, day))}>{letter}</button>
      : <span key={day} className={styles.day} data-selected={schedule.days.includes(day)} aria-label={`${name}: ${schedule.days.includes(day) ? "selected" : "off"}`} title={name}>{letter}</span>)}
  </div>;
}

export function RoutineScheduleEditor({ schedule, onChange, disabled = false, showPreview = true }: { schedule: RoutineSchedule; onChange: (value: RoutineSchedule) => void; disabled?: boolean; showPreview?: boolean }) {
  const id = useId();
  const issues = routineScheduleIssues(schedule, new Date(), false);
  const next = issues.length ? null : nextRoutineRun(schedule);
  const update = (fields: Partial<RoutineSchedule>) => onChange({ ...schedule, ...fields });
  const endDate = (value: string) => { const nextSchedule = { ...schedule }; if (value) nextSchedule.endDate = value; else delete nextSchedule.endDate; onChange(nextSchedule); };
  return <div className={styles.editor}>
    <RoutineWeekdayBoxes schedule={schedule} onChange={onChange} disabled={disabled} />
    {(schedule.frequency === "daily" || schedule.frequency === "weekly") && <p className={styles.hint}>Tap a day to include or skip it.</p>}
    <details className={styles.options}>
      <summary>Schedule options</summary>
      <div className={styles.presets} role="group" aria-label="Schedule presets">{presets.map(({ value, label }) => <button key={value} type="button" disabled={disabled} onClick={() => onChange(applyRoutineSchedulePreset(schedule, value))}>{label}</button>)}</div>
      <div className={styles.fields}>
        <label><span>Repeat</span><select value={schedule.frequency} disabled={disabled} onChange={(event) => onChange(applyRoutineSchedulePreset(schedule, event.target.value as RoutineSchedulePreset))}><option value="once">One time</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
        {schedule.frequency !== "once" && <label><span>Every</span><div className={styles.interval}><input type="number" min={1} max={52} step={1} value={schedule.repeatEvery ?? 1} aria-label="Repeat interval" disabled={disabled} onChange={(event) => update({ repeatEvery: Number(event.target.value) })} /><span>{schedule.frequency === "daily" ? "days" : schedule.frequency === "weekly" ? "weeks" : "months"}</span></div></label>}
        {schedule.frequency === "monthly" && <label><span>Day of month</span><input type="number" min={1} max={31} step={1} value={schedule.monthDay ?? ""} disabled={disabled} onChange={(event) => update({ monthDay: Number(event.target.value) })} /></label>}
        <label><span>{schedule.frequency === "once" ? "Run date" : "Starts"}</span><input type="date" value={schedule.startDate} disabled={disabled} onChange={(event) => update({ startDate: event.target.value })} /></label>
        <label><span>Time</span><input type="time" value={schedule.time} disabled={disabled} onChange={(event) => update({ time: event.target.value })} /></label>
        <label className={styles.wide}><span>Time zone</span><input type="text" list={`${id}-zones`} value={schedule.timezone} autoComplete="off" spellCheck={false} disabled={disabled} onChange={(event) => update({ timezone: event.target.value })} /><datalist id={`${id}-zones`}>{zones.map((zone) => <option key={zone} value={zone} />)}</datalist></label>
        {schedule.frequency !== "once" && <label className={styles.wide}><span>Ends <span className={styles.optional}>(optional)</span></span><input type="date" min={schedule.startDate} value={schedule.endDate ?? ""} disabled={disabled} onChange={(event) => endDate(event.target.value)} /></label>}
      </div>
      {(schedule.repeatEvery ?? 1) > 1 && <p className={styles.hint}>The repeat cycle starts from {schedule.startDate}{schedule.frequency === "weekly" ? "’s calendar week" : ""}. Selected days still apply.</p>}
      {schedule.frequency === "monthly" && (schedule.monthDay ?? 0) > 28 && <p className={styles.hint}>Months without day {schedule.monthDay} are skipped.</p>}
      <p className={styles.hint}>Local time follows daylight saving. Missing times are skipped; repeated times run once.</p>
    </details>
    {showPreview && next && <p className={styles.preview}>Next run: <time dateTime={next.toISOString()}>{new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: schedule.timezone }).format(next)}</time><span>{schedule.timezone}</span></p>}
    {issues.map((issue) => <p key={issue} className={styles.error} role="alert">{issue}</p>)}
    {showPreview && !issues.length && !next && <p className={styles.error} role="alert">No future run. Adjust the schedule before saving.</p>}
  </div>;
}
