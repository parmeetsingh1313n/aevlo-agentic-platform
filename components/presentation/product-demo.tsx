"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleCheck,
  GitCompareArrows, Inbox, Mail, Plus, RotateCcw, Save, ShieldCheck,
  Shuffle, SlidersHorizontal, Sparkles, CalendarClock, MessageSquare,
} from "lucide-react";
import styles from "./product-demo.module.css";

const initialInstructions = "Summarize important email. Group updates by priority and keep the brief concise.";

function Avatar({ variant = 0, small = false }: { variant?: number; small?: boolean }) {
  return (
    <svg className={`${styles.avatar} ${small ? styles.avatarSmall : ""}`} viewBox="0 0 88 88" fill="none" aria-hidden="true">
      <path d="M22 18C29 8 62 8 68 19C77 35 75 59 64 70C55 79 31 78 22 67C13 54 12 34 22 18Z" fill={variant % 2 ? "#aba0d2" : "#a5c19a"} />
      <path d="M27 35C32 29 56 28 62 35C67 41 66 53 60 57C53 63 34 62 27 56C21 51 21 41 27 35Z" fill="#242823" />
      <path d={variant % 2 ? "M32 44L39 48L32 52M56 44L49 48L56 52" : "M33 43V49M55 43V49"} stroke="#f3f3ec" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M38 69H50M44 13V5" stroke={variant % 2 ? "#aba0d2" : "#a5c19a"} strokeWidth="4" strokeLinecap="round" />
      <circle cx="44" cy="5" r="3" fill="#ed946f" />
    </svg>
  );
}

function DemoShell({ title, icon, children, footer, tone = "sage" }: {
  title: string; icon: ReactNode; children: ReactNode; footer?: ReactNode; tone?: string;
}) {
  return (
    <section className={styles.demo} data-tone={tone} aria-label={`${title} educational simulation`}>
      <header className={styles.header}>
        <div className={styles.headerTitle}>{icon}<h3>{title}</h3></div>
        <span className={styles.demoLabel}><span />Interactive demo</span>
      </header>
      {children}
      {footer && <footer className={styles.footer} aria-live="polite" aria-atomic="true">{footer}</footer>}
    </section>
  );
}

function CreateDemo() {
  const id = useId();
  const [name, setName] = useState("Morning Brief");
  const [instructions, setInstructions] = useState(initialInstructions);
  const [avatar, setAvatar] = useState(0);
  const [created, setCreated] = useState(false);
  return (
    <DemoShell title="Create an agent" icon={<Plus size={17} />} footer={
      <><ShieldCheck size={14} /><span>{created ? "Sample profile created in this demo." : "Name + avatar + instructions become the saved profile."}</span></>
    }>
      <div className={`${styles.body} ${styles.createBody}`}>
        <div className={styles.identity}>
          <div className={styles.avatarStage} key={avatar}><Avatar variant={avatar} /><span className={styles.orbit} /></div>
          <strong>{name.trim() || "Your agent"}</strong>
          <span className={styles.identityCaption}>{created ? "Created in this demo" : "A purpose, a personality."}</span>
          <button type="button" className={styles.textButton} disabled={created} onClick={() => setAvatar((value) => value + 1)}><Shuffle size={13} />Shuffle avatar</button>
        </div>
        <form className={styles.form} onSubmit={(event) => { event.preventDefault(); if (name.trim()) setCreated(true); }}>
          <label htmlFor={`${id}-name`}>Agent name</label>
          <input id={`${id}-name`} value={name} maxLength={80} disabled={created} onChange={(event) => setName(event.target.value)} autoComplete="off" required />
          <label htmlFor={`${id}-instructions`}>Instructions / Description<span>Optional</span></label>
          <textarea id={`${id}-instructions`} value={instructions} maxLength={1000} disabled={created} onChange={(event) => setInstructions(event.target.value)} rows={3} />
          <div className={styles.formActions}>
            {created ? <button className={styles.secondaryButton} type="button" onClick={() => setCreated(false)}><RotateCcw size={14} />Try again</button> : <span className={styles.counter}>{instructions.length} / 1000</span>}
            <button type="submit" className={styles.primaryButton} disabled={!name.trim() || created}>{created ? <Check size={15} /> : <Plus size={15} />}{created ? "Created in demo" : "Create agent"}</button>
          </div>
        </form>
      </div>
    </DemoShell>
  );
}

function ConfigDemo() {
  const id = useId();
  const [saved, setSaved] = useState(initialInstructions);
  const [draft, setDraft] = useState(initialInstructions);
  const [savedOnce, setSavedOnce] = useState(false);
  const dirty = draft !== saved;
  return (
    <DemoShell title="Agent configuration" icon={<SlidersHorizontal size={17} />} footer={
      <><span className={styles.statusDot} data-active={dirty} /><span>{dirty ? "Unsaved instructions. Chat continues to use the saved profile." : savedOnce ? "Saved in this demo. The next chat would use these instructions." : "Change the draft, then explicitly save it."}</span></>
    }>
      <div className={`${styles.body} ${styles.configBody}`}>
        <div className={styles.savedProfile}>
          <div className={styles.profileHeading}><Avatar small /><div><strong>Morning Brief</strong><span>Saved profile</span></div><ShieldCheck size={16} /></div>
          <p className={styles.savedCopy} key={saved}>{saved || "No instructions saved."}</p>
          <span className={styles.fieldTag}><Check size={12} />Used by the agent</span>
        </div>
        <div className={styles.draftEditor}>
          <div className={styles.editorHeading}><label htmlFor={`${id}-draft`}>Your draft</label><span className={styles.stateBadge} data-dirty={dirty}>{dirty ? "Unsaved" : "In sync"}</span></div>
          <textarea id={`${id}-draft`} rows={4} value={draft} maxLength={1000} onChange={(event) => setDraft(event.target.value)} />
          <button type="button" className={styles.textButton} onClick={() => setDraft("Prioritize client requests. Separate urgent replies, FYI updates, and newsletters. Finish with three next actions.")}><Sparkles size={13} />Try more specific instructions</button>
          <div className={styles.formActions}><button type="button" className={styles.iconButton} disabled={!dirty} aria-label="Discard unsaved instructions" onClick={() => setDraft(saved)}><RotateCcw size={16} /></button><button type="button" className={styles.primaryButton} disabled={!dirty} onClick={() => { setSaved(draft.trim()); setDraft(draft.trim()); setSavedOnce(true); }}><Save size={14} />Save changes</button></div>
        </div>
      </div>
    </DemoShell>
  );
}

function ConflictDemo() {
  const id = useId();
  const original = "Keep the email brief concise.";
  const [baseline, setBaseline] = useState(original);
  const [remote, setRemote] = useState(original);
  const [draft, setDraft] = useState("Keep the email brief concise. Highlight client deadlines.");
  const [conflict, setConflict] = useState(false);
  const [checked, setChecked] = useState(false);
  const dirty = draft !== baseline;
  const changedElsewhere = remote !== baseline;
  function checkAndSave() {
    setChecked(true);
    if (changedElsewhere) { setConflict(true); return; }
    setRemote(draft.trim()); setBaseline(draft.trim()); setDraft(draft.trim()); setConflict(false);
  }
  return (
    <DemoShell title="Two edits. One safe save." icon={<GitCompareArrows size={17} />} tone="violet" footer={
      <><ShieldCheck size={14} /><span>{conflict ? "Newer saved details found. Your draft is preserved." : checked && !dirty ? "Readback confirmed; your demo changes are saved." : "Compare the latest saved version before replacing it."}</span></>
    }>
      <div className={`${styles.body} ${styles.conflictBody}`}>
        <div className={styles.compareGrid}>
          <div className={styles.remoteProfile}><div className={styles.editorHeading}><span>Saved elsewhere</span><span className={styles.stateBadge} data-dirty={changedElsewhere}>{changedElsewhere ? "Newer details" : "Original"}</span></div><p key={remote}>{remote}</p><span className={styles.token}>Saved version · {changedElsewhere ? "updated" : "checked"}</span></div>
          <div className={styles.draftEditor}><div className={styles.editorHeading}><label htmlFor={`${id}-conflict-draft`}>Your edit</label><span className={styles.fieldTag}>Preserved</span></div><textarea id={`${id}-conflict-draft`} rows={3} value={draft} maxLength={1000} onChange={(event) => { setDraft(event.target.value); setChecked(false); }} /></div>
        </div>
        {conflict ? <div className={styles.recovery} role="status"><GitCompareArrows size={18} /><div><strong>Choose what to keep</strong><p>Review both versions before writing again.</p></div><div className={styles.recoveryActions}><button type="button" className={styles.secondaryButton} onClick={() => { setDraft(remote); setBaseline(remote); setConflict(false); setChecked(false); }}>Use saved version</button><button type="button" className={styles.primaryButton} onClick={() => { setBaseline(remote); setConflict(false); setChecked(false); }}>Keep my edits</button></div></div> : <div className={styles.conflictActions}><button type="button" className={styles.secondaryButton} disabled={changedElsewhere} onClick={() => { setRemote("Keep the email brief concise. Exclude newsletters."); setChecked(false); }}><ArrowUpRight size={14} />Simulate another edit</button><button type="button" className={styles.primaryButton} disabled={!dirty} onClick={checkAndSave}><ShieldCheck size={14} />Check & save</button></div>}
        <button type="button" className={`${styles.textButton} ${styles.resetLink}`} onClick={() => { setBaseline(original); setRemote(original); setDraft("Keep the email brief concise. Highlight client deadlines."); setConflict(false); setChecked(false); }}><RotateCcw size={12} />Restart scenario</button>
      </div>
    </DemoShell>
  );
}

const questionOptions = [
  { value: "urgent", label: "Urgent + actionable", detail: "Things that need my reply today" },
  { value: "all", label: "All unread email", detail: "A complete overview of my inbox" },
];

function QuestionsDemo() {
  const id = useId();
  const answerHeading = useRef<HTMLHeadingElement>(null);
  const [selection, setSelection] = useState("");
  const [custom, setCustom] = useState("");
  const [answer, setAnswer] = useState("");
  useEffect(() => {
    if (answer) answerHeading.current?.focus();
  }, [answer]);
  return (
    <DemoShell title="A few details to continue" icon={<MessageSquare size={17} />} tone="violet" footer={
      <><MessageSquare size={14} /><span>Guided answers join the conversation in memory.</span></>
    }>
      {answer ? <div className={`${styles.body} ${styles.answeredBody}`}><span className={styles.answerSeal}><Check size={26} /></span><h4 ref={answerHeading} tabIndex={-1}>Details provided</h4><p>The agent now has a clearer scope.</p><blockquote>{answer}</blockquote><button type="button" className={styles.secondaryButton} onClick={() => setAnswer("")}><RotateCcw size={14} />Answer again</button></div> : <form className={`${styles.body} ${styles.questionBody}`} onSubmit={(event) => { event.preventDefault(); const chosen = questionOptions.find((option) => option.value === selection)?.label; if (chosen || custom.trim()) setAnswer([chosen, custom.trim()].filter(Boolean).join(". ")); }}>
        <fieldset className={styles.questionField}><legend>What should your morning brief cover?</legend><div className={styles.questionOptions}>{questionOptions.map((option) => <label key={option.value} className={styles.questionOption} data-selected={selection === option.value}><input type="radio" name={`${id}-scope`} value={option.value} checked={selection === option.value} onChange={() => setSelection(option.value)} /><span><strong>{option.label}</strong><small>{option.detail}</small></span><Check size={15} className={styles.optionCheck} /></label>)}</div></fieldset>
        <div className={styles.customLabel}><label htmlFor={`${id}-custom`}>Your answer or extra context</label>{selection && <button type="button" className={styles.textButton} onClick={() => setSelection("")}>Clear selection</button>}</div>
        <textarea id={`${id}-custom`} value={custom} rows={2} maxLength={500} placeholder="For example, prioritize emails from clients…" onChange={(event) => setCustom(event.target.value)} />
        <div className={styles.formActions}><span className={styles.hint}>Choose one, write your own, or add context.</span><button type="submit" className={styles.primaryButton} disabled={!selection && !custom.trim()}>Continue<ArrowRight size={14} /></button></div>
      </form>}
    </DemoShell>
  );
}

function RoutineDemo() {
  const id = useId();
  const [frequency, setFrequency] = useState("daily");
  const [time, setTime] = useState("08:30");
  const [zone, setZone] = useState("Asia/Calcutta");
  const [date, setDate] = useState("2026-11-30");
  const [monthDay, setMonthDay] = useState("1");
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [inspect, setInspect] = useState(false);
  const labels = ["S", "M", "T", "W", "T", "F", "S"];
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const validMonthDay = Number.isInteger(Number(monthDay)) && Number(monthDay) >= 1 && Number(monthDay) <= 31;
  const valid = Boolean(time && date) && (!["daily", "weekly"].includes(frequency) || days.length > 0) && (frequency !== "monthly" || validMonthDay);
  const recurrence = frequency === "once" ? "Once" : frequency === "monthly" ? `Monthly · day ${monthDay}` : frequency === "weekly" ? `Weekly · ${days.map((day) => names[day].slice(0, 3)).join(", ") || "choose a day"}` : days.length === 7 ? "Every day" : "Daily · selected weekdays";
  return (
    <DemoShell title="Shape a routine draft" icon={<CalendarClock size={17} />} tone="terracotta" footer={<><CalendarClock size={14} /><span>{valid ? "This draft is not saved or scheduled. Controls only change this preview." : frequency === "monthly" && !validMonthDay ? "Choose a whole day from 1 to 31. Nothing is scheduled." : "Complete the date, time, and recurrence to form a valid draft. Nothing is scheduled."}</span></>}>
      <div className={`${styles.body} ${styles.routineBody}`}>
        <div className={styles.routineFields}>
          <div className={styles.formRow}><div><label htmlFor={`${id}-frequency`}>Frequency</label><select id={`${id}-frequency`} value={frequency} onChange={(event) => setFrequency(event.target.value)}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></div><div><label htmlFor={`${id}-time`}>Local time</label><input id={`${id}-time`} type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></div></div>
          <label htmlFor={`${id}-zone`}>Time zone</label><select id={`${id}-zone`} value={zone} onChange={(event) => setZone(event.target.value)}><option value="Asia/Calcutta">Asia/Calcutta</option><option value="Europe/London">Europe/London</option><option value="America/New_York">America/New_York</option><option value="Asia/Tokyo">Asia/Tokyo</option></select>
          <label htmlFor={`${id}-date`}>Start date</label><input id={`${id}-date`} type="date" value={date} onChange={(event) => setDate(event.target.value)} required />
          {frequency === "monthly" ? <div className={styles.monthDay}><label htmlFor={`${id}-month-day`}>Day of month</label><input id={`${id}-month-day`} type="number" min={1} max={31} step={1} required aria-invalid={!validMonthDay} value={monthDay} onChange={(event) => setMonthDay(event.target.value)} /></div> : frequency !== "once" && <div className={styles.weekdays} role="group" aria-label="Routine weekdays">{labels.map((label, index) => <button type="button" key={index} aria-label={names[index]} aria-pressed={days.includes(index)} onClick={() => setDays((current) => current.includes(index) ? current.filter((day) => day !== index) : [...current, index].sort())}>{label}</button>)}</div>}
        </div>
        <div className={styles.routinePreview}>
          <h4>Morning email brief</h4><span className={styles.draftPill}><span />{valid ? "Routine draft" : "Incomplete draft"}</span><div className={styles.clockFace}><span>{time || "--:--"}</span><CalendarClock size={20} /></div><p>{recurrence}</p><span className={styles.previewZone}>{zone}</span><span className={styles.previewDate}>From {date || "a chosen date"}</span>
          <button type="button" className={styles.textButton} aria-expanded={inspect} aria-controls={`${id}-routine-instructions`} onClick={() => setInspect((value) => !value)}>{inspect ? "Hide instructions" : "Inspect instructions"}<ChevronRight size={13} /></button>
          <p id={`${id}-routine-instructions`} className={styles.routineInstructions} hidden={!inspect}>Read important email, group it by priority, and return a concise brief. Requires Gmail access.</p>
        </div>
      </div>
    </DemoShell>
  );
}

const exampleSteps = ["Agent", "Instructions", "Connect", "Request", "Result"];
const exampleEmails = [
  { from: "Maya · Design", title: "Approve the launch assets", detail: "The final assets are ready. Your approval is needed before 11:00.", tag: "Action", color: "terracotta" },
  { from: "Alex · Engineering", title: "Release checklist is ready", detail: "The checklist is complete. Review the two open items before the release.", tag: "Review", color: "sage" },
  { from: "Product Weekly", title: "This week in product", detail: "Industry reading and product updates. No reply needed.", tag: "FYI", color: "violet" },
];

function ExampleDemo() {
  const id = useId();
  const [step, setStep] = useState(0);
  const [enabled, setEnabled] = useState(false);
  const [connected, setConnected] = useState(false);
  const [prompt, setPrompt] = useState("Summarize today’s important emails and show what needs my reply.");
  const [selectedEmail, setSelectedEmail] = useState(0);
  const [savedInstructions, setSavedInstructions] = useState(initialInstructions);
  const [instructionDraft, setInstructionDraft] = useState(initialInstructions);
  const [generated, setGenerated] = useState(false);
  const instructionsSaved = savedInstructions === instructionDraft;
  const toolsReady = enabled && connected;
  const canVisitStep = (index: number) => index < 2 || (instructionsSaved && (index === 2 || (toolsReady && (index === 3 || generated))));
  function restartExample() {
    setStep(0);
    setEnabled(false);
    setConnected(false);
    setPrompt("Summarize today’s important emails and show what needs my reply.");
    setSelectedEmail(0);
    setSavedInstructions(initialInstructions);
    setInstructionDraft(initialInstructions);
    setGenerated(false);
  }
  return (
    <DemoShell title="From inbox to morning brief" icon={<Inbox size={17} />} footer={<><Mail size={14} /><span>Illustrative scenario · mock email · no external request or app action.</span></>}>
      <nav className={styles.stepper} aria-label="Email brief walkthrough">{exampleSteps.map((name, index) => <button type="button" key={name} aria-current={step === index ? "step" : undefined} className={styles.stepButton} disabled={!canVisitStep(index)} data-active={step === index} data-complete={step > index} onClick={() => setStep(index)}><span>{step > index ? <Check size={11} /> : index + 1}</span>{name}</button>)}</nav>
      <div className={`${styles.exampleBody} ${styles.body}`} key={step}>
        {step === 0 && <div className={styles.exampleIdentity}><Avatar /><div><h4>Morning Brief</h4><p>A saved agent with a clear job: make the inbox useful.</p><span className={styles.fieldTag}><CircleCheck size={13} />Selected agent</span></div></div>}
        {step === 1 && <div className={styles.exampleInstructions}><label htmlFor={`${id}-example-instructions`}>Saved instructions define the agent’s behavior.</label><textarea id={`${id}-example-instructions`} rows={3} maxLength={1000} value={instructionDraft} onChange={(event) => { setInstructionDraft(event.target.value); setGenerated(false); }} /><div className={styles.formActions}><span className={styles.hint} role="status">{instructionsSaved ? "Profile is saved in this demo." : "Save before continuing."}</span><button type="button" className={styles.secondaryButton} disabled={instructionsSaved} onClick={() => { setSavedInstructions(instructionDraft.trim()); setInstructionDraft(instructionDraft.trim()); }}><Save size={13} />Save instructions</button></div></div>}
        {step === 2 && <div className={styles.exampleConnect}><div className={styles.integrationHeading}><span className={styles.gmailMark}><Mail size={28} /></span><div><h4>Gmail</h4><p>Tool selection and account access are separate.</p></div></div><div className={styles.connectionRow}><span><strong>Enable toolkit</strong><small>Allow this agent to use Gmail tools</small></span><button type="button" className={styles.switch} role="switch" aria-label="Enable Gmail in this demo" aria-checked={enabled} onClick={() => { setEnabled((value) => !value); setGenerated(false); }}><span /></button></div><div className={styles.connectionRow}><span><strong>Account connection</strong><small role="status">{connected ? "Access confirmed in this demo" : "Authorization gives the tools access"}</small></span><button type="button" className={connected ? styles.secondaryButton : styles.primaryButton} disabled={!enabled && !connected} onClick={() => { setConnected((value) => !value); setGenerated(false); }}>{connected ? <Check size={13} /> : <ArrowUpRight size={13} />}{connected ? "Disconnect demo" : "Simulate consent"}</button></div></div>}
        {step === 3 && <div className={styles.exampleRequest}><div className={styles.agentMessage}><Avatar small /><p>{!toolsReady ? "Enable Gmail and connect an account before requesting an inbox brief." : "Gmail is ready in this demo. Ask for your brief."}</p></div><label htmlFor={`${id}-request`}>Your request</label><textarea id={`${id}-request`} rows={2} value={prompt} maxLength={1000} onChange={(event) => { setPrompt(event.target.value); setGenerated(false); }} /><button type="button" className={styles.primaryButton} disabled={!prompt.trim() || !toolsReady || !instructionsSaved} onClick={() => { setGenerated(true); setStep(4); }}>Generate example brief<ArrowRight size={14} /></button></div>}
        {step === 4 && generated && <div className={styles.exampleResult}><div className={styles.emailList} aria-label="Mock email rows">{exampleEmails.map((email, index) => <button type="button" key={email.title} aria-pressed={selectedEmail === index} aria-controls={`${id}-email-detail`} data-selected={selectedEmail === index} onClick={() => setSelectedEmail(index)}><span className={styles.emailSender}>{email.from}</span><strong>{email.title}</strong><span className={styles.emailTag} data-color={email.color}>{email.tag}</span></button>)}</div><div id={`${id}-email-detail`} className={styles.emailDetail} aria-live="polite" aria-atomic="true"><h4>{exampleEmails[selectedEmail].tag === "Action" ? "Reply before 11:00" : exampleEmails[selectedEmail].tag === "Review" ? "Review the open items" : "Read when you have time"}</h4><p>{exampleEmails[selectedEmail].detail}</p><span className={styles.fieldTag}><ShieldCheck size={12} />Summary only · no email sent</span></div></div>}
      </div>
      <div className={styles.exampleControls}><button type="button" className={styles.textButton} disabled={step === 0} onClick={() => setStep((value) => Math.max(0, value - 1))}><ChevronLeft size={14} />Back</button><span className={styles.stepCounter}>{step + 1} / {exampleSteps.length}</span>{step === 4 ? <button type="button" className={styles.textButton} onClick={restartExample}>Restart<RotateCcw size={14} /></button> : <button type="button" className={styles.textButton} disabled={!canVisitStep(step + 1) || step === 3} onClick={() => setStep((value) => Math.min(4, value + 1))}>Next<ChevronRight size={14} /></button>}</div>
    </DemoShell>
  );
}

/** Educational replicas, deliberately isolated from product APIs and account state. */
export function ProductDemo({ kind }: { kind: string }) {
  switch (kind) {
    case "create": return <CreateDemo />;
    case "config": return <ConfigDemo />;
    case "conflict": return <ConflictDemo />;
    case "questions": return <QuestionsDemo />;
    case "routine": return <RoutineDemo />;
    case "example": return <ExampleDemo />;
    default: return <CreateDemo />;
  }
}
