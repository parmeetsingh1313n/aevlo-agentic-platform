"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CalendarDays, Check, ChevronLeft, Clock3, Mail, RotateCcw, Sun } from "lucide-react";
import styles from "./routine-demo.module.css";

type Task = "morning" | "weekly";
type Stage = "task" | "details" | "review" | "saved" | "activated" | "result";
type Routine = { task: Task; prompt: string; time: string; destination: string };

const tasks = {
  morning: {
    name: "Morning brief",
    cadence: "Every weekday",
    prompt: "Bring together my calendar, important emails, and priorities for the day.",
    result: "A little clarity for the day ahead.",
    entries: [
      ["Calendar", "09:30 · Product check-in", "Bring the launch checklist and your open questions."],
      ["Inbox", "Partner review needs a reply", "The example thread asks you to confirm Thursday’s agenda."],
      ["Priorities", "Finish the launch checklist", "Start with the two items marked for today."],
    ],
  },
  weekly: {
    name: "Weekly recap",
    cadence: "Every Friday",
    prompt: "Summarize this week’s progress, open questions, and priorities for next week.",
    result: "Your week, with the loose ends gathered.",
    entries: [
      ["Progress", "Launch checklist reviewed", "The example project is ready for the next review."],
      ["Open question", "Confirm the handover owner", "Keep this on the agenda before the project moves forward."],
      ["Next week", "Prepare the partner review", "Gather the draft agenda and the remaining decisions."],
    ],
  },
} as const;

const stageLabels: Record<Stage, string> = {
  task: "Sample draft · not saved",
  details: "Sample · add the missing details",
  review: "Sample review · not saved",
  saved: "Sample saved · inactive",
  activated: "Sample activated",
  result: "Synthetic sample · no delivery made",
};

export function RoutineDemo({ compact = false }: { compact?: boolean }) {
  const id = useId();
  const [task, setTask] = useState<Task>("morning");
  const [stage, setStage] = useState<Stage>("task");
  const [prompt, setPrompt] = useState<string>(tasks.morning.prompt);
  const [time, setTime] = useState("");
  const [destination, setDestination] = useState("");
  const [reviewed, setReviewed] = useState<Routine | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("Choose a task to explore the routine demo.");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const moveFocus = useRef(false);
  const example = tasks[task];

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (stage === "task") promptRef.current?.focus();
    else headingRef.current?.focus();
  }, [stage, task]);

  function goTo(next: Stage, message: string) {
    moveFocus.current = next !== stage;
    if (next === stage) {
      if (next === "task") promptRef.current?.focus();
      else headingRef.current?.focus();
    }
    setStage(next);
    setAnnouncement(message);
    setError("");
  }

  function changeTask(next: Task) {
    setTask(next);
    setPrompt(tasks[next].prompt);
    setTime("");
    setDestination("");
    setReviewed(null);
    goTo("task", `${tasks[next].name} selected. This is a fresh, unsaved example.`);
  }

  function addDetails() {
    if (!prompt.trim()) {
      setError("Add a task before choosing its time and delivery.");
      promptRef.current?.focus();
      return;
    }
    goTo("details", "Choose the time and example destination, then review the routine.");
  }

  function reviewRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!prompt.trim() || !time || !destination) {
      setError("Add a task, time, and destination before reviewing.");
      return;
    }
    setReviewed({ task, prompt: prompt.trim(), time, destination });
    goTo("review", "Review the complete routine. Nothing is saved or activated yet.");
  }

  function edit(next: "task" | "details") {
    setReviewed(null);
    goTo(next, "Back to the draft. Review it again before saving or activating.");
  }

  function saveExample() {
    if (stage !== "review" || !reviewed) return;
    goTo("saved", "Example saved inactive in this demo. Activation is a separate choice.");
  }

  function activateExample() {
    if (stage !== "saved" || !reviewed) return;
    goTo("activated", "Example activated locally. No real routine was scheduled.");
  }

  function inspectResult() {
    if (stage !== "activated" || !reviewed) return;
    goTo("result", "Synthetic sample opened. No accounts were read and no message was sent.");
  }

  const routineSummary = reviewed && (
    <dl className={styles.summary}>
      <div><dt>Task</dt><dd>{reviewed.prompt}</dd></div>
      <div><dt>Schedule</dt><dd>{tasks[reviewed.task].cadence} at {reviewed.time}<span>Local time · example schedule</span></dd></div>
      <div><dt>Delivery</dt><dd>{reviewed.destination}</dd></div>
    </dl>
  );

  return (
    <section className={`${styles.console} ${compact ? styles.compact : ""}`} data-stage={stage} aria-label="Interactive Aevlo routine example">
      <div className={styles.chrome}>
        <span className={styles.windowDots} aria-hidden="true"><i /><i /><i /></span>
        <span className={styles.chromeTitle}>Aevlo <span>/ routine studio</span></span>
      </div>

      <div className={styles.taskPicker} role="group" aria-label="Choose an example task">
        <button type="button" aria-pressed={task === "morning"} onClick={() => changeTask("morning")}><Sun aria-hidden="true" />Morning brief</button>
        <button type="button" aria-pressed={task === "weekly"} onClick={() => changeTask("weekly")}><CalendarDays aria-hidden="true" />Weekly recap</button>
      </div>

      <div className={styles.body}>
        {stage === "task" && <>
          <h3 ref={headingRef} tabIndex={-1}>What should Aevlo handle?</h3>
          <label className={styles.srOnly} htmlFor={`${id}-prompt`}>Task prompt</label>
          <textarea ref={promptRef} id={`${id}-prompt`} className={styles.prompt} value={prompt} onChange={(event) => { setPrompt(event.target.value); setError(""); }} maxLength={600} rows={2} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : `${id}-task-help`} />
          <p id={`${id}-task-help`} className={styles.helper}>Make it yours. You’ll review every detail before saving.</p>
          {error && <p className={styles.error} id={`${id}-error`} role="alert">{error}</p>}
          <button type="button" className={styles.primary} onClick={addDetails}>Set time &amp; delivery<ArrowRight aria-hidden="true" /></button>
        </>}

        {stage === "details" && <form onSubmit={reviewRoutine}>
          <h3 ref={headingRef} tabIndex={-1}>Where and when?</h3>
          <p className={styles.description}>{example.name} · {example.cadence.toLowerCase()}</p>
          <div className={styles.fields}>
            <label htmlFor={`${id}-time`}><span><Clock3 aria-hidden="true" />Time</span><select id={`${id}-time`} value={time} onChange={(event) => setTime(event.target.value)} required><option value="" disabled>Choose a time</option><option value="08:00">08:00</option><option value="09:00">09:00</option><option value="18:00">18:00</option></select></label>
            <label htmlFor={`${id}-destination`}><span><Mail aria-hidden="true" />Delivery</span><select id={`${id}-destination`} value={destination} onChange={(event) => setDestination(event.target.value)} required><option value="" disabled>Choose a destination</option><option value="Example inbox">Example inbox</option><option value="Example Slack channel">Example Slack channel</option></select></label>
          </div>
          <p className={styles.helper}>Example destinations only. No account connection is needed.</p>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.actions}><button type="button" className={styles.textButton} onClick={() => edit("task")}><ChevronLeft aria-hidden="true" />Edit task</button><button type="submit" className={styles.primary}>Review routine<ArrowRight aria-hidden="true" /></button></div>
        </form>}

        {stage === "review" && <>
          <h3 ref={headingRef} tabIndex={-1}>Your routine, for review.</h3>
          <p className={styles.description}>Check the task, schedule, and delivery before you save.</p>
          {routineSummary}
          <div className={styles.actions}><button type="button" className={styles.textButton} onClick={() => edit("details")}>Edit details</button><button type="button" className={styles.primary} onClick={saveExample}>Save example inactive<ArrowRight aria-hidden="true" /></button></div>
        </>}

        {stage === "saved" && <>
          <h3 ref={headingRef} tabIndex={-1}>Saved. Still inactive.</h3>
          <p className={styles.description}>Saving and activation are two separate decisions.</p>
          {routineSummary}
          <p className={styles.helper}>This example lives only on this page. Nothing is scheduled.</p>
          <div className={styles.actions}><button type="button" className={styles.textButton} onClick={() => edit("details")}>Edit example</button><button type="button" className={styles.primary} onClick={activateExample}>Activate example<ArrowRight aria-hidden="true" /></button></div>
        </>}

        {stage === "activated" && <>
          <h3 ref={headingRef} tabIndex={-1}><Check className={styles.headingIcon} aria-hidden="true" />Example activated.</h3>
          <p className={styles.description}>Now see how a result could look.</p>
          {routineSummary}
          <p className={styles.helper}>Local demonstration only. No routine runs and no message is sent.</p>
          <button type="button" className={styles.primary} onClick={inspectResult}>Inspect sample result<ArrowRight aria-hidden="true" /></button>
        </>}

        {stage === "result" && <>
          <h3 ref={headingRef} tabIndex={-1}>{example.result}</h3>
          <div className={styles.resultLabel}><Check aria-hidden="true" />Synthetic sample</div>
          <ul className={styles.resultList}>{example.entries.map(([source, title, detail]) => <li key={source}><span>{source}</span><strong>{title}</strong><p>{detail}</p></li>)}</ul>
          <p className={styles.helper}>Illustrative {example.name.toLowerCase()} content, not generated from your edits. No real accounts were read.</p>
          <button type="button" className={styles.textButton} onClick={() => edit("task")}>Change the task<ArrowRight aria-hidden="true" /></button>
        </>}
      </div>

      <div className={styles.footer}>
        <span className={styles.stageLabel}><span className={styles.statusDot} aria-hidden="true" />{stageLabels[stage]}</span>
        <button type="button" className={styles.reset} onClick={() => changeTask(task)} aria-label="Reset routine example"><RotateCcw aria-hidden="true" /><span>Reset</span></button>
      </div>
      <p className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
    </section>
  );
}

export default RoutineDemo;
