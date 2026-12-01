"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import {
  ArrowRight, Bot, CalendarDays, Check, CheckCheck,
  CircleHelp, Cloud, FileText, Fingerprint,
  KeyRound, Layers3, Link2, LockKeyhole, Mail, MessageSquare,
  Monitor, Pause, Play, Plug, RotateCcw, Send, ShieldCheck,
  SlidersHorizontal, Sparkles, Unplug, UserRound, Workflow, History,
  Search, Trash2, Pencil, AlertCircle, ExternalLink, FolderOpen,
  type LucideIcon,
} from "lucide-react";
import styles from "./system-visuals.module.css";

type DiagramStep = { label: string; meta: string; detail: string; icon: LucideIcon };
type FlowKind = "auth" | "chat" | "connect" | "disconnect" | "schedule";
type LayerKind = "architecture" | "workload" | "storage" | "boundaries";

const previewDisclosure = "Interactive preview · sample workload";

const flowContent: Record<FlowKind, { caption: string; note: string; steps: DiagramStep[] }> = {
  auth: {
    caption: "Sign in and return to your own workspace.",
    note: previewDisclosure,
    steps: [
      { label: "Sign in", meta: "Choose an account", detail: "Choose your sign-in account to establish who owns the workspace.", icon: Fingerprint },
      { label: "Your profile", meta: "A familiar identity", detail: "Your profile brings your name and workspace preferences together.", icon: UserRound },
      { label: "Stay signed in", meta: "Continue securely", detail: "Your signed-in session lets you move between your agents and saved work.", icon: KeyRound },
      { label: "Open workspace", meta: "Private access", detail: "The workspace checks your access before showing your agents and conversations.", icon: ShieldCheck },
      { label: "Your saved work", meta: "Owned by you", detail: "Agents, instructions, and preferences belong to the person who created them.", icon: LockKeyhole },
    ],
  },
  chat: {
    caption: "Turn a request into a useful next action.",
    note: previewDisclosure,
    steps: [
      { label: "Your request", meta: "A goal in words", detail: "Tell your agent what you want to achieve and share the context that matters.", icon: MessageSquare },
      { label: "Check context", meta: "Goal + saved chat", detail: "The agent uses its saved conversation and asks for missing details before checking tool access or taking action.", icon: CircleHelp },
      { label: "Use instructions", meta: "Your agent’s role", detail: "Your saved assignment gives the agent its purpose, preferences, and limits.", icon: FileText },
      { label: "Choose an action", meta: "Verified app access", detail: "The agent rechecks selected apps and current account readiness before using them for the request.", icon: Bot },
      { label: "Review the reply", meta: "Answer / question / draft", detail: "Read the answer, respond to a question, or review a proposed routine before continuing.", icon: CheckCheck },
    ],
  },
  connect: {
    caption: "Choose an app, then grant the access it needs.",
    note: previewDisclosure,
    steps: [
      { label: "Choose an app", meta: "For this agent", detail: "Enable Email when the agent’s assignment needs access to your inbox.", icon: Plug },
      { label: "Check connection", meta: "Current access", detail: "See whether a usable account is already connected or needs your consent.", icon: Link2 },
      { label: "Give consent", meta: "Your account", detail: "Choose the account and review the requested access with the app you are connecting.", icon: UserRound },
      { label: "Return to work", meta: "Refresh connection", detail: "Return to the workspace to check the account’s latest connection status.", icon: RotateCcw },
      { label: "Ready to use", meta: "Access confirmed", detail: "A complete waiting task resumes once after every required selected app is freshly verified ready. Missing details need guided answers first.", icon: ShieldCheck },
    ],
  },
  disconnect: {
    caption: "Remove a connection with a clear view of its effect.",
    note: previewDisclosure,
    steps: [
      { label: "Review impact", meta: "Shared connection", detail: "Check which account is being disconnected and how its removal affects your other agents.", icon: CircleHelp },
      { label: "Check account", meta: "Owned by you", detail: "The workspace checks that the selected connection belongs to you.", icon: LockKeyhole },
      { label: "Disconnect", meta: "Remove access", detail: "Remove the account connection while keeping the agent’s instructions and app preference.", icon: Unplug },
      { label: "Check status", meta: "Latest connection", detail: "Refresh the app’s status to see whether another authorized account is still available.", icon: RotateCcw },
      { label: "Reconnect later", meta: "Preference kept", detail: "The app remains selected so you can reconnect an account when the work needs it.", icon: Plug },
    ],
  },
  schedule: {
    caption: "Set a recurring goal and follow each scheduled outcome.",
    note: `${previewDisclosure} · no work runs here`,
    steps: [
      { label: "Shape the goal", meta: "Instructions + apps", detail: "Describe the outcome, choose the apps, and settle any details the agent needs.", icon: FileText },
      { label: "Review routine", meta: "Your decision", detail: "Review the complete assignment, required apps, local time, time zone, and recurrence before saving.", icon: Check },
      { label: "Save + activate", meta: "Create / Update", detail: "Choose Create or Update to save the reviewed routine. New routines remain inactive until you explicitly activate them.", icon: CalendarDays },
      { label: "Work when due", meta: "Active routines", detail: "Activation enables future scheduled work. Each due run checks the saved assignment and app readiness before action.", icon: Workflow },
      { label: "Review outcome", meta: "Activity record", detail: "Follow the result, inspect any interruption, and decide whether the routine needs adjustment.", icon: CheckCheck },
    ],
  },
};
function usePlayback(count: number) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const pauseWhenHidden = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => document.removeEventListener("visibilitychange", pauseWhenHidden);
  }, []);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (document.hidden || step === count - 1) setPlaying(false);
      else setStep((value) => value + 1);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [count, playing, step]);
  return {
    step, playing,
    select: (value: number) => { setPlaying(false); setStep(value); },
    next: () => { setPlaying(false); setStep((value) => (value + 1) % count); },
    toggle: () => {
      if (playing) setPlaying(false);
      else { if (step === count - 1) setStep(0); setPlaying(true); }
    },
  };
}

function VisualFrame({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={styles.visualContainer}><div className={`${styles.visual} ${className}`}>{children}</div></div>;
}

function PlayControls({ playback }: { playback: ReturnType<typeof usePlayback> }) {
  return (
    <div className={styles.controls}>
      <button type="button" className={styles.action} onClick={playback.toggle} aria-pressed={playback.playing}>
        {playback.playing ? <Pause size={14} /> : <Play size={14} />}
        {playback.playing ? "Pause" : "Play flow"}
      </button>
      <button type="button" className={styles.iconButton} onClick={playback.next} title="Advance one step" aria-label="Advance one step">
        <ArrowRight size={17} />
      </button>
    </div>
  );
}

const flowPositions = [
  { left: "16%", top: "25%" }, { left: "50%", top: "25%" }, { left: "84%", top: "25%" },
  { left: "67%", top: "78%" }, { left: "33%", top: "78%" },
];
const flowPaths = [
  "M 166 60 H 234", "M 366 60 H 438", "M 505 96 V 132 Q 505 148 482 148 H 402 V 152", "M 336 187 H 264",
];

function FlowDiagram({ kind }: { kind: FlowKind }) {
  const content = flowContent[kind];
  const playback = usePlayback(content.steps.length);
  const markerId = useId().replace(/:/g, "");
  const current = content.steps[playback.step];
  return (
    <VisualFrame>
      <div className={styles.visualHeader}><p>{content.caption}</p><PlayControls playback={playback} /></div>
      <div className={styles.flowCanvas}>
        <svg className={styles.wiring} viewBox="0 0 600 240" preserveAspectRatio="none" aria-hidden="true">
          <defs><marker id={markerId} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M 0 0 L 6 3.5 L 0 7" fill="none" stroke="currentColor" /></marker></defs>
          {flowPaths.map((path, index) => <path key={path} d={path} className={`${styles.wire} ${playback.step > index ? styles.passedWire : ""}`} markerEnd={`url(#${markerId})`} />)}
          {playback.step > 0 && <path key={`${kind}-${playback.step}`} d={flowPaths[playback.step - 1]} className={styles.signal} pathLength="1" />}
          <path d="M 95 99 V 218 H 505" className={styles.guideWire} />
        </svg>
        {content.steps.map((item, index) => {
          const Icon = item.icon;
          return <button key={item.label} type="button" style={flowPositions[index]} className={`${styles.flowNode} ${index === playback.step ? styles.selectedNode : ""} ${index < playback.step ? styles.completedNode : ""}`} onClick={() => playback.select(index)} aria-pressed={index === playback.step} title={`Explore step ${index + 1}: ${item.label}`}>
            <span className={styles.nodeTop}><span className={styles.stepNumber}>{index + 1}</span><Icon size={18} /></span>
            <strong>{item.label}</strong><span>{item.meta}</span>
          </button>;
        })}
      </div>
      <div className={styles.flowExplanation} aria-live="polite"><strong>{current.label}</strong><p>{current.detail}</p></div>
      <p className={styles.disclosure}>{content.note}</p>
    </VisualFrame>
  );
}

const layers: { name: string; icon: LucideIcon; color: string; short: string }[] = [
  { name: "Workspace", icon: Monitor, color: "sage", short: "Your starting point" },
  { name: "Access", icon: ShieldCheck, color: "terracotta", short: "Your permissions" },
  { name: "Saved work", icon: FileText, color: "violet", short: "Your continuity" },
  { name: "Connected apps", icon: Cloud, color: "ivory", short: "Your capabilities" },
];

const layerContent: Record<LayerKind, { caption: string; details: { title: string; code: string; body: string; items: string[] }[] }> = {
  architecture: {
    caption: "Four parts of a workspace that keep the work connected.",
    details: [
      { title: "A place to direct the work", code: "Conversation · instructions · drafts", body: "Talk to an agent, shape its assignment, and review the next action in one workspace.", items: ["Agent workspace", "Chat + preferences", "Guided questions"] },
      { title: "Access stays in your hands", code: "Identity · ownership · consent", body: "Your sign-in protects your saved work. You choose which accounts and apps an agent can use.", items: ["Private workspace", "Account connections", "Clear permissions"] },
      { title: "Give the work continuity", code: "Agents · routines · saved chat", body: "Save instructions and routines. Each agent restores recent three-day chat, including questions and proposals.", items: ["Saved assignments", "Routine management", "Three-day chat"] },
      { title: "Bring your apps together", code: "Email · calendar · files", body: "Connected apps give the agent practical ways to help with the work you describe.", items: ["Find information", "Prepare an action", "Review the outcome"] },
    ],
  },
  workload: {
    caption: "Choose where a workload begins and what it needs.",
    details: [
      { title: "Start with a clear goal", code: "A request worth completing", body: "Ask for an inbox brief, a meeting summary, or a researched answer. Add the context that makes the result useful.", items: ["A specific outcome", "Useful context", "Your preferred format"] },
      { title: "Decide what it may use", code: "Only the access you choose", body: "Match the assignment to connected accounts, then check the permissions before handing over the work.", items: ["Choose apps", "Review permissions", "Confirm connections"] },
      { title: "Make it a repeatable routine", code: "A goal with a rhythm", body: "Save instructions and timing with Create or Update. Activate a new routine to enable scheduled work, and pause it when needed.", items: ["Set local timing", "Create / Update", "Activate or pause"] },
      { title: "Bring the result back", code: "A useful, reviewable outcome", body: "Inspect what happened, open the result, and decide on the next action from the same workspace.", items: ["Read the summary", "Check activity", "Continue the conversation"] },
    ],
  },
  storage: {
    caption: "Move from a working idea to work you can return to.",
    details: [
      { title: "Shape a working copy", code: "Saved chat · local edits", body: "Messages, questions, and proposals are saved with the agent’s chat. Unsent composer text and card edits stay in browser memory.", items: ["Saved questions", "Restored proposals", "Unsaved local edits"] },
      { title: "Keep the right scope", code: "Your workspace · your accounts", body: "Access ties work to its owner and checks which connected accounts are available to the agent.", items: ["Owned agents", "Account permissions", "Current connection status"] },
      { title: "Return to saved work", code: "Instructions · routines · history", body: "Save instructions explicitly. Each agent restores three-day chat within history limits; restored routine proposals still need Create or Update.", items: ["Explicit Save", "Create / Update", "Three-day chat"] },
      { title: "Check the account’s status", code: "Connections · results · recovery", body: "Review app readiness separately from the outcome of a task. A connection is only one part of completing work.", items: ["Connected accounts", "Action outcomes", "Recovery steps"] },
    ],
  },
  boundaries: {
    caption: "Know what you are reviewing at each step.",
    details: [
      { title: "A draft invites your review", code: "Restored proposal · your decision", body: "A restored proposal remains a draft until you choose Create or Update. Unsaved card edits stay local, and activation is a separate choice.", items: ["Edit the details", "Create / Update", "Activate deliberately"] },
      { title: "Permission is a separate choice", code: "Enable an app · connect an account", body: "Choose the capability for this agent and grant access to the account it needs.", items: ["Select an app", "Review consent", "Check its connection"] },
      { title: "A routine has a clear status", code: "Inactive · active · paused", body: "Create saves an inactive routine. Activate it for future scheduled work, pause it when priorities change, and review before deleting it.", items: ["Visible timing", "Activate or pause", "Confirm removal"] },
      { title: "An outcome needs evidence", code: "Successful · blocked · failed · unknown", body: "Inspect the task’s result before taking the next step. If the outcome is unclear, check the destination before trying again.", items: ["Inspect the result", "Resolve access", "Avoid duplicate work"] },
    ],
  },
};
function LayerDiagram({ kind }: { kind: LayerKind }) {
  const [selected, setSelected] = useState(kind === "storage" ? 2 : kind === "boundaries" ? 1 : 0);
  const content = layerContent[kind];
  const detail = content.details[selected];
  const Icon = layers[selected].icon;
  return (
    <VisualFrame>
      <div className={styles.visualHeader}><p>{content.caption}</p><Layers3 className={styles.headerIcon} size={21} /></div>
      <div className={styles.layerCanvas}>
        <div className={styles.layerRail} aria-label="Explore workspace parts">
          {layers.map((layer, index) => {
            const LayerIcon = layer.icon;
            return <button type="button" key={layer.name} className={`${styles.layerButton} ${selected === index ? styles.activeLayer : ""}`} data-color={layer.color} aria-pressed={selected === index} onClick={() => setSelected(index)}>
              <LayerIcon size={20} /><span><strong>{layer.name}</strong><small>{layer.short}</small></span><ArrowRight size={15} className={styles.layerArrow} />
            </button>;
          })}
        </div>
        <div className={styles.layerDetail} data-color={layers[selected].color} aria-live="polite" aria-atomic="true">
          <div className={styles.layerIdentity}><Icon size={26} /><span className={styles.code}>{detail.code}</span></div>
          <h3>{detail.title}</h3><p>{detail.body}</p>
          <div className={styles.layerTokens}>{detail.items.map((item) => <span key={item}><Check size={12} />{item}</span>)}</div>
          <svg className={styles.layerCircuit} viewBox="0 0 280 55" aria-hidden="true"><path d="M 0 40 H 45 V 15 H 145 V 40 H 280" /><path d="M 45 40 H 105 V 28 H 205 V 15 H 280" /><circle cx="45" cy="15" r="3" /><circle cx="145" cy="40" r="3" /><circle cx="205" cy="28" r="3" /><path key={selected} className={styles.signal} d="M 0 40 H 45 V 15 H 145 V 40 H 280" pathLength="1" /></svg>
        </div>
      </div>
      <div className={styles.boundaryLegend}><span><i className={styles.memoryDot} />Working copy</span><ArrowRight size={14} /><span><i className={styles.savedDot} />Saved work</span><ArrowRight size={14} /><span><i className={styles.providerDot} />App status</span></div>
      <p className={styles.disclosure}>{previewDisclosure}</p>
    </VisualFrame>
  );
}

const runtimeSteps: DiagramStep[] = [
  { label: "Your request", meta: "Understand the goal", detail: "Start with a goal and the conversation context that helps the agent understand it.", icon: MessageSquare },
  { label: "Use context", meta: "Your saved assignment", detail: "The agent uses its saved instructions and checks which apps are currently available.", icon: FileText },
  { label: "Make a plan", meta: "Choose the next step", detail: "Missing recipients, content, timing, or destination details trigger guided questions before tool access or action.", icon: Sparkles },
  { label: "Choose apps", meta: "With your permission", detail: "The agent rechecks selected apps and current account readiness. A complete waiting task continues once after all required apps are verified ready.", icon: Plug },
  { label: "Take a step", meta: "Move the work forward", detail: "Prepare the next action, gather information, or bring a decision back to you when the work needs your input.", icon: Workflow },
  { label: "Check results", meta: "Inspect what happened", detail: "Review the result as successful, blocked, failed, or unknown. Account access alone does not establish an outcome.", icon: CheckCheck },
  { label: "Adjust the plan", meta: "Continue when useful", detail: "Use the result to decide whether another step is useful or a question needs your attention.", icon: RotateCcw },
  { label: "Bring it back", meta: "A reviewable reply", detail: "Return an answer, a guided question, an app suggestion, or a routine draft to the conversation.", icon: Send },
];
const runtimePositions = [
  { left: "19%", top: "15%" }, { left: "50%", top: "9%" }, { left: "81%", top: "15%" }, { left: "87%", top: "49%" },
  { left: "81%", top: "82%" }, { left: "50%", top: "90%" }, { left: "19%", top: "82%" }, { left: "13%", top: "49%" },
];

function RuntimeDiagram() {
  const playback = usePlayback(runtimeSteps.length);
  const current = runtimeSteps[playback.step];
  return (
    <VisualFrame className={styles.runtimeVisual}>
      <div className={styles.visualHeader}><p>Follow how an agent works through your request.</p><PlayControls playback={playback} /></div>
      <div className={styles.runtimeCanvas}>
        <svg className={styles.runtimeWiring} viewBox="0 0 600 255" preserveAspectRatio="none" aria-hidden="true">
          <ellipse cx="300" cy="127" rx="226" ry="99" />
          <ellipse cx="300" cy="127" rx="158" ry="65" className={styles.innerOrbit} />
          <path d="M 300 32 V 88 M 300 166 V 222 M 81 127 H 246 M 354 127 H 520" className={styles.radialWire} />
          <path key={playback.step} className={styles.signal} pathLength="1" d="M 300 28 C 600 28 600 226 300 226 C 0 226 0 28 300 28" />
        </svg>
        <div className={styles.runtimeCore}><Bot size={28} /><strong>Agent<br />workflow</strong><span>Aevlo</span></div>
        {runtimeSteps.map((item, index) => {
          const Icon = item.icon;
          return <button type="button" key={item.label} style={runtimePositions[index]} className={`${styles.runtimeNode} ${playback.step === index ? styles.activeRuntimeNode : ""}`} aria-pressed={playback.step === index} onClick={() => playback.select(index)} title={`Explore ${item.label}`}><Icon size={15} /><strong>{item.label}</strong></button>;
        })}
      </div>
      <div className={styles.runtimeExplanation} aria-live="polite"><span>{String(playback.step + 1).padStart(2, "0")} / 08</span><p>{current.detail}</p></div>
      <p className={styles.disclosure}>{previewDisclosure}</p>
    </VisualFrame>
  );
}

function ToolStatesDiagram() {
  const [enabled, setEnabled] = useState(false);
  const [connected, setConnected] = useState(false);
  const ready = enabled && connected;
  return (
    <VisualFrame>
      <div className={styles.visualHeader}><p>Choose the app and connect the account it needs.</p><Plug size={21} className={styles.headerIcon} /></div>
      <div className={styles.toolCanvas}>
        <div className={styles.toolCircuit}>
          <div className={`${styles.toolStation} ${enabled ? styles.onStation : ""}`}><div className={styles.stationIcon}><SlidersHorizontal size={25} /></div><strong>App choice</strong><span>{enabled ? "Enabled" : "Disabled"}</span></div>
          <div className={`${styles.circuitLink} ${ready ? styles.readyLink : ""}`}><span>{ready ? "Allowed" : "Needs both"}</span><ArrowRight size={20} /></div>
          <div className={`${styles.toolStation} ${connected ? styles.onStation : ""}`}><div className={styles.stationIcon}><Mail size={25} /></div><strong>Email account</strong><span>{connected ? "Connected" : "Not connected"}</span></div>
          <div className={`${styles.circuitLink} ${ready ? styles.readyLink : ""}`}><ArrowRight size={20} /></div>
          <div className={`${styles.toolStation} ${ready ? styles.readyStation : ""}`}><div className={styles.stationIcon}>{ready ? <CheckCheck size={27} /> : <LockKeyhole size={25} />}</div><strong>App access</strong><span>{ready ? "Ready in sample" : "Unavailable"}</span></div>
        </div>
        <div className={styles.toolButtons}>
          <button type="button" aria-pressed={enabled} onClick={() => setEnabled((value) => !value)} className={`${styles.toggleButton} ${enabled ? styles.toggleOn : ""}`}><span className={styles.toggleTrack}><i /></span>{enabled ? "Disable app" : "Enable app"}</button>
          <button type="button" aria-pressed={connected} onClick={() => setConnected((value) => !value)} className={styles.action}>{connected ? <Unplug size={15} /> : <Link2 size={15} />}{connected ? "Disconnect sample" : "Connect sample"}</button>
        </div>
      </div>
      <div className={styles.toolStatus} aria-live="polite"><span className={`${styles.statusMark} ${ready ? styles.readyMark : ""}`} /> <p>{ready ? "The sample app is enabled and connected. The workspace freshly verifies readiness before app use or a one-time waiting-task continuation." : connected ? "The sample account is connected. Enable the app so this agent can use it." : enabled ? "The app is selected. Connect an account to make it available." : "Start by enabling the app, then connect the sample account."}</p></div>
      <p className={styles.disclosure}>{previewDisclosure}</p>
    </VisualFrame>
  );
}

const nextSteps = [
  { label: "Choose a goal", title: "Give your agent a useful assignment.", text: "Start with one outcome: a morning inbox brief, meeting preparation, or a clear research summary.", icon: MessageSquare },
  { label: "Connect apps", title: "Bring the right accounts into the work.", text: "Choose the apps the assignment needs and review account access before continuing.", icon: Plug },
  { label: "Make a routine", title: "Give repeatable work a clear rhythm.", text: "Review instructions and local timing, choose Create or Update, then activate new routines for scheduled work.", icon: CalendarDays },
  { label: "Review results", title: "Use the outcome to decide what comes next.", text: "Reopen the conversation, inspect activity, and adjust the assignment as your needs change.", icon: CheckCheck },
];

function NextStepsDiagram() {
  const [selected, setSelected] = useState(0);
  const current = nextSteps[selected];
  const Icon = current.icon;
  return <VisualFrame>
    <div className={styles.visualHeader}><p>Bring one useful workload into your workspace.</p><Workflow size={22} className={styles.headerIcon} /></div>
    <div className={styles.roadmapCanvas}>
      <div className={styles.roadmapRail}>{nextSteps.map((item, index) => <button type="button" key={item.label} className={`${styles.roadmapStop} ${selected === index ? styles.activeStop : ""}`} aria-pressed={selected === index} onClick={() => setSelected(index)}><span className={styles.roadmapTick}>{index < selected ? <Check size={17} /> : <span />}</span><strong>{item.label}</strong></button>)}</div>
      <div className={styles.roadmapDetail} aria-live="polite"><Icon size={34} /><div><h3>{current.title}</h3><p>{current.text}</p></div></div>
    </div>
    <p className={styles.disclosure}>{previewDisclosure}</p>
  </VisualFrame>;
}

type PreviewStage = { label: string; title: string; detail: string; icon: LucideIcon };

function FeaturePreview({ caption, stages, step, onSelect, children, future = false }: { caption: string; stages: PreviewStage[]; step: number; onSelect: (step: number) => void; children: ReactNode; future?: boolean }) {
  const current = stages[step];
  return <VisualFrame className={styles.featureVisual}>
    <div className={styles.visualHeader}><p>{caption}</p>{future ? <span className={styles.futureLabel}>Future</span> : <Workflow size={20} className={styles.headerIcon} />}</div>
    <div className={`${styles.previewStages} ${stages.length === 5 ? styles.fiveStages : ""}`} aria-label="Explore the workflow">
      {stages.map((stage, index) => { const Icon = stage.icon; return <button key={stage.label} type="button" aria-pressed={step === index} onClick={() => onSelect(index)} className={`${styles.previewStage} ${step === index ? styles.activePreviewStage : ""}`}><Icon size={16} /><span>{stage.label}</span></button>; })}
    </div>
    <div className={styles.previewCanvas}>{children}</div>
    <div className={styles.previewExplanation} aria-live="polite"><strong>{current.title}</strong><p>{current.detail}</p></div>
    <p className={styles.disclosure}>{previewDisclosure}{future ? " · virtual-machine implementation is Future" : ""}</p>
  </VisualFrame>;
}

const routineStages: PreviewStage[] = [
  { label: "Create", title: "Start with a reviewed assignment.", detail: "Create saves an inactive routine; activation enables scheduling. This sample previews both steps through one explicit action.", icon: CalendarDays },
  { label: "Edit", title: "Keep the routine aligned with your day.", detail: "Change timing or instructions, then choose Update routine to save. Unsaved card edits stay in the browser.", icon: Pencil },
  { label: "Pause", title: "Stop the recurrence while keeping the assignment.", detail: "Pausing keeps the routine’s details for later. Resume when the work becomes useful again.", icon: Pause },
  { label: "Delete", title: "Review before removing recurring work.", detail: "Check the routine’s name and timing before confirming removal. The sample can be reset at any time.", icon: Trash2 },
];

function RoutineManagementPreview() {
  const [step, setStep] = useState(0);
  const [exists, setExists] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hour, setHour] = useState("09:00");
  const [savedHour, setSavedHour] = useState("09:00");
  const [notice, setNotice] = useState("Review this sample assignment, then create the routine.");
  const timeId = useId();
  const select = (value: number) => { setStep(value); setNotice(""); };
  const reset = () => { setExists(false); setPaused(false); setHour("09:00"); setSavedHour("09:00"); setStep(0); setNotice("Sample reset. Review the assignment to create it again."); };
  return <FeaturePreview caption="Create, change, pause, and remove recurring work." stages={routineStages} step={step} onSelect={select}>
    <div className={styles.previewAppHeader}><span><CalendarDays size={17} /><strong>Your routines</strong></span><span className={styles.previewStatus}>{exists ? paused ? "Paused" : "Active" : "Draft"}</span></div>
    <div className={styles.routineWork}>
      <div><h3>Morning inbox brief</h3><p>Summarize unread messages, group urgent items, and bring back a short brief.</p><div className={styles.previewFacts}><span><Mail size={14} />Email</span><span><CalendarDays size={14} />Weekdays · {savedHour}</span><span>Asia/Calcutta</span></div></div>
      {step === 1 ? <div className={styles.previewEditor}><label htmlFor={timeId}>Local start time</label><select id={timeId} value={hour} onChange={(event) => setHour(event.target.value)}><option value="08:00">08:00</option><option value="09:00">09:00</option><option value="10:00">10:00</option></select><button type="button" className={styles.action} disabled={!exists} onClick={() => { setSavedHour(hour); setNotice(`Sample timing saved: weekdays at ${hour}.`); }}>Save sample edits</button>{!exists && <span>Create the sample routine first.</span>}</div>
        : step === 2 ? <div className={styles.previewDecision}><Pause size={25} /><p>{paused ? "Keep the assignment and resume its recurrence when ready." : "Pause future occurrences while keeping the assignment."}</p><button type="button" className={styles.action} disabled={!exists} onClick={() => { setPaused((value) => !value); setNotice(paused ? "Sample routine resumed." : "Sample routine paused."); }}>{paused ? "Resume sample routine" : "Pause sample routine"}</button>{!exists && <span>Create the sample routine first.</span>}</div>
        : step === 3 ? <div className={styles.previewDecision}><Trash2 size={25} /><p>Remove Morning inbox brief from the sample routine list?</p><button type="button" className={styles.action} disabled={!exists} onClick={() => { setExists(false); setPaused(false); setNotice("Sample routine removed. Reset or return to Create to start again."); }}>Confirm sample deletion</button>{!exists && <span>No sample routine is saved.</span>}</div>
        : <div className={styles.previewDecision}><FileText size={25} /><p>Review the goal and weekday timing before saving and activating this sample.</p><button type="button" className={styles.action} disabled={exists} onClick={() => { setExists(true); setPaused(false); setNotice("Sample routine created and activated. Explore Edit, Pause, or Delete."); }}>{exists ? "Sample routine created" : "Create + activate sample"}</button></div>}
    </div>
    <div className={styles.previewAppFooter}><span role="status">{notice || (exists ? "A saved sample assignment with clear timing." : "A working draft awaiting review.")}</span><button type="button" className={styles.textButton} onClick={reset}><RotateCcw size={13} />Reset</button></div>
  </FeaturePreview>;
}

const historyStages: PreviewStage[] = [
  { label: "Find", title: "Find your saved agent.", detail: "Choose an agent to restore its recent three-day conversation within history limits.", icon: Search },
  { label: "Review", title: "Recover the useful context.", detail: "Review saved messages, guided questions, and routine proposals. Composer text and unsaved card edits remain local.", icon: FileText },
  { label: "Reopen", title: "Continue from a familiar starting point.", detail: "Each agent restores its saved conversation. Restored routine proposals still require an explicit Create or Update.", icon: History },
  { label: "Continue", title: "Give the next request its place in the conversation.", detail: "Use a follow-up to refine the result or prepare the next action.", icon: MessageSquare },
];
const sampleConversations = [
  { title: "Morning inbox brief", when: "Today · 09:00", request: "Which messages need my attention today?", reply: "Two messages need a reply. The project update can wait until this afternoon.", next: "Turn the urgent items into a reply checklist." },
  { title: "Meeting preparation", when: "Yesterday · 16:20", request: "Help me prepare for tomorrow’s planning meeting.", reply: "The agenda has three decisions: scope, delivery timing, and who owns the handoff.", next: "Prepare one question for each decision." },
  { title: "Research summary", when: "Monday · 11:45", request: "Compare the options for our team’s weekly update.", reply: "A short written brief is easiest to review asynchronously. Keep decisions separate from status.", next: "Draft a concise weekly update outline." },
];

function HistoryPreview() {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(0);
  const [reopened, setReopened] = useState(false);
  const [continued, setContinued] = useState(false);
  const current = sampleConversations[selected];
  const selectStage = (value: number) => { setStep(value); setReopened(value >= 2); setContinued(value === 3); };
  return <FeaturePreview caption="Return to an agent’s saved conversation." stages={historyStages} step={step} onSelect={selectStage}>
    <div className={styles.previewAppHeader}><span><History size={17} /><strong>Saved agent chat</strong></span><span className={styles.previewStatus}>{reopened ? "Reopened" : "3 sample agents"}</span></div>
    <div className={styles.historyWork}>
      <div className={styles.conversationList} aria-label="Sample agents with saved chat">{sampleConversations.map((conversation, index) => <button type="button" key={conversation.title} aria-pressed={selected === index} onClick={() => { setSelected(index); setReopened(false); setContinued(false); }}><strong>{conversation.title}</strong><span>{conversation.when}</span></button>)}</div>
      <div className={styles.historyConversation}><h3>{current.title}</h3><p className={styles.historyRequest}>{current.request}</p><p>{current.reply}</p>{continued && <p className={styles.historyFollowup}>{current.next}</p>}<button type="button" className={styles.action} onClick={() => { if (!reopened) { setReopened(true); setStep(2); } else { setContinued(true); setStep(3); } }} disabled={continued}>{continued ? "Sample follow-up added" : reopened ? "Add sample follow-up" : "Reopen sample conversation"}</button></div>
    </div>
  </FeaturePreview>;
}

const activityStages: PreviewStage[] = [
  { label: "Successful", title: "Inspect the completed result.", detail: "A successful outcome has a result to review. Open the destination or return to the conversation for follow-up.", icon: CheckCheck },
  { label: "Blocked", title: "Resolve the condition preventing progress.", detail: "A blocked task names what is missing, such as account access, so you can address it deliberately.", icon: LockKeyhole },
  { label: "Failed", title: "Read the problem before trying again.", detail: "A failed attempt provides a reason and a recovery step. Keep the original goal visible when retrying.", icon: AlertCircle },
  { label: "Unknown", title: "Check the destination before repeating an action.", detail: "An unclear reply may hide a completed action. Inspect the destination first to avoid duplicate work.", icon: CircleHelp },
];
const sampleOutcomes = [
  { state: "Successful", title: "Morning brief prepared", summary: "A concise brief groups 12 sample messages into urgent, follow-up, and reference items.", evidence: "Result: a reviewable brief", action: "Inspect sample result", result: "Urgent: reply to the handoff question. Follow-up: confirm meeting timing. Reference: read the weekly update." },
  { state: "Blocked", title: "Email access needs attention", summary: "The sample routine stopped before reading the inbox because the account connection needs renewal.", evidence: "Reason: account access unavailable", action: "Review sample connection", result: "Email remains selected. Reconnect the account, confirm its status, then make a deliberate new request." },
  { state: "Failed", title: "The brief could not be prepared", summary: "The sample app did not return the information needed to prepare the brief.", evidence: "Reason: app response failed", action: "Inspect recovery step", result: "Keep the original assignment. Check app availability and attempt the request again after the issue is resolved." },
  { state: "Unknown", title: "The action’s outcome is unclear", summary: "A sample update was requested, but the reply did not establish whether the destination changed.", evidence: "Result: completion unconfirmed", action: "Review destination check", result: "Open the destination and check for the update. Only repeat the action after confirming that it did not complete." },
];

function ActivityPreview() {
  const [step, setStep] = useState(0);
  const [inspected, setInspected] = useState(false);
  const current = sampleOutcomes[step];
  const Icon = activityStages[step].icon;
  return <FeaturePreview caption="Understand outcomes and choose a useful recovery step." stages={activityStages} step={step} onSelect={(value) => { setStep(value); setInspected(false); }}>
    <div className={styles.previewAppHeader}><span><Workflow size={17} /><strong>Routine activity</strong></span><span className={styles.previewStatus} data-outcome={current.state}>{current.state}</span></div>
    <div className={styles.activityWork}><div className={styles.activityTimeline}><span>09:00 · Routine due</span><span>09:00 · Access checked</span><span>09:01 · Outcome recorded</span></div><div className={styles.activityResult}><Icon size={26} /><h3>{current.title}</h3><p>{current.summary}</p><span className={styles.activityEvidence}>{current.evidence}</span><button type="button" className={styles.action} onClick={() => setInspected((value) => !value)}>{inspected ? "Close sample detail" : current.action}<ArrowRight size={14} /></button>{inspected && <p className={styles.inspectedResult} role="status">{current.result}</p>}</div></div>
  </FeaturePreview>;
}

const marketplaceStages: PreviewStage[] = [
  { label: "Discover", title: "Find the capability the assignment needs.", detail: "Browse apps by the kind of work they make possible, then choose a useful match.", icon: Search },
  { label: "Inspect", title: "Understand the actions and required access.", detail: "Read what an app can help with and which permissions it needs before adding it.", icon: CircleHelp },
  { label: "Add", title: "Add a capability to this agent.", detail: "Adding an app makes it a choice for the agent. Account consent remains a separate step.", icon: Plug },
  { label: "Connect", title: "Choose the account the app may use.", detail: "Review account access and confirm its connection before using the capability for work.", icon: Link2 },
];
const sampleApps = [
  { name: "Email", icon: Mail, purpose: "Turn the inbox into a clear brief.", actions: "Find messages · summarize threads · prepare replies", access: "Read the messages needed for the assignment." },
  { name: "Calendar", icon: CalendarDays, purpose: "Prepare for the day’s meetings.", actions: "Review events · identify timing · prepare an agenda", access: "Read event titles, times, and invited participants." },
  { name: "Files", icon: FolderOpen, purpose: "Bring useful documents into the conversation.", actions: "Find documents · read content · prepare a summary", access: "Read the documents you choose to make available." },
];

function MarketplacePreview() {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(0);
  const [added, setAdded] = useState<number[]>([]);
  const [connected, setConnected] = useState<number[]>([]);
  const current = sampleApps[selected];
  const Icon = current.icon;
  const isAdded = added.includes(selected);
  const isConnected = connected.includes(selected);
  return <FeaturePreview caption="Discover an app and bring its capability to your agent." stages={marketplaceStages} step={step} onSelect={setStep}>
    <div className={styles.previewAppHeader}><span><Plug size={17} /><strong>App marketplace</strong></span><span className={styles.previewStatus}>{added.length} added</span></div>
    <div className={styles.marketplaceWork}><div className={styles.marketplaceApps} aria-label="Sample apps">{sampleApps.map((app, index) => { const AppIcon = app.icon; return <button type="button" key={app.name} aria-pressed={selected === index} onClick={() => { setSelected(index); setStep(1); }}><AppIcon size={20} /><strong>{app.name}</strong>{added.includes(index) && <Check size={14} />}</button>; })}</div><div className={styles.marketplaceDetail}><div className={styles.appIdentity}><Icon size={28} /><h3>{current.name}</h3><span>{isConnected ? "Connected" : isAdded ? "Added" : "Available"}</span></div><p>{current.purpose}</p><dl className={styles.appPermissions}><div><dt>Useful actions</dt><dd>{current.actions}</dd></div><div><dt>Account access</dt><dd>{current.access}</dd></div></dl><button type="button" className={styles.action} disabled={isConnected} onClick={() => { if (!isAdded) { setAdded((value) => [...value, selected]); setStep(2); } else { setConnected((value) => [...value, selected]); setStep(3); } }}>{isConnected ? "Sample account connected" : isAdded ? "Connect sample account" : "Add to sample agent"}</button></div></div>
  </FeaturePreview>;
}

const launchStages: PreviewStage[] = [
  { label: "Assignment", title: "Give the agent a clear job.", detail: "Review the saved purpose and the kind of result you want to receive.", icon: FileText },
  { label: "Readiness", title: "Check the conditions for useful work.", detail: "Confirm instructions, app choices, and account access before opening the workspace.", icon: ShieldCheck },
  { label: "Open", title: "Bring the prepared agent into its workspace.", detail: "Open the agent with its assignment and connected capabilities visible together.", icon: ExternalLink },
  { label: "First task", title: "Begin with one concrete request.", detail: "Give the agent a focused first task, then use its reply to decide on the next step.", icon: MessageSquare },
];

function LaunchPreview() {
  const [step, setStep] = useState(0);
  const [checks, setChecks] = useState([true, false, false]);
  const [opened, setOpened] = useState(false);
  const [requested, setRequested] = useState(false);
  const ready = checks.every(Boolean);
  const labels = ["Assignment reviewed", "Email selected", "Account access checked"];
  return <FeaturePreview caption="Check readiness and open a prepared agent workspace." stages={launchStages} step={step} onSelect={setStep}>
    <div className={styles.previewAppHeader}><span><Bot size={17} /><strong>Morning brief agent</strong></span><span className={styles.previewStatus}>{opened ? "Workspace open" : ready ? "Ready" : "Review readiness"}</span></div>
    <div className={styles.launchWork}><div className={styles.launchChecklist}><h3>Ready for useful work</h3>{labels.map((label, index) => <button key={label} type="button" aria-pressed={checks[index]} onClick={() => { setChecks((value) => value.map((check, checkIndex) => checkIndex === index ? !check : check)); setOpened(false); setRequested(false); setStep(1); }}><span className={checks[index] ? styles.checkedBox : styles.emptyBox}>{checks[index] && <Check size={13} />}</span>{label}</button>)}</div><div className={styles.launchWorkspace}>{opened ? <><h3>Your agent workspace</h3><p className={styles.historyRequest}>{requested ? "Prepare a clear brief of today’s unread messages." : "A clear goal and connected Email are ready for the first request."}</p>{requested && <p role="status">Sample request added to the conversation. The next reply belongs here.</p>}<button type="button" className={styles.action} disabled={requested} onClick={() => { setRequested(true); setStep(3); }}>{requested ? "Sample task added" : "Add sample first task"}</button></> : <><Monitor size={30} /><h3>Open with confidence</h3><p>Turn the inbox into a clear morning briefing, with instructions and account access checked.</p><button type="button" className={styles.action} disabled={!ready} onClick={() => { setOpened(true); setStep(2); }}>Open sample workspace<ArrowRight size={14} /></button>{!ready && <span>Complete the readiness checks to continue.</span>}</>}</div></div>
  </FeaturePreview>;
}

const desktopStages: PreviewStage[] = [
  { label: "Choose task", title: "Define the desktop task and its limits.", detail: "Choose a concrete task inside a controlled virtual machine and name the result to bring back.", icon: Monitor },
  { label: "Review scope", title: "Review what the agent may interact with.", detail: "Inspect the allowed window, documents, and destination before beginning the controlled task.", icon: ShieldCheck },
  { label: "Follow steps", title: "Keep desktop actions visible.", detail: "Follow the intended task sequence in the controlled desktop and keep an interruption point available.", icon: Workflow },
  { label: "Review result", title: "Inspect the work before accepting it.", detail: "Review the resulting document or prepared change, then decide whether to keep it or request a revision.", icon: CheckCheck },
];
const desktopTasks = [
  { name: "Prepare a document", scope: "A sample document window and one selected document.", steps: ["Open the selected document", "Organize the supplied notes", "Prepare the summary for review"], result: "A three-part brief: decisions, owners, and next actions." },
  { name: "Organize files", scope: "A sample folder with the files selected for this task.", steps: ["Inspect the selected files", "Group related documents", "Propose names and folders"], result: "A reviewable folder plan with clear names and no accepted changes yet." },
];

function DesktopPreview() {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(0);
  const [reviewed, setReviewed] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const current = desktopTasks[selected];
  return <FeaturePreview caption="A controlled desktop for tasks that need a visible workspace." stages={desktopStages} step={step} onSelect={setStep} future>
    <div className={styles.previewAppHeader}><span><Monitor size={17} /><strong>Controlled desktop</strong></span><span className={styles.previewStatus}>Virtual-machine concept</span></div>
    <div className={styles.desktopWork}><div className={styles.desktopTaskList} aria-label="Sample desktop tasks">{desktopTasks.map((task, index) => <button type="button" key={task.name} aria-pressed={selected === index} onClick={() => { setSelected(index); setStep(0); setReviewed(false); setAccepted(false); }}><FolderOpen size={17} /><span>{task.name}</span></button>)}</div><div className={styles.desktopWindow}><div className={styles.desktopWindowTitle}><FileText size={14} /><strong>{current.name}</strong><span>Sample window</span></div><p>{current.scope}</p>{step < 3 ? <ol className={styles.desktopSteps}>{current.steps.map((item, index) => <li key={item} className={step === 2 && index === 1 ? styles.currentDesktopStep : ""}>{item}</li>)}</ol> : <p className={styles.desktopResult}>{current.result}</p>}<button type="button" className={styles.action} disabled={accepted} onClick={() => { if (!reviewed) { setReviewed(true); setStep(1); } else if (step < 2) setStep(2); else if (step === 2) setStep(3); else setAccepted(true); }}>{accepted ? "Sample review accepted" : !reviewed ? "Review sample scope" : step < 2 ? "Preview task sequence" : step === 2 ? "Inspect sample result" : "Accept sample review"}</button>{accepted && <span role="status">The sample review is complete. No desktop task was executed.</span>}</div></div>
  </FeaturePreview>;
}
function ProductDiagram() {
  const [view, setView] = useState<"question" | "routine">("question");
  return (
    <VisualFrame>
      <div className={styles.visualHeader}><p>Shape a morning brief in your agent workspace.</p><span className={styles.sampleLabel}>Sample task</span></div>
      <div className={styles.productCanvas}>
        <aside className={styles.productSidebar}><div className={styles.smallBrand}><Workflow size={22} /></div><div className={styles.productAgent}><Bot size={17} /></div><div><Mail size={16} /></div><div><FolderOpen size={16} /></div><div className={styles.sidebarBottom}><UserRound size={16} /></div></aside>
        <div className={styles.productChat}>
          <div className={styles.productChatHeader}><span><Bot size={16} /><strong>Morning brief</strong></span><span className={styles.activeStatus}><i />Active</span></div>
          <div className={styles.sampleConversation}><p className={styles.sampleUser}>Summarize my unread emails every morning.</p><div className={styles.sampleReply}><Sparkles size={17} /><p>{view === "question" ? "Which time and destination should I use?" : "Here’s a draft for your morning brief."}</p></div>
            {view === "question" ? <div className={styles.sampleQuestion}><span>Choose a sample destination</span><button type="button" onClick={() => setView("routine")}><Mail size={15} />A daily inbox brief <ArrowRight size={15} /></button></div> : <div className={styles.sampleRoutine}><div><CalendarDays size={17} /><strong>Morning inbox brief</strong></div><p>Daily · 09:00 · Asia/Calcutta</p><span><FileText size={13} />Unsaved routine draft</span></div>}
          </div>
          <div className={styles.sampleComposer}><span>Continue the conversation</span><Send size={15} /></div>
        </div>
        <aside className={styles.productConfig}><SlidersHorizontal size={20} /><strong>Instructions</strong><span>Saved assignment</span><p>Turn the inbox into a clear morning briefing.</p><div className={styles.configRule} /><span>Connected apps</span><div className={styles.configTool}><Mail size={16} /><span>Email</span><Check size={14} /></div><div className={styles.configTabs}><FileText size={15} /><Plug size={15} /><CalendarDays size={15} /></div></aside>
      </div>
      <div className={styles.productFooter}><button type="button" className={styles.textButton} onClick={() => setView(view === "question" ? "routine" : "question")}><RotateCcw size={14} />{view === "question" ? "See a routine draft" : "Return to the question"}</button><span>Chat + instructions + connected apps</span></div>
      <p className={styles.disclosure}>{previewDisclosure}</p>
    </VisualFrame>
  );
}

function SelectedVisual({ kind }: { kind: string }) {
  if (Object.hasOwn(flowContent, kind)) return <FlowDiagram kind={kind as FlowKind} />;
  if (Object.hasOwn(layerContent, kind)) return <LayerDiagram kind={kind as LayerKind} />;
  if (kind === "stack") return <LayerDiagram kind="workload" />;
  if (kind === "runtime") return <RuntimeDiagram />;
  if (kind === "toolstates") return <ToolStatesDiagram />;
  if (kind === "roadmap" || kind === "references" || kind === "nextsteps") return <NextStepsDiagram />;
  if (kind === "routine-management") return <RoutineManagementPreview />;
  if (kind === "history") return <HistoryPreview />;
  if (kind === "activity") return <ActivityPreview />;
  if (kind === "marketplace") return <MarketplacePreview />;
  if (kind === "launch") return <LaunchPreview />;
  if (kind === "desktop") return <DesktopPreview />;
  return <ProductDiagram />;
}

export function SystemVisual({ kind }: { kind: string }) {
  return <SelectedVisual key={kind} kind={kind} />;
}
