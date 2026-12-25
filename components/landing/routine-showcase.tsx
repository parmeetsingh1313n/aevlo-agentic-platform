"use client";

import { useId, useState } from "react";
import { ArrowRight, Check, ChevronDown, CircleAlert, Pause, Play, RotateCcw, SlidersHorizontal } from "lucide-react";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import { initialLandingDrafts, type LandingSampleDraft } from "./landing-samples";
import { cadenceLabel, deliveryTool, RunSteps, SamplePicker, SampleReceipt, weekdays } from "./routine-preview";
import styles from "./routine-showcase.module.css";

type Approval = "draft" | "review" | "inactive" | "active";
const statusLabels: Record<Approval, string> = {
  active: "Active sample", draft: "Draft", review: "Ready for review", inactive: "Saved inactive",
};
const nextAction: Record<Approval, { next: Approval; label: string }> = {
  draft: { next: "review", label: "Review routine" },
  review: { next: "inactive", label: "Save inactive" },
  inactive: { next: "active", label: "Activate example" },
  active: { next: "inactive", label: "Pause example" },
};

function ClockFace({ time }: { time: string }) {
  const [hours, minutes] = time.split(":").map(Number);
  return (
    <svg className={styles.clock} viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="46" />
      <circle cx="50" cy="50" r="39" pathLength="60" strokeDasharray=".25 .75" strokeWidth="3" />
      <circle cx="50" cy="50" r="37" pathLength="60" strokeDasharray=".45 4.55" strokeWidth="7" />
      {time && <>
        <path d="M50 50V29" strokeWidth="5" style={{ transform: `rotate(${(hours % 12) * 30 + minutes / 2}deg)` }} />
        <path d="M50 50V20" strokeWidth="3" style={{ transform: `rotate(${minutes * 6}deg)` }} />
        <circle cx="50" cy="50" r="4" fill="var(--primary)" stroke="none" />
      </>}
    </svg>
  );
}

function RoutinePanel({ duration, setDuration }: { duration: string; setDuration: (value: string) => void }) {
  const { sampleId, sample, draft, updateDraft } = useLandingSample();
  const [plan, setPlan] = useState<{ draft: LandingSampleDraft; approval: Approval }>({
    draft: initialLandingDrafts[sampleId], approval: "active",
  });
  const [receipt, setReceipt] = useState<LandingSampleDraft | null>(null);
  const [pass, setPass] = useState(0);
  const [open, setOpen] = useState(false);
  const editId = useId();
  const approval = plan.draft === draft ? plan.approval : "draft";
  const active = approval === "active";
  const completed = receipt === draft;
  const missing = !draft.prompt.trim() ? "Enter a task in the routine studio." :
    !draft.days.length || !draft.time ? "Choose a time and at least one day." : "";
  const { label, next } = nextAction[approval];

  function editSchedule(partial: Partial<LandingSampleDraft>) {
    updateDraft(partial);
    setReceipt(null);
  }

  function toggleDay(day: number) {
    const days = draft.days.includes(day)
      ? draft.days.filter((item) => item !== day)
      : [...draft.days, day].sort((a, b) => a - b);
    editSchedule({ days });
  }

  function advance() {
    if (missing) return;
    setPlan({ approval: next, draft });
    setOpen(false);
    setReceipt(null);
  }

  function toggleReceipt() {
    if (completed) {
      setReceipt(null);
      setPass((value) => value + 1);
    } else {
      setReceipt(draft);
    }
  }

  return (
    <div className={styles.workspace} data-approval={approval} data-complete={completed}>
      <aside className={styles.configuration} aria-label="Routine schedule">
        <div className={styles.clockRow}>
          <ClockFace time={draft.time} />
          <div>
            <h3>{draft.time || "Set time"}</h3>
            <p>{cadenceLabel(draft.days)}</p>
          </div>
        </div>
        <p className={styles.instruction}>{draft.prompt}</p>
        <button type="button" className={styles.edit} aria-expanded={open} aria-controls={editId} onClick={() => setOpen(!open)}>
          <SlidersHorizontal size={16} />Edit schedule<ChevronDown size={16} />
        </button>
        <div hidden={!open} id={editId} className={styles.editor}>
          <fieldset className={styles.days}>
            <legend>Repeat on</legend>
            {weekdays.map((day, index) => (
              <button type="button" key={day} aria-pressed={draft.days.includes(index)} onClick={() => toggleDay(index)}>{day}</button>
            ))}
          </fieldset>
          <div className={styles.fields}>
            <label>Local time
              <input type="time" value={draft.time} onChange={(event) => editSchedule({ time: event.target.value })} required />
            </label>
            <label>Duration
              <select value={duration} onChange={(event) => { setDuration(event.target.value); editSchedule({}); }}>
                <option>Until paused</option><option>4 weeks</option><option>8 weeks</option>
              </select>
            </label>
          </div>
        </div>
        <div className={styles.approval}>
          <span role="status" className={styles.status}>
            {missing ? <><CircleAlert size={16} />Needs attention</> : statusLabels[approval]}
          </span>
          <button type="button" className={styles.action} onClick={advance} disabled={Boolean(missing)}>
            {label}{active ? <Pause size={15} /> : next === "active" ? <Play size={15} /> : <ArrowRight size={15} />}
          </button>
        </div>
        {missing && <p className={styles.warning} role="alert">{missing}</p>}
      </aside>

      <div className={styles.stage}>
        <div className={styles.toolbar}>
          <h3>{sample.name}</h3>
          <button type="button" onClick={toggleReceipt} disabled={Boolean(missing)}>
            {completed ? active ? <>Replay sample<RotateCcw size={15} /></> : "Hide preview" : <>Show sample result<ArrowRight size={16} /></>}
          </button>
        </div>
        <div className={styles.flow}>
          <div className={styles.trace}>
            <p role="status" className={styles.label}>
              {completed ? <><Check size={17} />Sample result ready</> : active ? "Example workflow" : "Routine summary"}
            </p>
            {active ? (
              <RunSteps key={pass} completed={completed} onComplete={() => setReceipt(draft)} />
            ) : (
              <dl className={styles.review}>
                <div><dt>Repeat</dt><dd>{cadenceLabel(draft.days)}</dd></div>
                <div><dt>Local time</dt><dd>{draft.time || "Set time"}</dd></div>
                <div><dt>Duration</dt><dd>{duration}</dd></div>
                <div><dt>Delivery</dt><dd>{draft.destination}</dd></div>
              </dl>
            )}
          </div>
          <div className={styles.output}>
            {completed ? <SampleReceipt /> : (
              <div className={styles.placeholder} key={approval}>
                <div className={styles.envelope} aria-hidden="true">
                  <div><IntegrationBrandIcon slug={deliveryTool(draft.destination)} size={24} /><i /><i /></div>
                </div>
                <strong>{draft.destination}</strong>
                <p>{active ? "Your sample message will appear here." : approval === "inactive"
                  ? "The example is paused until you activate it." : "Review your schedule. New routines save inactive."}</p>
              </div>
            )}
          </div>
        </div>
        <div className={styles.benchFooter}>
          <span>{duration} · Local time</span>
          <span>{active && completed ? "1 sample run · no delivery" : "Illustrative only · no delivery"}</span>
        </div>
      </div>
    </div>
  );
}

export function RoutineShowcase() {
  const { sampleId } = useLandingSample();
  const [durations, setDurations] = useState({ morning: "Until paused", weekly: "Until paused" });
  return (
    <section className={styles.section} id="routine-showcase" data-routine-showcase data-selected-sample={sampleId} aria-labelledby="routine-heading">
      <div className={styles.inner}>
        <div className={styles.introduction}>
          <div>
            <h2 id="routine-heading">Give good work a rhythm.</h2>
            <p>Pick the days, set a time and see how your agent prepares a result.</p>
          </div>
          <SamplePicker />
        </div>
        <RoutinePanel
          key={sampleId}
          duration={durations[sampleId]}
          setDuration={(duration) => setDurations({ ...durations, [sampleId]: duration })}
        />
      </div>
    </section>
  );
}

export default RoutineShowcase;