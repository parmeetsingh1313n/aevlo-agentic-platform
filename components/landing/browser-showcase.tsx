"use client";

import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Cloud, FileText, Globe2, History, Laptop, Layers3, LockKeyhole } from "lucide-react";
import styles from "./browser-showcase.module.css";

type Mode = "playwright" | "steel" | "sdk";
type View = "task" | "sources" | "history";
type Receipt = { id: number; mode: Mode };

const modes = {
  playwright: {
    label: "Local Playwright",
    icon: Laptop,
    title: "A browser on the app host.",
    description: "Playwright opens and works through websites on the host running Aevlo. You can take over its browser window when a task needs you.",
    location: "Ready on the app host",
    launch: "Open a page. Keep the context.",
    detail: "A reusable private profile keeps website sessions with your agent.",
  },
  steel: {
    label: "Cloud Steel",
    icon: Cloud,
    title: "A hosted browser, with you in reach.",
    description: "Steel gives your agent a hosted browser and a reusable private profile. Its live view lets you take over for sign-in or verification.",
    location: "Ready in a hosted browser",
    launch: "Website work, in the cloud.",
    detail: "The live view brings the browser back to you whenever a task needs a hand.",
  },
  sdk: {
    label: "Agent SDK",
    icon: Layers3,
    title: "One agent, coordinating the tools.",
    description: "Agent SDK powers chat and tool orchestration. When a step needs a website, your agent uses the selected Playwright or Steel browser.",
    location: "Ready for tool orchestration",
    launch: "Turn a request into useful steps.",
    detail: "Bring the task, browser evidence, and connected tools into the same conversation.",
  },
} as const;

const modeOrder: Mode[] = ["playwright", "steel", "sdk"];
const viewOrder: View[] = ["task", "sources", "history"];
const viewLabels = { task: "Task", sources: "Sources", history: "History" } as const;
const stages = [
  { title: "Choose browser", detail: "Choose how the website work runs.", duration: 2200 },
  { title: "Open observed page", detail: "Open the page and read its visible content.", duration: 2600 },
  { title: "Gather information", detail: "Collect the details that answer the request.", duration: 3000 },
  { title: "Show sample result", detail: "Bring a clear answer back with its source.", duration: 4300 },
] as const;

const materials = [
  { name: "Returnable crate", material: "Reusable polypropylene", use: "Retail deliveries", consideration: "Plan the collection route" },
  { name: "Refillable glass", material: "Glass", use: "Food refills", consideration: "Check cleaning and breakage" },
  { name: "Paper sleeve", material: "Uncoated paper", use: "Dry goods", consideration: "A single-use format" },
] as const;

export function BrowserShowcase() {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const modeTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const viewTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [mode, setMode] = useState<Mode>("playwright");
  const [view, setView] = useState<View>("task");
  const [stage, setStage] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [history, setHistory] = useState<Receipt[]>([]);
  const [announcement, setAnnouncement] = useState("");
  const modeRef = useRef<Mode>("playwright");
  const stageRef = useRef(0);
  const runRef = useRef(1);
  const epoch = useRef(0);
  const remaining = useRef({ ms: Number(stages[0].duration) });
  const lifecycle = useRef({ mounted: false, playing: true, inView: false, visible: true, reduced: false, view: "task" as View });
  const eligible = playing && inView && pageVisible && !reducedMotion && view === "task";
  const selected = modes[mode];
  const ModeIcon = selected.icon;

  const moveToStage = useCallback((next: number) => {
    if (next === 3) {
      const receipt = { id: runRef.current, mode: modeRef.current };
      setHistory((previous) => previous.some((item) => item.id === receipt.id) ? previous : [receipt, ...previous].slice(0, 3));
    }
    if (next === 0 && stageRef.current !== 0) runRef.current++;
    remaining.current = { ms: stages[next].duration };
    stageRef.current = next;
    setStage(next);
  }, []);

  useEffect(() => {
    const current = lifecycle.current;
    current.mounted = true;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    function updateMotion() {
      current.reduced = media.matches;
      setReducedMotion(media.matches);
    }
    function updateVisibility() {
      current.visible = !document.hidden;
      setPageVisible(!document.hidden);
    }
    updateMotion();
    updateVisibility();
    media.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = new IntersectionObserver(([entry]) => {
      if (!current.mounted) return;
      current.inView = entry.isIntersecting;
      setInView(entry.isIntersecting);
    }, { threshold: 0 });
    if (panelRef.current) observer.observe(panelRef.current);
    return () => {
      current.mounted = false;
      current.inView = false;
      observer.disconnect();
      media.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  // A single timeout preserves the remaining stage time across every pause.
  useEffect(() => {
    if (!eligible) return;
    const version = epoch.current;
    const timing = remaining.current;
    const started = performance.now();
    const timer = window.setTimeout(() => {
      const current = lifecycle.current;
      if (version !== epoch.current || stageRef.current !== stage || !current.mounted || !current.playing || !current.inView || !current.visible || current.reduced || current.view !== "task" || document.hidden) return;
      moveToStage((stage + 1) % stages.length);
    }, timing.ms);
    return () => {
      window.clearTimeout(timer);
      timing.ms = Math.max(0, timing.ms - (performance.now() - started));
    };
  }, [eligible, generation, stage, moveToStage]);

  function invalidate() {
    epoch.current++;
    setGeneration(epoch.current);
  }

  function chooseMode(next: Mode) {
    if (next === mode) return;
    invalidate();
    modeRef.current = next;
    setMode(next);
    runRef.current++;
    stageRef.current = 0;
    remaining.current = { ms: stages[0].duration };
    setStage(0);
    lifecycle.current.playing = true;
    lifecycle.current.view = "task";
    setPlaying(true);
    setView("task");
    setAnnouncement(`${modes[next].label} selected. The sample starts from Choose browser.`);
  }

  function chooseView(next: View, focusTab = false) {
    lifecycle.current.view = next;
    setView(next);
    if (focusTab) viewTabRefs.current[viewOrder.indexOf(next)]?.focus();
  }

  function visitStage(next: number, focusTask = false) {
    invalidate();
    lifecycle.current.playing = false;
    lifecycle.current.view = "task";
    setPlaying(false);
    setView("task");
    if (focusTask) viewTabRefs.current[0]?.focus();
    moveToStage(next);
    setAnnouncement(`Sample paused at ${stages[next].title}.`);
  }

  function keyboardIndex(key: string, index: number, length: number) {
    if (key === "ArrowRight") return (index + 1) % length;
    if (key === "ArrowLeft") return (index + length - 1) % length;
    if (key === "Home") return 0;
    if (key === "End") return length - 1;
    return null;
  }

  return (
    <section className={styles.section} aria-labelledby={`${id}-heading`} id="browser">
      <div className={styles.inner}>
        <div className={styles.introduction}>
          <h2 id={`${id}-heading`}>A browser that works with your agent.</h2>
          <p>Open a page, gather the useful details, and bring the evidence back into your workspace.</p>
          <div className={styles.modeDetail} key={mode}>
            <ModeIcon aria-hidden="true" />
            <h3>{selected.title}</h3>
            <p>{selected.description}</p>
          </div>
          <div className={styles.workflow}>
            <div className={styles.trace} aria-hidden="true" style={{ "--trace-progress": stage / 3 } as CSSProperties}><span style={{ transform: `scaleY(${stage / 3})` }} /></div>
            <ol>
              {stages.map((step, index) => (
                <li key={step.title} data-state={index === stage ? "current" : index < stage ? "complete" : "waiting"}>
                  <button type="button" onClick={() => visitStage(index)} aria-label={`Go to step ${index + 1}: ${step.title}`} aria-current={index === stage ? "step" : undefined}>
                    <span className={styles.stepMarker}>{index < stage ? <Check aria-hidden="true" /> : index + 1}</span>
                    <span><strong>{step.title}</strong><span>{step.detail}</span></span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className={styles.workbench} ref={panelRef} data-browser-showcase="" data-stage={stage} data-playing={eligible} data-motion-active={inView && pageVisible && !reducedMotion}>
          <div className={styles.modeTabs} role="tablist" aria-label="Browser showcase modes">
            {modeOrder.map((item, index) => {
              const Icon = modes[item].icon;
              return <button type="button" key={item} id={`${id}-mode-${item}`} role="tab" aria-selected={mode === item} aria-controls={`${id}-mode-panel`} tabIndex={mode === item ? 0 : -1} ref={(node) => { modeTabRefs.current[index] = node; }} onClick={() => chooseMode(item)} onKeyDown={(event) => {
                const next = keyboardIndex(event.key, index, modeOrder.length);
                if (next === null) return;
                event.preventDefault();
                chooseMode(modeOrder[next]);
                modeTabRefs.current[next]?.focus();
              }}><Icon aria-hidden="true" /><span>{modes[item].label}</span></button>;
            })}
          </div>

          <div role="tabpanel" id={`${id}-mode-panel`} aria-labelledby={`${id}-mode-${mode}`}>
            <div className={styles.workspaceHeader}>
              <span className={styles.sampleLabel}>Interactive sample</span>
              <div className={styles.viewTabs} role="tablist" aria-label="Sample workspace views">
                {viewOrder.map((item, index) => <button type="button" key={item} id={`${id}-view-${item}`} role="tab" aria-selected={view === item} aria-controls={`${id}-view-panel`} tabIndex={view === item ? 0 : -1} ref={(node) => { viewTabRefs.current[index] = node; }} onClick={() => chooseView(item)} onKeyDown={(event) => {
                  const next = keyboardIndex(event.key, index, viewOrder.length);
                  if (next === null) return;
                  event.preventDefault();
                  chooseView(viewOrder[next]);
                  viewTabRefs.current[next]?.focus();
                }}>{viewLabels[item]}</button>)}
              </div>
            </div>

            <div className={styles.viewPanel} role="tabpanel" id={`${id}-view-panel`} aria-labelledby={`${id}-view-${view}`} tabIndex={0}>
              {view === "task" ? <div className={styles.browser}>
                <div className={styles.browserChrome}>
                  <div className={styles.windowDots} aria-hidden="true"><span /><span /><span /></div>
                  <div className={styles.navigationIcons} aria-hidden="true"><ChevronLeft /><ChevronRight /></div>
                  <div className={styles.address}><LockKeyhole aria-hidden="true" /><span>{stage === 0 ? "Ready to open a page" : "fieldnote.example/materials"}</span></div>
                  <Globe2 className={styles.chromeGlobe} aria-hidden="true" />
                </div>
                <div className={styles.browserContent} data-ready={stage === 3}>
                  {stage === 0 ? <div className={styles.launch}>
                    <div className={styles.launchCopy}>
                      <ModeIcon aria-hidden="true" />
                      <span>{selected.location}</span>
                      <h3>{selected.launch}</h3>
                      <p>{selected.detail}</p>
                    </div>
                    <div className={styles.launchPreview}>
                      <span className={styles.siteWordmark}>fieldnote<span>.</span></span>
                      <p>Reuse starts<br />with a return.</p>
                      <div><FileText aria-hidden="true" /><span>Materials guide<br /><strong>Ready to read</strong></span></div>
                    </div>
                  </div> : <div className={styles.observedPage} key="observed-page">
                    <div className={styles.siteHeader}><span className={styles.siteWordmark}>fieldnote<span>.</span></span><span>Materials &amp; makers</span></div>
                    <div className={styles.pageHeading}><span>Materials guide</span><h3>A better loop<br />for packaging.</h3><p>Three formats. Different things to consider.</p></div>
                    <table className={styles.materials}>
                      <caption className={styles.srOnly}>Packaging formats on the source page</caption>
                      <thead><tr><th scope="col">Format</th><th scope="col">Used for</th><th scope="col">Consider</th></tr></thead>
                      <tbody>{materials.map((item) => <tr key={item.name} data-observed={stage >= 2}><th scope="row">{item.name}<span>{item.material}</span></th><td>{item.use}</td><td>{item.consideration}</td></tr>)}</tbody>
                    </table>
                    <div className={styles.sourceFootnote}><span>Material library / Packaging</span><button type="button" onClick={() => chooseView("sources", true)}>Inspect source <ArrowRight aria-hidden="true" /></button></div>
                  </div>}

                  {stage === 2 && <div className={styles.observation}><SearchMark /><span>Reading formats, uses, and considerations from the page.</span></div>}
                  {stage === 3 && <div className={styles.sampleResult}>
                    <span className={styles.resultLabel}><Check aria-hidden="true" />Result ready</span>
                    <h3>A clearer comparison.</h3>
                    <p>Crates need a collection route. Glass needs a cleaning plan. Paper sleeves fit dry goods, with a single-use format.</p>
                    <ul><li><Check aria-hidden="true" /><span>Three formats compared</span></li><li><Check aria-hidden="true" /><span>Considerations kept visible</span></li><li><Check aria-hidden="true" /><span>Source attached to the result</span></li></ul>
                    <button type="button" onClick={() => chooseView("sources", true)}><FileText aria-hidden="true" /><span>Fieldnote materials guide</span><ArrowRight aria-hidden="true" /></button>
                  </div>}
                </div>
                <div className={styles.taskDock}><span><Globe2 aria-hidden="true" />Compare reusable packaging formats</span><strong>{stages[stage].title}</strong></div>
              </div> : view === "sources" ? <div className={styles.sources}>
                <div className={styles.panelHeading}><FileText aria-hidden="true" /><h3>One page. Visible evidence.</h3><p>The result uses the material, use, and consideration shown in this source preview.</p></div>
                <div className={styles.sourceIdentity}><span>Fieldnote materials guide</span><code>fieldnote.example/materials</code></div>
                <dl className={styles.evidence}>{materials.map((item) => <div key={item.name}><dt>{item.name}</dt><dd><span>{item.material} · {item.use}</span><strong>{item.consideration}</strong></dd></div>)}</dl>
                <button type="button" className={styles.returnAction} onClick={() => chooseView("task", true)}>Return to the task <ArrowRight aria-hidden="true" /></button>
              </div> : <div className={styles.history}>
                <div className={styles.panelHeading}><History aria-hidden="true" /><h3>A result you can return to.</h3><p>Completed runs from this preview stay here while you explore.</p></div>
                {history.length ? <ol>{history.map((receipt) => <li key={receipt.id}><span className={styles.receiptIcon}><Check aria-hidden="true" /></span><div><strong>Packaging comparison</strong><span>{modes[receipt.mode].label} · Source included</span><p>Collection, cleaning, and single-use considerations gathered from Fieldnote.</p></div><span className={styles.receiptStatus}>Completed</span></li>)}</ol> : <div className={styles.emptyHistory}><FileText aria-hidden="true" /><p>Finish the sample to see its result here.</p><button type="button" onClick={() => visitStage(3, true)}>Show the result <ArrowRight aria-hidden="true" /></button></div>}
              </div>}
            </div>

            <span className={styles.srOnly} role="status" aria-live="polite">{announcement}</span>
          </div>
        </div>
      </div>
      <p className={styles.takeoverNote}>Sign-in, OTP, or verification may need your takeover. Your agent continues with the browser evidence it can verify.</p>
    </section>
  );
}

function SearchMark() {
  return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 5V3h2M15 3h2v2M17 15v2h-2M5 17H3v-2M5 10h10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
