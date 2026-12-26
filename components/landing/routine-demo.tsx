"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUpRight, Check, ChevronLeft, Clock3, RotateCcw, Undo2 } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import { initialLandingDrafts, type LandingSampleDraft } from "./landing-samples";
import { cadenceLabel, deliveryTool, RunSteps, SamplePicker, SampleReceipt, SampleTools } from "./routine-preview";
import styles from "./routine-demo.module.css";

const steps = {
  task: "Task",
  details: "Schedule",
  review: "Review",
  saved: "Saved inactive",
  activated: "Sample run",
  result: "Sample result",
};
type Stage = keyof typeof steps;

function StudioSteps({ disclosure }: { disclosure: string }) {
  const id = useId();
  const { sampleId, sample, draft, updateDraft } = useLandingSample();
  const defaults = initialLandingDrafts[sampleId];
  const [step, setStep] = useState<Stage>("task");
  const [reviewed, setReviewed] = useState<LandingSampleDraft | null>(null);
  const [previous, setPrevious] = useState<LandingSampleDraft | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);

  // An edit in the scheduler invalidates an earlier review in this studio.
  const stage = reviewed && reviewed !== draft ? "task" : step;
  const number = Object.keys(steps).indexOf(stage) + 1;
  const edited = draft.prompt !== defaults.prompt || draft.time !== defaults.time ||
    draft.destination !== defaults.destination || draft.days.join() !== defaults.days.join();
  const validSchedule = draft.time && draft.destination && draft.days.length > 0;

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    body.current?.querySelector<HTMLElement>(stage === "task" ? "textarea" : "h2")?.focus();
  }, [stage]);

  function goTo(next: Stage, message: string) {
    moveFocus.current = next !== stage && Boolean(body.current?.contains(document.activeElement));
    setStep(next);
    setAnnouncement(message);
    setError("");
    if (next === "task" || next === "details") setReviewed(null);
    if (next !== "task") setPrevious(null);
  }

  function addDetails(skip = false) {
    if (!draft.prompt.trim()) {
      setError("Add a task to continue.");
      body.current?.querySelector("textarea")?.focus();
      return;
    }
    if (skip && validSchedule) {
      setReviewed(draft);
      goTo("result", "Sample result ready. No message was sent.");
    } else {
      goTo("details", "Choose the time and example destination.");
    }
  }

  function reviewRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validSchedule) {
      setError("Choose a time, day and destination before reviewing.");
      return;
    }
    setReviewed(draft);
    goTo("review", "Review your task, schedule and destination before saving.");
  }

  function reset() {
    if (previous && !edited) {
      updateDraft(previous);
      setPrevious(null);
      goTo("task", "Your edits are restored.");
    } else {
      if (edited) {
        setPrevious(draft);
        updateDraft(defaults);
      }
      goTo("task", "Example reset to the original task and schedule.");
    }
  }

  return <>
    <div className={styles.body} ref={body} data-stage={stage}>
      <div key={stage} className={styles.step}>
        {stage === "task" && <>
          <h2 tabIndex={-1}><label htmlFor={`${id}-prompt`}>What should Aevlo handle?</label></h2>
          <div className={styles.editor}>
            <div className={styles.grow}>
              <span aria-hidden="true">{draft.prompt} </span>
              <textarea
                id={`${id}-prompt`} aria-label="Task prompt" value={draft.prompt}
                onChange={(event) => { updateDraft({ prompt: event.target.value }); setPrevious(null); setError(""); }}
                maxLength={600} rows={2} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : disclosure}
              />
            </div>
            <div className={styles.context}>
              <SampleTools />
              <span><Clock3 size={14} aria-hidden="true" />{cadenceLabel(draft.days)} · {draft.time || "Set time"}</span>
            </div>
          </div>
          {error && <p className={styles.error} id={`${id}-error`} role="alert">{error}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => addDetails()}>Set time &amp; delivery<ArrowRight aria-hidden="true" /></button>
            <button type="button" className={styles.textButton} onClick={() => addDetails(true)}>Show sample result</button>
          </div>
        </>}

        {stage === "details" && <form onSubmit={reviewRoutine}>
          <h2 tabIndex={-1}>Where and when?</h2>
          <p className={styles.description}>{cadenceLabel(draft.days)} · {draft.time || "Time needed"} local time</p>
          {!draft.days.length && <button type="button" className={styles.textButton} onClick={() => updateDraft({ days: defaults.days })}>Restore {sample.schedule.toLowerCase()} schedule</button>}
          <div className={styles.fields}>
            <label><span><Clock3 aria-hidden="true" />Time</span>
              <input type="time" value={draft.time} onChange={(event) => updateDraft({ time: event.target.value })} required />
            </label>
            <label><span><IntegrationBrandIcon slug={deliveryTool(draft.destination)} size={17} />Delivery</span>
              <select value={draft.destination} onChange={(event) => updateDraft({ destination: event.target.value })} required>
                <option>Example inbox</option>
                <option>Example Slack channel</option>
              </select>
            </label>
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.textButton} onClick={() => goTo("task", "Edit the task.")}><ChevronLeft aria-hidden="true" />Edit task</button>
            <button type="submit" className={styles.primary}>Review routine<ArrowRight aria-hidden="true" /></button>
          </div>
        </form>}

        {(stage === "review" || stage === "saved") && <>
          <h2 tabIndex={-1}>{stage === "saved" ? "Saved. Still inactive." : "Review your routine"}</h2>
          {stage === "saved" && <p className={styles.description}>You decide when to activate the example.</p>}
          <dl className={styles.summary}>
            <div><dt>Task</dt><dd>{draft.prompt}</dd></div>
            <div><dt>Schedule</dt><dd>{cadenceLabel(draft.days)} · {draft.time} local time</dd></div>
            <div><dt>Delivery</dt><dd><IntegrationBrandIcon slug={deliveryTool(draft.destination)} size={17} /> {draft.destination}</dd></div>
          </dl>
          <div className={styles.actions}>
            <button type="button" className={styles.textButton} onClick={() => goTo("details", "Edit schedule and delivery.")}>Edit details</button>
            {stage === "review" ?
              <button type="button" className={styles.primary} onClick={() => goTo("saved", "Sample saved inactive. Activate it when ready.")}>Save example inactive<ArrowRight aria-hidden="true" /></button> :
              <button type="button" className={styles.primary} onClick={() => goTo("activated", "Example activated locally. No real routine was scheduled.")}>Activate example<ArrowRight aria-hidden="true" /></button>}
          </div>
        </>}

        {stage === "activated" && <>
          <h2 tabIndex={-1}>{sample.name} · sample run</h2>
          <RunSteps compact onComplete={() => goTo("result", "Sample result ready. No message was sent.")} />
          <div className={styles.actions}>
            <button type="button" className={styles.textButton} onClick={() => goTo("task", "Back to your draft.")}>Edit example</button>
            <button type="button" className={styles.primary} onClick={() => goTo("result", "Sample result ready. No message was sent.")}>Inspect sample result<ArrowRight aria-hidden="true" /></button>
          </div>
        </>}

        {stage === "result" && <>
          <h2 tabIndex={-1}><Check className={styles.check} aria-hidden="true" />{sample.name}<span className={styles.suffix}> · sample result</span></h2>
          <SampleReceipt compact />
          <div className={styles.actions}>
            <Link href="/sign-up" className={styles.primary}>Create your first agent<ArrowUpRight aria-hidden="true" /></Link>
            <button type="button" className={styles.textButton} onClick={() => goTo("task", "Back to your draft.")}>Change the task</button>
          </div>
        </>}
      </div>
    </div>
    <div className={styles.footer}>
      <span className={styles.progress} aria-hidden="true">{Object.keys(steps).map((name, index) => <i key={name} data-filled={index < number} />)}</span>
      <span>{previous && !edited ? "Example reset" : steps[stage]}</span>
      {stage === "task" && !edited && !previous ? (
        <a href="#monitoring" className={styles.reset}>Try a website alert<ArrowDown aria-hidden="true" /></a>
      ) : (
        <button type="button" className={styles.reset} onClick={reset} aria-label={previous && !edited ? "Undo reset" : "Reset routine example"}>
          {previous && !edited ? <><Undo2 aria-hidden="true" />Undo</> : <><RotateCcw aria-hidden="true" />Reset</>}
        </button>
      )}
    </div>
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
  </>;
}

export function RoutineDemo({ compact = false }: { compact?: boolean }) {
  const { sampleId } = useLandingSample();
  const id = useId();
  return (
    <section className={styles.console} data-routine-demo={compact ? "hero" : "studio"} aria-label="Interactive Aevlo routine example">
      <div className={styles.chrome}>
        <BrandMark /><strong>Routine studio</strong>
        <span>Interactive sample</span>
      </div>
      <p className={styles.disclosure} id={id}>Uses preset data. No accounts connected or messages sent.</p>
      <SamplePicker studio />
      <StudioSteps key={sampleId} disclosure={id} />
    </section>
  );
}

export default RoutineDemo;
