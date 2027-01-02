"use client";

import { useEffect, useId, useState } from "react";
import { CalendarClock, Check } from "lucide-react";
import { LoadingMark } from "@/components/brand-loader";
import { Button } from "@/components/ui/button";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { routineBrowserSchema, type RoutineBrowser, type RoutineProposal } from "@/lib/agent-routine";
import { containsCredentialAssignment, routineSignInNote, withRoutineSignInNote } from "@/lib/credential-privacy";
import type { PrivateLogin } from "@/lib/private-login";
import { sameRoutineSchedule } from "@/lib/agent-routines-validation";
import { routineScheduleIssues } from "@/lib/routine-schedule-editor";
import { routineEditDraftIssues, routineFeedbackDraft, ROUTINE_EDIT_FEEDBACK_EVENT } from "@/lib/agent-routine-feedback-client";
import type { RoutineEditFeedback } from "@/lib/agent-routine-feedback";
import { RoutineScheduleEditor, RoutineWeekdayBoxes } from "./routine-schedule-editor";
import { RoutineBrowserBindingEditor } from "./routine-browser-binding-editor";
import { useRoutinePrivateLogin } from "./routine-private-login";
import styles from "./agent-routine-card.module.css";
import editorStyles from "./routine-schedule-editor.module.css";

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

export function AgentRoutineCard({ routine, agentId, disabled = false, saveDisabled = false, onDraftChange, initialPrivateLogin, onSaved }: {
  routine: RoutineProposal; agentId?: string; disabled?: boolean; saveDisabled?: boolean;
  onDraftChange?: (draft: RoutineProposal) => void;
  initialPrivateLogin?: PrivateLogin;
  onSaved?: () => void;
}) {
  const headingId = useId();
  const records = useAgentRoutines(agentId);
  const connections = useAgentTools(agentId);
  const targetId = routine.edit?.routineId ?? routine.id;
  const current = records.routines.find((item) => item.routineId === targetId);
  const saved = Boolean(current && (!routine.edit || records.savedProposals[routine.id]));
  const displayed = saved && current ? current : routine;
  const [local, setLocal] = useState({ id: routine.id, schedule: routine.schedule, browser: routine.browser, edited: false });
  const schedule = local.id === routine.id && local.edited ? local.schedule : saved && current ? current.schedule : routine.schedule;
  const browser = local.id === routine.id && local.edited ? local.browser : displayed.browser;
  const [note, setNote] = useState(() => routineSignInNote(routine.instructions));
  const instructions = browser ? withRoutineSignInNote(routine.instructions, note) : routine.instructions;
  const noteError = !saved && browser && (containsCredentialAssignment(note)
    ? "Remove credentials or codes from the note. Enter your username and password in Private login."
    : instructions.length > 4000 ? "Keep the instructions and sign-in note together under 4,000 characters." : "");
  const browserValidation = browser ? routineBrowserSchema.safeParse(browser) : undefined;
  const browserInvalid = Boolean(browserValidation && !browserValidation.success);
  const browserErrors = browserValidation && !browserValidation.success && browserValidation.error.issues.some((issue) => issue.path[0] !== "binding")
    ? ["Use 1–60 planning/actions and a time limit of 30–900 seconds."] : [];
  const scheduleChanged = !sameRoutineSchedule(schedule, saved && current ? current.schedule : routine.schedule);
  const draft = { ...routine, schedule, browser, instructions: noteError ? routine.instructions : instructions };
  if (!browser) delete draft.browser;
  const updateLocal = (value: typeof local) => {
    setLocal(value);
    const next = { ...routine, schedule: value.schedule, browser: value.browser };
    if (!value.browser) delete next.browser;
    onDraftChange?.(next);
  };
  const scheduleNeedsFuture = routine.edit && current ? !sameRoutineSchedule(schedule, current.schedule) : !saved || scheduleChanged;
  const scheduleErrors = agentId ? routineScheduleIssues(schedule, new Date(), scheduleNeedsFuture) : [];
  const required = displayed.tools.map((tool) => connections.state.tools.find((item) => item.slug === tool.slug));
  const toolsReady = required.every((tool) => tool?.isActive && tool.enabled && tool.connected);
  const checking = records.loading || routine.tools.length > 0 && connections.loading;
  const locked = disabled || checking || Boolean(records.busy);
  const login = useRoutinePrivateLogin({ disabled: locked, initial: saved ? undefined : initialPrivateLogin,
    saved: current?.hasPrivateLogin, active: current?.isActive, website: browser?.binding?.websiteUrl, steel: browser?.provider === "steel" });
  const changed = scheduleChanged || login.changed;
  const saving = records.busy?.routineId === targetId;
  const action = saved ? login.changed ? "Save changes" : "Save schedule" : routine.edit ? "Update routine" : "Create routine";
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
      agentId, routineId: routine.edit.routineId, proposalId: routine.id, feedback: { draft: routineFeedbackDraft({ ...routine, schedule, ...(browser ? { browser } : {}) }), issues: diagnostics },
    } }));
  }, [agentId, routine, schedule, browser, saved, disabled, checking, records.busy, issueKey]);
  const save = async () => {
    if (saveDisabled || noteError || locked || login.invalid) return;
    const privateLogin = browser ? login.read() : undefined;
    const okay = saved && current ? await records.updateSchedule(current, schedule, privateLogin) : await records.save(draft, privateLogin);
    if (okay) {
      login.reset();
      onSaved?.();
      setLocal({ id: routine.id, schedule, browser, edited: false });
    }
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
        {browser && <><div><dt>Browser</dt><dd>{browser.provider === "steel" ? "Cloud Steel" : "Local Playwright"}</dd></div><div><dt>Limits</dt><dd>{browser.maxActions} planning/actions · {browser.timeoutSeconds} seconds</dd></div></>}
      </dl>
      {agentId ? <RoutineScheduleEditor schedule={schedule} showPreview={scheduleNeedsFuture || !(routine.edit && current && !saved)} disabled={disabled || checking || Boolean(records.busy)} onChange={(value) => updateLocal({ id: routine.id, schedule: value, browser, edited: true })} /> : <RoutineWeekdayBoxes schedule={schedule} />}
      {agentId && !saved && browser && <div className={styles.instructions} role="group" aria-label="Browser settings">
        <h4>Browser settings</h4>
        <div className={editorStyles.fields}>
          <label className={editorStyles.wide}><span>Browser method</span><select value={browser.provider} disabled={disabled || checking || Boolean(records.busy)} onChange={(event) => updateLocal({ id: routine.id, schedule, browser: { ...browser, provider: event.target.value as RoutineBrowser["provider"] }, edited: true })}><option value="steel">Cloud Steel</option><option value="playwright">Local Playwright</option></select></label>
          <label><span>Maximum planning/actions</span><input type="number" min={1} max={60} step={1} value={browser.maxActions} disabled={disabled || checking || Boolean(records.busy)} aria-invalid={Boolean(browserErrors.length)} onChange={(event) => updateLocal({ id: routine.id, schedule, browser: { ...browser, maxActions: Number(event.target.value) }, edited: true })} /></label>
          <label><span>Time limit (seconds)</span><input type="number" min={30} max={900} step={1} value={browser.timeoutSeconds} disabled={disabled || checking || Boolean(records.busy)} aria-invalid={Boolean(browserErrors.length)} onChange={(event) => updateLocal({ id: routine.id, schedule, browser: { ...browser, timeoutSeconds: Number(event.target.value) }, edited: true })} /></label>
        </div>
        <p className={editorStyles.hint}>{browser.provider === "steel" ? "Cloud Steel uses this agent’s private saved browser profile." : "Local Playwright runs on the app host and must be enabled there."} Each run uses the reviewed method.</p>
        {browserErrors.map((message) => <p key={message} className={styles.error} role="alert">{message}</p>)}
        <RoutineBrowserBindingEditor binding={browser.binding} disabled={disabled || checking || Boolean(records.busy)} onChange={(binding) => {
          const next = { ...browser };
          if (binding) next.binding = binding;
          else delete next.binding;
          updateLocal({ id: routine.id, schedule, browser: next, edited: true });
        }} />
      </div>}
      {browser?.binding && (saved || !agentId) && <div className={styles.instructions}>
        <h4>Website binding</h4>
        <dl className={styles.schedule}>
          <div><dt>Website</dt><dd>{browser.binding.websiteUrl}</dd></div>
          <div><dt>Scope</dt><dd>{browser.binding.scope}</dd></div>
          <div><dt>Confirmation</dt><dd>{browser.binding.confirmation.text}</dd></div>
          {browser.binding.confirmation.url && <div><dt>Exact URL</dt><dd>{browser.binding.confirmation.url}</dd></div>}
          {browser.binding.inputs?.map((input) => <div key={input.name}><dt>{input.name}</dt><dd>{input.source === "scheduled_date" ? "Scheduled run date" : input.value}</dd></div>)}
        </dl>
      </div>}
      {agentId && !saved && browser && <>
        <label className={styles.note}>
          <span>Sign-in note (optional)</span>
          <textarea value={note} rows={2} disabled={locked} maxLength={500} aria-invalid={Boolean(noteError)}
            placeholder="For example, select the student portal on the sign-in page."
            onChange={event => setNote(event.target.value)} />
        </label>
        <p className={editorStyles.hint}>The model can read this note. Keep usernames, passwords and verification codes out of it.</p>
        {noteError && <p className={styles.error} role="alert">{noteError}</p>}
      </>}
      {agentId && browser && login.editor}
      <div className={styles.instructions}>
        <h4>Instructions</h4>
        <p>{withRoutineSignInNote(displayed.instructions, "")}</p>
        {(saved || !agentId) && routineSignInNote(displayed.instructions) && <>
          <h4>Sign-in note</h4>
          <p>{routineSignInNote(displayed.instructions)}</p>
        </>}
      </div>
      <p className={styles.notice}>{saved ? current?.isActive ? "Active. Runs in the background at the saved schedule." : "Saved and inactive. Activate it in Schedule when you’re ready." : "This draft is not saved or scheduled. Create it, then activate it in Schedule."}{saved && scheduleChanged ? " Schedule changes are not saved yet." : ""}</p>
      {browser && <p className={editorStyles.hint}>Activate and Run now authorize the saved browser instructions, including website actions.</p>}
      {agentId && <div className={styles.actions}>
        {saved && !changed ? <p role="status" className={styles.saved}><Check size={15} aria-hidden="true" />{routine.edit ? "Update saved" : "Routine saved"}</p> : <Button type="button" className={styles.save} disabled={saveDisabled || locked || Boolean(noteError) || login.invalid || !toolsReady || Boolean(scheduleErrors.length) || browserInvalid || uniqueIssues.some((issue) => issue.code === "ROUTINE_RECIPIENT_PLACEHOLDER")} onClick={() => void save()}>{saving && <LoadingMark />}{saving ? "Saving…" : action}</Button>}
        {saved && changed && <Button type="button" variant="ghost" className={styles.save} disabled={disabled || Boolean(records.busy)} onClick={() => {
          login.reset();
          updateLocal({ id: routine.id, schedule: current!.schedule, browser: current!.browser, edited: false });
        }}>Cancel changes</Button>}
        {!saved && checking && <p className={styles.notice} role="status">Checking saved routines and tool access…</p>}
        {!routine.edit && !saved && !checking && !toolsReady && <p className={styles.notice}>Enable and connect the required tools below before saving this routine.</p>}
      </div>}
      {agentId && (!routine.edit || saved) && records.error && <p className={styles.error} role="alert">{records.error}</p>}
      {scheduleErrors.filter((message) => message.startsWith("This schedule has no future run")).map((message) => <p key={message} className={styles.error} role="alert">{message}</p>)}
      {agentId && !saved && uniqueIssues.map((issue) => <p key={issue.code} className={issue.severity === "error" ? styles.error : styles.notice} role={issue.severity === "error" ? "alert" : "status"}>{issue.message}</p>)}
    </section>
  );
}
