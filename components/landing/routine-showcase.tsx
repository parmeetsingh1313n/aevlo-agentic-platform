"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, CalendarDays, Check, Clock3, FileText, Globe2, Layers3, Mail, RotateCcw, Send, Sun } from "lucide-react";
import styles from "./routine-showcase.module.css";

type Template = "morning" | "research";
type View = "schedule" | "run" | "result";
type Approval = "draft" | "review" | "inactive" | "active";
type Schedule = { cadence: "selected" | "daily"; days: number[]; time: string; duration: string };
type RunReceipt = { run: number; title: string; time: string };

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const presets = {
  morning: {
    name: "Morning brief",
    instruction: "Gather today’s calendar, important emails, and priorities into one brief.",
    sources: "Calendar, Gmail, Notion",
    heading: "Your morning, already gathered.",
    schedule: { cadence: "selected", days: [0, 1, 2, 3, 4], time: "08:30", duration: "Until paused" } as Schedule,
    output: [
      ["Your calendar", "09:30 · Product check-in", "Bring the launch checklist and the decisions still waiting on you."],
      ["Important thread", "Confirm the partner review", "The sample inbox has one reply to make before Thursday."],
      ["First priority", "Finish the launch checklist", "Start with the items marked for today, then prepare the review."],
    ],
  },
  research: {
    name: "Weekly research",
    instruction: "Research reusable packaging, compare the sources, and collect useful questions in a document.",
    sources: "Browser, Google Docs",
    heading: "Useful research. Ready to pick up.",
    schedule: { cadence: "selected", days: [4], time: "16:00", duration: "4 weeks" } as Schedule,
    output: [
      ["Research direction", "Compare reusable systems", "Organize the sample notes around collection, cleaning, and return."],
      ["Open question", "How would collection work?", "Keep the assumptions visible before choosing a system."],
      ["Next conversation", "Prepare the supplier questions", "A sample document gathers the points to check with a partner."],
    ],
  },
} as const;

const phases = [
  { title: "Queued", detail: "The scheduled moment arrives", icon: Clock3, duration: 1500 },
  { title: "Gather context", detail: "Bring the task and its sources together", icon: Layers3, duration: 2200 },
  { title: "Use the right tools", detail: "Coordinate the reviewed steps", icon: Globe2, duration: 2400 },
  { title: "Deliver the result", detail: "Keep the result and its run history", icon: Send, duration: 3000 },
  { title: "Ready for next time", detail: "Wait for the next occurrence", icon: RotateCcw, duration: 1900 },
] as const;

function copySchedule(schedule: Schedule): Schedule {
  return { ...schedule, days: [...schedule.days] };
}

function cadenceLabel(schedule: Schedule) {
  if (schedule.cadence === "daily") return "Every day";
  if (schedule.days.join(",") === "0,1,2,3,4") return "Every weekday";
  return schedule.days.map((day) => weekdays[day]).join(", ") || "Choose a day";
}

export function RoutineShowcase() {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [template, setTemplate] = useState<Template>("morning");
  const [schedule, setSchedule] = useState<Schedule>(() => copySchedule(presets.morning.schedule));
  const [reviewed, setReviewed] = useState<Schedule | null>(() => copySchedule(presets.morning.schedule));
  const [approval, setApproval] = useState<Approval>("active");
  const [view, setView] = useState<View>("run");
  const [phase, setPhase] = useState(0);
  const [run, setRun] = useState(1);
  const [history, setHistory] = useState<RunReceipt[]>([]);
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [loopVersion, setLoopVersion] = useState(0);
  const [message, setMessage] = useState("Explore the schedule, workflow, and result.");
  const epoch = useRef(0);
  const phaseRef = useRef(0);
  const runRef = useRef(1);
  const playback = useRef({ active: true, visible: false, hidden: false, reduced: false });
  const selectedTemplate = useRef<Template>("morning");
  const selectedTime = useRef("08:30");
  const sample = presets[template];
  const eligible = approval === "active" && inView && pageVisible && !reducedMotion;
  const tabs: View[] = ["schedule", "run", "result"];

  function invalidateTimer() {
    epoch.current++;
    setLoopVersion(epoch.current);
  }

  const advancePhase = useCallback(() => {
    if (!playback.current.active) return;
    const next = (phaseRef.current + 1) % phases.length;
    phaseRef.current = next;
    setPhase(next);
    if (next === 3) {
      const receipt = { run: runRef.current, title: presets[selectedTemplate.current].name, time: selectedTime.current };
      setHistory((previous) => previous.some((item) => item.run === receipt.run) ? previous : [receipt, ...previous].slice(0, 3));
    }
    if (next === 0) {
      runRef.current++;
      setRun(runRef.current);
    }
    return next;
  }, []);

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

  // One timeout owns each visible sample phase; edits revoke its epoch immediately.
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

  function chooseTemplate(next: Template) {
    invalidateTimer();
    selectedTemplate.current = next;
    selectedTime.current = presets[next].schedule.time;
    setTemplate(next);
    setSchedule(copySchedule(presets[next].schedule));
    setReviewed(copySchedule(presets[next].schedule));
    setApproval("active");
    playback.current.active = true;
    phaseRef.current = 0;
    runRef.current = 1;
    setPhase(0);
    setRun(1);
    setHistory([]);
    setMessage(`${presets[next].name}: preconfigured active sample selected.`);
  }

  function editSchedule(next: Schedule) {
    invalidateTimer();
    playback.current.active = false;
    selectedTime.current = next.time;
    setSchedule(next);
    setReviewed(null);
    setApproval("draft");
    setHistory([]);
    phaseRef.current = 0;
    setPhase(0);
    setMessage("Schedule changed. Review it again before saving and activating.");
  }

  function toggleDay(day: number) {
    const days = schedule.days.includes(day) ? schedule.days.filter((item) => item !== day) : [...schedule.days, day].sort((a, b) => a - b);
    editSchedule({ ...schedule, days });
  }

  function reviewSchedule() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) || (schedule.cadence === "selected" && !schedule.days.length)) {
      setMessage("Choose a valid time and at least one scheduled day.");
      return;
    }
    setReviewed(copySchedule(schedule));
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
    setApproval("active");
    phaseRef.current = 0;
    setPhase(0);
    setMessage("Edited sample activated. Its illustrative run is ready.");
  }

  function deactivateSample() {
    invalidateTimer();
    playback.current.active = false;
    setApproval("inactive");
    setMessage("Sample inactive. Its playback is paused.");
  }

  const output = <div className={styles.output} data-ready={phase >= 3}>
    <div className={styles.outputHeader}><FileText aria-hidden="true" /><span>{phase >= 3 ? "Sample result ready" : "Sample output preview"}</span><span className={styles.runId}>Run {String(run).padStart(2, "0")}</span></div>
    <h3>{sample.heading}</h3>
    <ul className={styles.outputList}>{sample.output.map(([label, title, detail]) => <li key={label}><span>{label}</span><strong>{title}</strong><p>{detail}</p></li>)}</ul>
    <div className={styles.delivery}><Mail aria-hidden="true" /><span>{template === "morning" ? "Example inbox" : "Example document"}</span>{phase >= 3 && <Check aria-label="Sample result ready" />}</div>
  </div>;

  return <section className={styles.section} id="routine-showcase" aria-labelledby={`${id}-heading`}>
    <div className={styles.inner}>
      <div className={styles.introduction}>
        <h2 id={`${id}-heading`}>Give good work<br />a rhythm.</h2>
        <div><p>One brief before your day begins. One research recap before the week ends. Aevlo keeps recurring work moving on the schedule you choose.</p><p className={styles.mechanism}>The Agent SDK orchestrates the steps, with the task, tools, and result kept together.</p></div>
      </div>

      <div className={styles.workbench} ref={panelRef} data-playing={eligible} data-approval={approval}>
        <div className={styles.benchHeader}>
          <div className={styles.templatePicker} role="group" aria-label="Choose a routine template">
            <button type="button" aria-pressed={template === "morning"} onClick={() => chooseTemplate("morning")}><Sun aria-hidden="true" />Morning brief</button>
            <button type="button" aria-pressed={template === "research"} onClick={() => chooseTemplate("research")}><Globe2 aria-hidden="true" />Weekly research</button>
          </div>
        </div>

        <div className={styles.workspace}>
          <aside className={styles.configuration} aria-label="Routine schedule">
            <h3>Your schedule.</h3>
            <p className={styles.instruction}>{sample.instruction}</p>
            <label className={styles.field} htmlFor={`${id}-cadence`}><span>Repeat</span><select id={`${id}-cadence`} value={schedule.cadence} onChange={(event) => editSchedule({ ...schedule, cadence: event.target.value as Schedule["cadence"] })}><option value="selected">On selected days</option><option value="daily">Every day</option></select></label>
            {schedule.cadence === "selected" && <fieldset className={styles.days}><legend>Days</legend>{weekdays.map((day, index) => <button type="button" key={day} aria-pressed={schedule.days.includes(index)} onClick={() => toggleDay(index)}>{day}</button>)}</fieldset>}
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
              <div className={styles.tabs} role="tablist" aria-label="Routine view">{tabs.map((tab, index) => <button key={tab} ref={(element) => { tabRefs.current[index] = element; }} type="button" role="tab" id={`${id}-tab-${tab}`} aria-controls={`${id}-panel`} aria-selected={view === tab} tabIndex={view === tab ? 0 : -1} onClick={() => setView(tab)} onKeyDown={(event) => { let target = index; if (event.key === "ArrowRight") target = (index + 1) % tabs.length; else if (event.key === "ArrowLeft") target = (index + tabs.length - 1) % tabs.length; else if (event.key === "Home") target = 0; else if (event.key === "End") target = tabs.length - 1; else return; event.preventDefault(); setView(tabs[target]); tabRefs.current[target]?.focus(); }}>{tab === "schedule" ? "Schedule" : tab === "run" ? "Run" : "Result"}</button>)}</div>
            </div>

            <div className={styles.viewPanel} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${view}`} tabIndex={0}>
              {view === "run" && <div className={styles.runLayout}>
                <div className={styles.workflow} role="list" aria-label="Sample workflow">
                  <div className={styles.track} aria-hidden="true"><div style={{ "--progress": phase / (phases.length - 1) } as CSSProperties} />{eligible && <span className={styles.traveler} />}</div>
                  {phases.map((item, index) => { const Icon = item.icon; return <div key={item.title} role="listitem" aria-current={index === phase ? "step" : undefined} className={styles.workflowItem} data-state={index === phase ? "current" : index < phase ? "complete" : "upcoming"}>
                    <span className={styles.node}>{index < phase ? <Check aria-hidden="true" /> : <Icon aria-hidden="true" />}{index === phase && <span className={styles.orbiter} aria-hidden="true" />}</span>
                    <div><strong>{index === 2 && template === "research" ? "Browse & compare" : item.title}</strong><p>{index === 2 ? sample.sources : item.detail}</p></div>
                  </div>; })}
                  <p className={styles.playbackStatus}>{approval !== "active" ? "Activate the reviewed example to preview a run." : reducedMotion ? "Reduced motion · explore the Result tab" : "Illustrative run"}</p>
                </div>
                {output}
              </div>}
              {view === "schedule" && <div className={styles.scheduleView}>
                <CalendarDays aria-hidden="true" /><h3>{cadenceLabel(schedule)}.<br />At {schedule.time || "your chosen time"}.</h3>
                <p>A task, a cadence, and a clear place for the result. New routines save inactive; activation enables their schedule.</p>
                <dl className={styles.plan}><div><dt>Sources</dt><dd>{sample.sources}</dd></div><div><dt>Duration</dt><dd>{schedule.duration}</dd></div><div><dt>Result</dt><dd>{template === "morning" ? "A brief in the example inbox" : "Research notes in an example document"}</dd></div></dl>
                <div className={styles.history}><h4>Sample run history</h4>{history.length ? history.map((receipt) => <div key={receipt.run}><span>Run {String(receipt.run).padStart(2, "0")} · {receipt.time}</span><span><Check aria-hidden="true" />Completed</span></div>) : <p>The first sample receipt appears when the workflow reaches its result.</p>}</div>
              </div>}
              {view === "result" && <div className={styles.resultView}>{output}<div className={styles.history}><h4>Sample run history</h4>{history.length ? history.map((receipt) => <div key={receipt.run}><span>Run {String(receipt.run).padStart(2, "0")} · {receipt.title}</span><span><Check aria-hidden="true" />Completed</span></div>) : <p>Watch the sample reach its result to add a receipt.</p>}</div></div>}
            </div>
          </div>
        </div>
        <div className={styles.benchFooter}><span><Clock3 aria-hidden="true" />{cadenceLabel(schedule)} · {schedule.time || "time needed"}</span><span>Illustrative routine and results</span></div>
      </div>
    </div>
  </section>;
}

export default RoutineShowcase;
