"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, CalendarDays, Check, Clock3, FileText, Globe2, Layers3, Mail, Send, Sun } from "lucide-react";
import { useLandingSample } from "./landing-sample-context";
import type { LandingSampleId } from "./landing-samples";
import styles from "./routine-showcase.module.css";

type View = "schedule" | "run" | "result";
type Approval = "draft" | "review" | "inactive" | "active";
type Schedule = { cadence: "selected" | "daily"; days: number[]; time: string; duration: string };
type RunReceipt = { id: string; title: string; detail: string };

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const phases = [
  { title: "Queued", detail: "The illustrative scheduled moment arrives", icon: Clock3, duration: 1100 },
  { title: "Gather context", detail: "Bring the sample task and sources together", icon: Layers3, duration: 1500 },
  { title: "Use the right tools", detail: "Coordinate the reviewed sample steps", icon: Globe2, duration: 1700 },
  { title: "Deliver the result", detail: "Prepare the synthetic sample receipt", icon: Send, duration: 1900 },
] as const;

function cadenceLabel(schedule: Schedule) {
  if (schedule.cadence === "daily") return "Every day";
  if (schedule.days.join(",") === "0,1,2,3,4") return "Every weekday";
  return schedule.days.map((day) => weekdays[day]).join(", ") || "Choose a day";
}

export function RoutineShowcase() {
  const id = useId();
  const { sampleId, sample, draft, selectSample, updateDraft } = useLandingSample();
  const panelRef = useRef<HTMLDivElement>(null);
  const [duration, setDuration] = useState("Until paused");
  const [reviewed, setReviewed] = useState<Schedule | null>(null);
  const [approval, setApproval] = useState<Approval>("active");
  const [view, setView] = useState<View>("run");
  const [phase, setPhase] = useState(0);
  const [history, setHistory] = useState<RunReceipt[]>([]);
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [loopVersion, setLoopVersion] = useState(0);
  const [playbackActive, setPlaybackActive] = useState(true);
  const [message, setMessage] = useState("Explore the schedule, workflow, and result.");
  const epoch = useRef(0);
  const phaseRef = useRef(0);
  const playback = useRef({ active: true, visible: false, hidden: false, reduced: false });
  const schedule: Schedule = { cadence: "selected", days: [...draft.days], time: draft.time, duration };
  const eligible = approval === "active" && inView && pageVisible && !reducedMotion && playbackActive && phase < phases.length - 1;
  const tabs: View[] = ["schedule", "run", "result"];

  // The selected sample is shared with the agent and hero demos; reset only the local playback view.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setReviewed(null);
    setApproval("active");
    setView("run");
    setPhase(0);
    phaseRef.current = 0;
    playback.current.active = true;
    setPlaybackActive(true);
    setHistory([]);
    setMessage(`${sample.name}: illustrative sample selected.`);
  }, [sampleId, sample.name]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const playbackState = playback.current;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    function updateMotion() {
      playbackState.reduced = media.matches;
      setReducedMotion(media.matches);
    }
    function updateVisibility() {
      playbackState.hidden = document.hidden;
      setPageVisible(!document.hidden);
    }
    updateMotion();
    updateVisibility();
    media.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = new IntersectionObserver(([entry]) => {
      playbackState.visible = entry.isIntersecting;
      setInView(entry.isIntersecting);
    }, { threshold: 0 });
    if (panelRef.current) observer.observe(panelRef.current);
    return () => {
      playbackState.visible = false;
      observer.disconnect();
      media.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  function invalidateTimer() {
    epoch.current++;
    setLoopVersion(epoch.current);
  }

  const addReceipt = useCallback(() => {
    setHistory((previous) => previous.length ? previous : [{ id: sampleId, title: sample.name, detail: "Synthetic sample result" }]);
  }, [sampleId, sample.name]);

  const advancePhase = useCallback(() => {
    if (!playback.current.active) return;
    const next = Math.min(phaseRef.current + 1, phases.length - 1);
    phaseRef.current = next;
    setPhase(next);
    if (next >= 3) {
      addReceipt();
      playback.current.active = false;
      setPlaybackActive(false);
    }
  }, [addReceipt]);

  useEffect(() => {
    if (!eligible) return;
    const version = loopVersion;
    const timer = window.setTimeout(() => {
      const current = playback.current;
      if (epoch.current !== version || !current.active || !current.visible || current.hidden || current.reduced || document.hidden) return;
      advancePhase();
    }, phases[phase].duration);
    return () => window.clearTimeout(timer);
  }, [eligible, phase, loopVersion, advancePhase]);

  function chooseSample(next: LandingSampleId) {
    invalidateTimer();
    playback.current.active = true;
    setPlaybackActive(true);
    selectSample(next);
  }

  function editSchedule(next: Schedule) {
    invalidateTimer();
    playback.current.active = false;
    setPlaybackActive(false);
    updateDraft({ days: next.days, time: next.time });
    setDuration(next.duration);
    setReviewed(null);
    setApproval("draft");
    phaseRef.current = 0;
    setPhase(0);
    setHistory([]);
    setMessage("Schedule changed. Review it again before saving and activating.");
  }

  function toggleDay(day: number) {
    const days = schedule.days.includes(day) ? schedule.days.filter((item) => item !== day) : [...schedule.days, day].sort((a, b) => a - b);
    editSchedule({ ...schedule, days });
  }

  function reviewSchedule() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) || !schedule.days.length) {
      setMessage("Choose a valid time and at least one scheduled day.");
      return;
    }
    setReviewed({ ...schedule, days: [...schedule.days] });
    setApproval("review");
    setMessage("Review the schedule below. Saving will leave the sample inactive.");
  }

  function saveInactive() {
    if (approval !== "review" || !reviewed) return;
    setApproval("inactive");
    setMessage("Sample saved inactive. Activate it when you are ready.");
  }

  function activateSample() {
    if (approval !== "inactive" || !reviewed) return;
    invalidateTimer();
    playback.current.active = true;
    setPlaybackActive(true);
    setApproval("active");
    phaseRef.current = 0;
    setPhase(0);
    setView("run");
    setMessage("Edited sample activated. Its illustrative run is ready.");
  }

  function deactivateSample() {
    invalidateTimer();
    playback.current.active = false;
    setPlaybackActive(false);
    setApproval("inactive");
    setMessage("Sample inactive. Its playback is paused.");
  }

  function showSampleResult() {
    invalidateTimer();
    playback.current.active = false;
    setPlaybackActive(false);
    phaseRef.current = 3;
    setPhase(3);
    addReceipt();
    setView("result");
    setMessage("Synthetic sample result opened. No accounts were read and no message was sent.");
  }

  const output = <div className={styles.output} data-ready={phase >= 3}>
    <div className={styles.outputHeader}><FileText aria-hidden="true" /><span>{phase >= 3 ? "Sample result ready" : "Sample output preview"}</span><span className={styles.runId}>Illustrative</span></div>
    <h3>{sample.resultTitle}</h3>
    <ul className={styles.outputList}>{sample.resultItems.map((item) => <li key={item.label}><span>{item.label}</span><strong>{item.title}</strong><p>{item.detail}</p></li>)}</ul>
    <div className={styles.delivery}><Mail aria-hidden="true" /><span>{draft.destination || sample.destination}</span>{phase >= 3 && <Check aria-label="Sample result ready" />}</div>
  </div>;

  return <section className={styles.section} id="routine-showcase" data-routine-showcase data-selected-sample={sampleId} aria-labelledby={`${id}-heading`}>
    <div className={styles.inner}>
      <div className={styles.introduction}>
        <h2 id={`${id}-heading`}>Give good work<br />a rhythm.</h2>
        <div><p>One brief before your day begins. One recap before the week ends. Aevlo keeps recurring work moving on the schedule you choose.</p><p className={styles.mechanism}>Illustrative routine only. Review the task, tools and timing before anything would be activated.</p></div>
      </div>

      <div className={styles.workbench} ref={panelRef} data-playing={eligible} data-approval={approval}>
        <div className={styles.benchHeader}>
          <div className={styles.templatePicker} role="group" aria-label="Choose a routine template">
            <button type="button" data-routine-template="morning" aria-pressed={sampleId === "morning"} onClick={() => chooseSample("morning")}><Sun aria-hidden="true" />Morning brief</button>
            <button type="button" data-routine-template="weekly" aria-pressed={sampleId === "weekly"} onClick={() => chooseSample("weekly")}><Globe2 aria-hidden="true" />Weekly recap</button>
          </div>
          <span className={styles.sampleBadge}>Sample</span>
        </div>

        <div className={styles.workspace}>
          <aside className={styles.configuration} aria-label="Routine schedule">
            <h3>Your schedule.</h3>
            <p className={styles.instruction}>{sample.prompt}</p>
            <label className={styles.field} htmlFor={`${id}-cadence`}><span>Repeat</span><select id={`${id}-cadence`} value="selected" onChange={() => undefined}><option value="selected">On selected days</option></select></label>
            <fieldset className={styles.days}><legend>Days</legend>{weekdays.map((day, index) => <button type="button" key={day} aria-pressed={schedule.days.includes(index)} onClick={() => toggleDay(index)}>{day}</button>)}</fieldset>
            <div className={styles.scheduleFields}>
              <label className={styles.field} htmlFor={`${id}-time`}><span>At</span><input id={`${id}-time`} type="time" value={schedule.time} onChange={(event) => editSchedule({ ...schedule, time: event.target.value })} required /></label>
              <label className={styles.field} htmlFor={`${id}-duration`}><span>Duration</span><select id={`${id}-duration`} value={schedule.duration} onChange={(event) => editSchedule({ ...schedule, duration: event.target.value })}><option>Until paused</option><option>4 weeks</option><option>8 weeks</option></select></label>
            </div>
            <p className={styles.timezone}>Local time · sample schedule</p>
            <div className={styles.approval}>
              <span className={styles.approvalState}>{approval === "active" ? "Active sample" : approval === "inactive" ? "Saved · inactive" : approval === "review" ? "Ready for review" : "Unsaved changes"}</span>
              {approval === "draft" && <button type="button" className={styles.action} onClick={reviewSchedule}>Review routine<ArrowRight aria-hidden="true" /></button>}
              {approval === "review" && reviewed && <><dl className={styles.review}><div><dt>Repeat</dt><dd>{cadenceLabel(reviewed)}</dd></div><div><dt>Time</dt><dd>{reviewed.time}</dd></div><div><dt>Duration</dt><dd>{reviewed.duration}</dd></div></dl><button type="button" className={styles.action} onClick={saveInactive}>Save inactive<ArrowRight aria-hidden="true" /></button></>}
              {approval === "inactive" && <button type="button" className={styles.action} onClick={activateSample}>Activate example<ArrowRight aria-hidden="true" /></button>}
              {approval === "active" && <button type="button" className={styles.quietAction} onClick={deactivateSample}>Make example inactive<ArrowRight aria-hidden="true" /></button>}
              <p className={styles.status} role="status" aria-live="polite">{message}</p>
            </div>
          </aside>

          <div className={styles.stage}>
            <div className={styles.stageToolbar}>
              <div className={styles.tabs} role="tablist" aria-label="Routine view">{tabs.map((tab, index) => <button key={tab} type="button" role="tab" id={`${id}-tab-${tab}`} aria-controls={`${id}-panel`} aria-selected={view === tab} tabIndex={view === tab ? 0 : -1} onClick={() => setView(tab)} onKeyDown={(event) => { let target = index; if (event.key === "ArrowRight") target = (index + 1) % tabs.length; else if (event.key === "ArrowLeft") target = (index + tabs.length - 1) % tabs.length; else if (event.key === "Home") target = 0; else if (event.key === "End") target = tabs.length - 1; else return; event.preventDefault(); setView(tabs[target]); }}>{tab === "schedule" ? "Schedule" : tab === "run" ? "Run" : "Result"}</button>)}</div>
              <button type="button" className={styles.quietAction} onClick={showSampleResult}>Show sample result</button>
            </div>

            <div className={styles.viewPanel} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${view}`} tabIndex={0}>
              {view === "run" && <div className={styles.runLayout}>
                <div className={styles.workflow} role="list" aria-label="Sample workflow">
                  <div className={styles.track} aria-hidden="true"><div style={{ "--progress": phase / (phases.length - 1) } as CSSProperties} />{eligible && <span className={styles.traveler} />}</div>
                  {phases.map((item, index) => { const Icon = item.icon; return <div key={item.title} role="listitem" aria-current={index === phase ? "step" : undefined} className={styles.workflowItem} data-state={index === phase ? "current" : index < phase ? "complete" : "upcoming"}>
                    <span className={styles.node}>{index < phase ? <Check aria-hidden="true" /> : <Icon aria-hidden="true" />}{index === phase && <span className={styles.orbiter} aria-hidden="true" />}</span>
                    <div><strong>{item.title}</strong><p>{item.detail}</p></div>
                  </div>; })}
                  <p className={styles.playbackStatus}>{approval !== "active" ? "Activate the reviewed example to preview a run." : reducedMotion ? "Reduced motion · use Show sample result for the same receipt." : phase >= 3 ? "Completed sample · no delivery made" : "Active sample playback · illustrative only"}</p>
                </div>
                {output}
              </div>}
              {view === "schedule" && <div className={styles.scheduleView}>
                <CalendarDays aria-hidden="true" /><h3>{cadenceLabel(schedule)}.<br />At {schedule.time || "your chosen time"}.</h3>
                <p>A task, a cadence, and a clear place for the result. New routines save inactive; activation enables their schedule.</p>
                <dl className={styles.plan}><div><dt>Sources</dt><dd>{sample.tools.join(" · ")}</dd></div><div><dt>Duration</dt><dd>{schedule.duration}</dd></div><div><dt>Result</dt><dd>{draft.destination || sample.destination}</dd></div></dl>
                <div className={styles.history}><h4>Sample run history</h4>{history.length ? history.map((receipt) => <div key={receipt.id}><span>{receipt.title}</span><span><Check aria-hidden="true" />{receipt.detail}</span></div>) : <><p>No sample receipt has been opened yet.</p><button type="button" className={styles.textButton} onClick={showSampleResult}>Show sample result<ArrowRight aria-hidden="true" /></button></>}</div>
              </div>}
              {view === "result" && <div className={styles.resultView}>{output}<div className={styles.history}><h4>Sample run history</h4>{history.length ? history.map((receipt) => <div key={receipt.id}><span>{receipt.title}</span><span><Check aria-hidden="true" />{receipt.detail}</span></div>) : <><p>No sample receipt has been opened yet.</p><button type="button" className={styles.textButton} onClick={showSampleResult}>Show sample result<ArrowRight aria-hidden="true" /></button></>}</div></div>}
            </div>
          </div>
        </div>
        <div className={styles.benchFooter}><span><Clock3 aria-hidden="true" />{cadenceLabel(schedule)} · {schedule.time || "time needed"}</span><span>Illustrative routine and results · no delivery made</span></div>
      </div>
    </div>
  </section>;
}

export default RoutineShowcase;
