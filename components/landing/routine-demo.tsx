"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CalendarDays, Check, ChevronLeft, Clock3, Mail, RotateCcw, Sun } from "lucide-react";
import { useLandingSample } from "./landing-sample-context";
import type { LandingSampleId } from "./landing-samples";
import styles from "./routine-demo.module.css";

type Stage = "task" | "details" | "review" | "saved" | "activated" | "result";
type Routine = { sampleId: LandingSampleId; prompt: string; time: string; destination: string };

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
  const { sampleId, sample, draft, selectSample, updateDraft } = useLandingSample();
  const [stage, setStage] = useState<Stage>("task");
  const [reviewed, setReviewed] = useState<Routine | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("Choose a task to explore the routine demo.");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!promptRef.current) return;
    promptRef.current.style.height = "auto";
    promptRef.current.style.height = `${Math.max(promptRef.current.scrollHeight, compact ? 56 : 76)}px`;
  }, [draft.prompt, compact]);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (stage === "task") promptRef.current?.focus();
    else headingRef.current?.focus();
  }, [stage]);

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

  function changeSample(next: LandingSampleId) {
    selectSample(next);
    setReviewed(null);
    goTo("task", `${next === "morning" ? "Morning brief" : "Weekly recap"} selected. Your saved sample draft is preserved.`);
  }

  function addDetails() {
    if (!draft.prompt.trim()) {
      setError("Add a task before choosing its time and delivery.");
      promptRef.current?.focus();
      return;
    }
    goTo("details", "Choose the time and example destination, then review the routine.");
  }

  function reviewRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.prompt.trim() || !draft.time || !draft.destination) {
      setError("Add a task, time, and destination before reviewing.");
      return;
    }
    setReviewed({ sampleId, prompt: draft.prompt.trim(), time: draft.time, destination: draft.destination });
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
    if ((stage !== "activated" && stage !== "task") || !reviewed && stage !== "task") return;
    if (stage === "task") {
      setReviewed({ sampleId, prompt: draft.prompt.trim() || sample.prompt, time: draft.time, destination: draft.destination });
    }
    goTo("result", "Synthetic sample opened. No accounts were read and no message was sent.");
  }

  const routineSummary = reviewed && (
    <dl className={styles.summary}>
      <div><dt>Task</dt><dd>{reviewed.prompt}</dd></div>
      <div><dt>Schedule</dt><dd>{sample.schedule} at {reviewed.time}<span>Local time · example schedule</span></dd></div>
      <div><dt>Delivery</dt><dd>{reviewed.destination}</dd></div>
    </dl>
  );

  return (
    <section className={`${styles.console} ${compact ? styles.compact : ""}`} data-stage={stage} data-routine-demo={compact ? "hero" : "studio"} aria-label="Interactive Aevlo routine example">
      <div className={styles.chrome}>
        <span className={styles.windowDots} aria-hidden="true"><i /><i /><i /></span>
        <span className={styles.chromeTitle}>Aevlo <span>/ routine studio</span></span>
      </div>

      <div className={styles.taskPicker} role="group" aria-label="Choose an example task">
        <button type="button" aria-pressed={sampleId === "morning"} onClick={() => changeSample("morning")}><Sun aria-hidden="true" />Morning brief</button>
        <button type="button" aria-pressed={sampleId === "weekly"} onClick={() => changeSample("weekly")}><CalendarDays aria-hidden="true" />Weekly recap</button>
      </div>

      <div className={styles.body}>
        {stage === "task" && <>
          <h3 ref={headingRef} tabIndex={-1}>What should Aevlo handle?</h3>
          <label className={styles.srOnly} htmlFor={`${id}-prompt`}>Task prompt</label>
          <textarea ref={promptRef} id={`${id}-prompt`} className={styles.prompt} value={draft.prompt} onChange={(event) => { updateDraft({ prompt: event.target.value }); setError(""); }} maxLength={600} rows={2} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : `${id}-task-help`} />
          <p id={`${id}-task-help`} className={styles.helper}>Make it yours. You’ll review every detail before saving. This is synthetic sample content.</p>
          {error && <p className={styles.error} id={`${id}-error`} role="alert">{error}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={addDetails}>Set time &amp; delivery<ArrowRight aria-hidden="true" /></button>
            {compact && <button type="button" className={styles.textButton} onClick={inspectResult}>Show sample result<ArrowRight aria-hidden="true" /></button>}
          </div>
        </>}

        {stage === "details" && <form onSubmit={reviewRoutine}>
          <h3 ref={headingRef} tabIndex={-1}>Where and when?</h3>
          <p className={styles.description}>{sample.name} · {sample.schedule.toLowerCase()}</p>
          <div className={styles.fields}>
            <label htmlFor={`${id}-time`}><span><Clock3 aria-hidden="true" />Time</span><select id={`${id}-time`} value={draft.time} onChange={(event) => updateDraft({ time: event.target.value })} required><option value="" disabled>Choose a time</option><option value="08:30">08:30</option><option value="16:00">16:00</option><option value="18:00">18:00</option></select></label>
            <label htmlFor={`${id}-destination`}><span><Mail aria-hidden="true" />Delivery</span><select id={`${id}-destination`} value={draft.destination} onChange={(event) => updateDraft({ destination: event.target.value })} required><option value="" disabled>Choose a destination</option><option value="Example inbox">Example inbox</option><option value="Example Slack channel">Example Slack channel</option></select></label>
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
          <h3 ref={headingRef} tabIndex={-1}>{sample.resultTitle}</h3>
          <div className={styles.resultLabel}><Check aria-hidden="true" />Synthetic sample result</div>
          {routineSummary}
          <ul className={styles.resultList}>{sample.resultItems.map((item) => <li key={item.label}><span>{item.label}</span><strong>{item.title}</strong><p>{item.detail}</p></li>)}</ul>
          <p className={styles.helper}>Illustrative {sample.name.toLowerCase()} content. It echoes your selected schedule and destination, but no real accounts were read.</p>
          <div className={styles.actions}><a href="/sign-up" className={styles.primary}>Create your first agent<ArrowRight aria-hidden="true" /></a><button type="button" className={styles.textButton} onClick={() => edit("task")}>Change the task<ArrowRight aria-hidden="true" /></button></div>
        </>}
      </div>

      <div className={styles.footer}>
        <span className={styles.stageLabel}><span className={styles.statusDot} aria-hidden="true" />{stageLabels[stage]}</span>
        <button type="button" className={styles.reset} onClick={() => goTo("task", "Reset to the current saved sample draft. No edits were discarded.")} aria-label="Reset routine example"><RotateCcw aria-hidden="true" /><span>Reset</span></button>
      </div>
      <p className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
    </section>
  );
}

export default RoutineDemo;
