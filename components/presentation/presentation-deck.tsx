"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, CircleHelp, FileText, Fullscreen, Grid2X2, Keyboard, Moon, Pause, Play, Printer, RotateCcw, Sparkles, Workflow, X } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { slides, type DeckSlide } from "./deck-content";
import { SystemVisual } from "./system-visuals";
import { ProductDemo } from "./product-demo";
import styles from "./presentation-deck.module.css";

const sections = [...new Set(slides.map((slide) => slide.section))];
const demoKinds = new Set(["create", "config", "conflict", "questions", "routine", "example"]);
type Panel = "outline" | "notes" | "help" | null;

function subscribeHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  window.addEventListener("popstate", callback);
  return () => { window.removeEventListener("hashchange", callback); window.removeEventListener("popstate", callback); };
}
function subscribeMotion(callback: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}
function subscribeVisibility(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

function AgentArtifact({ still = false }: { still?: boolean }) {
  const [selected, setSelected] = useState(0);
  const nodes = [
    { icon: FileText, label: "Instructions", detail: "A saved purpose gives the agent direction." },
    { icon: Sparkles, label: "Reasoning", detail: "Your agent decides how to approach the work." },
    { icon: Workflow, label: "Connected tools", detail: "Authorized capabilities let the agent work with your apps." },
  ];
  return <div className={styles.artifact} data-still={still}>
    <svg className={styles.orbits} viewBox="0 0 600 440" fill="none" aria-hidden="true">
      <defs><linearGradient id="orbit-stroke" x1="80" y1="80" x2="500" y2="360"><stop stopColor="#ed946f" /><stop offset=".5" stopColor="#505c4b" /><stop offset="1" stopColor="#a5c19a" /></linearGradient></defs>
      <ellipse className={styles.orbitOne} cx="300" cy="220" rx="220" ry="116" stroke="url(#orbit-stroke)" strokeWidth="1.4" />
      <ellipse className={styles.orbitTwo} cx="300" cy="220" rx="220" ry="116" stroke="#76806d" strokeWidth=".7" transform="rotate(60 300 220)" />
      <ellipse className={styles.orbitThree} cx="300" cy="220" rx="220" ry="116" stroke="#76806d" strokeWidth=".7" transform="rotate(-60 300 220)" />
      <circle cx="300" cy="220" r="170" stroke="#465040" strokeWidth=".5" strokeDasharray="2 8" />
      <g className={styles.signalOne}><circle cx="80" cy="220" r="5" fill="#ed946f" /><circle cx="80" cy="220" r="11" stroke="#ed946f" strokeOpacity=".3" /></g>
      <g className={styles.signalTwo}><circle cx="410" cy="411" r="4" fill="#a5c19a" /></g>
      <path d="M270 33h60M300 19v28M270 407h60M300 393v28" stroke="#53614a" strokeWidth=".5" />
    </svg>
    <div className={styles.agentCore}><BrandMark /><span>AEVLO</span><i /></div>
    {nodes.map((node, index) => <button key={node.label} className={`${styles.orbitNode} ${styles[`orbitNode${index}`]}`} aria-pressed={selected === index} onClick={() => setSelected(index)}><node.icon size={18} /><span>{node.label}</span></button>)}
    <p className={styles.artifactCaption} key={selected}>{nodes[selected].detail}</p>
  </div>;
}

const quizQuestions = [
  { question: "You change an agent's instructions. When do they persist?", answers: ["As soon as I type", "When I explicitly save", "When I send a message"], correct: 1, explanation: "General configuration stays a local draft until Save succeeds. Tool preferences save separately and immediately." },
  { question: "Gmail is enabled. Can the agent use your Gmail account?", answers: ["Yes, enabled means authorized", "Only after account authorization", "Only after a routine is scheduled"], correct: 1, explanation: "Enabling an app expresses your preference. Connecting an account gives access. The account must be verified before work begins." },
  { question: "The agent proposes a weekday routine. What happens now?", answers: ["It starts without approval", "The proposal is already active", "A draft waits for your review"], correct: 2, explanation: "The proposal restores with chat, but Create or Update separately saves the routine. New routines start inactive; review the details before activating one." },
  { question: "What returns when you reopen an agent?", answers: ["Every unsent edit", "Its recent saved conversation", "Only the agent's name"], correct: 1, explanation: "Submitted turns and original proposals restore for three days within message and size limits. Unsent text and unsubmitted card or profile edits remain local." },
  { question: "An external tool ran, but its result is uncertain. What next?", answers: ["Automatically repeat the same action", "Assume nothing happened", "Check the service before a new request"], correct: 2, explanation: "An external action may have completed even when its reply failed. Check the service first; then use a new conversation for any deliberate follow-up." },
  { question: "You return from consent, but access is unknown. Is Gmail ready?", answers: ["Yes, returning proves access", "Check account status before starting", "An old suggestion decides"], correct: 1, explanation: "Returning does not confirm access. A complete waiting immediate request continues once only after every required app is verified ready; Cancel waiting task stops it." },
];

function KnowledgeCheck() {
  const [question, setQuestion] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const entry = quizQuestions[question];
  const selected = answers[question];
  const score = quizQuestions.filter((item, index) => answers[index] === item.correct).length;
  return <div className={styles.quiz}>
    <div className={styles.quizMeta}><span>Question {question + 1} of {quizQuestions.length}</span><span>{Object.keys(answers).length === quizQuestions.length ? `${score} / ${quizQuestions.length} correct` : "Try what you learned"}</span></div>
    <h3>{entry.question}</h3>
    <div className={styles.quizOptions}>{entry.answers.map((answer, index) => <button key={answer} aria-pressed={selected === index} onClick={() => setAnswers((current) => ({ ...current, [question]: index }))} data-result={selected === index ? (index === entry.correct ? "correct" : "incorrect") : undefined}><span>{String.fromCharCode(65 + index)}</span>{answer}{selected === index && index === entry.correct && <Check size={18} />}</button>)}</div>
    <div className={styles.quizFeedback} aria-live="polite">{selected !== undefined ? <><strong>{selected === entry.correct ? "That's right." : "Here's the distinction."}</strong><p>{entry.explanation}</p></> : <p>Choose an answer to reveal the explanation.</p>}</div>
    <div className={styles.quizActions}><button onClick={() => { setQuestion(0); setAnswers({}); }}><RotateCcw size={14} /> Reset</button><button onClick={() => setQuestion((current) => (current + 1) % quizQuestions.length)}>{question === quizQuestions.length - 1 ? "Back to first" : "Next question"}<ArrowRight size={16} /></button></div>
  </div>;
}

function RecapVisual() {
  const [selected, setSelected] = useState(0);
  const truths = [
    { word: "Purpose", title: "Give every agent a clear assignment", detail: "A saved purpose tells the agent what to prioritise, how to respond, and which details matter to you.", icon: FileText },
    { word: "Capability", title: "Account consent makes tools usable", detail: "Selecting a toolkit and authorizing an account are separate steps. Provider readiness determines what is available.", icon: Workflow },
    { word: "State", title: "Review work before it becomes a routine", detail: "A proposal is a draft. Review it, save deliberately, choose when it runs, and inspect the outcome.", icon: BookOpen },
  ];
  const current = truths[selected];
  return <div className={styles.recap}><div className={styles.recapWords}>{truths.map((truth, index) => <button key={truth.word} aria-pressed={selected === index} onClick={() => setSelected(index)}>{truth.word}<ArrowRight size={20} /></button>)}</div><div className={styles.recapDetail} key={selected}><current.icon size={44} strokeWidth={1.2} /><h3>{current.title}</h3><p>{current.detail}</p></div></div>;
}

function SlideVisual({ slide }: { slide: DeckSlide }) {
  if (demoKinds.has(slide.id)) return <ProductDemo kind={slide.id} />;
  if (slide.id === "quiz") return <KnowledgeCheck />;
  if (slide.id === "recap") return <RecapVisual />;
  return <SystemVisual kind={slide.id === "references" ? "nextsteps" : slide.id === "stack" ? "workload" : slide.id} />;
}

export function PresentationDeck() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash.slice(1), () => "cover");
  const systemReduced = useSyncExternalStore(subscribeMotion, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => true);
  const [motionReduced, setMotionReduced] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [direction, setDirection] = useState(1);
  const [fullScreen, setFullScreen] = useState(false);
  const [fullScreenError, setFullScreenError] = useState("");
  const [search, setSearch] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const index = Math.max(0, slides.findIndex((slide) => slide.id === hash));
  const slide = slides[index];
  const reduced = systemReduced || motionReduced;

  const navigate = useCallback((next: number) => {
    const safe = Math.max(0, Math.min(slides.length - 1, next));
    setDirection(safe >= index ? 1 : -1);
    window.history.replaceState(null, "", `#${slides[safe].id}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    stage.current?.scrollTo({ top: 0, behavior: "instant" });
    if (stage.current?.contains(document.activeElement)) stage.current.focus({ preventScroll: true });
  }, [index]);

  const toggleFullScreen = useCallback(async () => {
    try {
      setFullScreenError("");
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { setFullScreenError("Full screen is unavailable in this browser. You can continue using the presentation here."); setPanel("help"); setAutoAdvance(false); }
  }, []);

  useEffect(() => {
    const update = () => setFullScreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  useEffect(() => {
    const node = dialog.current;
    if (panel && node && !node.open) node.showModal();
    if (!panel && node?.open) node.close();
  }, [panel]);

  useEffect(() => {
    if (!autoAdvance || panel || index === slides.length - 1 || !visible) return;
    const timer = window.setTimeout(() => navigate(index + 1), 18000);
    return () => window.clearTimeout(timer);
  }, [autoAdvance, index, navigate, panel, visible]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || panel || target.closest("input, textarea, select, [contenteditable=true], [data-deck-interactive]")) return;
      if (event.key === " " && target.closest("button, a, summary, [role=button]")) return;
      if (event.repeat) return;
      if (["ArrowRight", "PageDown", " "].includes(event.key)) { event.preventDefault(); setAutoAdvance(false); navigate(index + 1); }
      if (["ArrowLeft", "PageUp"].includes(event.key)) { event.preventDefault(); setAutoAdvance(false); navigate(index - 1); }
      if (event.key === "Home") { event.preventDefault(); setAutoAdvance(false); navigate(0); }
      if (event.key === "End") { event.preventDefault(); setAutoAdvance(false); navigate(slides.length - 1); }
      if (event.key.toLowerCase() === "g") { setPanel("outline"); setAutoAdvance(false); }
      if (event.key.toLowerCase() === "n") { setPanel("notes"); setAutoAdvance(false); }
      if (event.key.toLowerCase() === "f") void toggleFullScreen();
      if (event.key.toLowerCase() === "m") setMotionReduced((value) => !value);
      if (event.key === "?") { setPanel("help"); setAutoAdvance(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, navigate, panel, toggleFullScreen]);

  const openPanel = (next: Panel) => { setPanel(next); setAutoAdvance(false); };
  const isCover = slide.id === "cover";
  const isFinale = slide.id === "finale";
  const progress = (index + 1) / slides.length * 100;
  const playing = autoAdvance && visible && !panel && !isFinale;
  const query = search.trim().toLowerCase();
  const matchesSearch = (entry: DeckSlide) => `${entry.id} ${entry.section} ${entry.title} ${entry.description} ${entry.takeaway}`.toLowerCase().includes(query);
  return <div className={styles.deck} data-motion={reduced ? "reduced" : "full"}>
    <a className={styles.skip} href="#presentation-stage" onClick={(event) => { event.preventDefault(); stage.current?.focus(); }}>Skip to slide</a>
    <header className={styles.header}>
      <Link href="/" className={styles.brand} aria-label="Aevlo home"><BrandMark /><span>aevlo<span className={styles.brandDot}>.</span></span></Link>
      <div className={styles.headerContext}><span className={styles.headerDivider} /><span>Inside the agent</span><ChevronRight size={12} /><span>{slide.section}</span></div>
      <div className={styles.headerActions}>
        <button onClick={() => openPanel("outline")} className={styles.outlineButton} title="Slide map (G)"><Grid2X2 size={16} /><span>Slide map</span></button>
        <button onClick={() => openPanel("notes")} title="Presenter notes (N)" aria-label="Presenter notes"><BookOpen size={17} /></button>
        <button onClick={() => setMotionReduced((value) => !value)} disabled={systemReduced} title={systemReduced ? "System reduced motion enabled" : "Reduce motion (M)"} aria-label={systemReduced ? "System reduced motion enabled" : "Reduce motion"} aria-pressed={reduced}><Moon size={16} /></button>
        <button className={styles.fullscreenButton} onClick={toggleFullScreen} title="Full screen (F)" aria-label={fullScreen ? "Exit full screen" : "Enter full screen"} aria-pressed={fullScreen}><Fullscreen size={17} /><span>{fullScreen ? "Exit full screen" : "Full screen"}</span></button>
      </div>
    </header>

    <main className={styles.stage} ref={stage} id="presentation-stage" tabIndex={-1}>
      <article key={slide.id} className={`${styles.slide} ${isCover || isFinale ? styles.coverSlide : styles.standardSlide}`} data-slide={slide.id} data-direction={direction} data-section={sections.indexOf(slide.section)} aria-label={`Slide ${index + 1} of ${slides.length}`}>
        {isCover || isFinale ? <>
          <div className={styles.coverCopy}>
            {isCover ? <h1>Inside<br />{" "}the <span>agent.</span></h1> : <h2>You know<br />{" "}how it <span>works.</span></h2>}
            <p>{isCover ? "Your work, organised around agents that understand the goal and use the right apps." : "A clear purpose. Connected apps. Work you can review, repeat, and control."}</p>
            <button className={styles.begin} onClick={() => { setAutoAdvance(false); navigate(isCover ? 1 : 0); }}>{isCover ? "Begin the walkthrough" : "Replay the story"}{isCover ? <ArrowRight size={20} /> : <RotateCcw size={18} />}</button>
            <div className={styles.coverMeta}><span>{slides.length} interactive slides</span><span>{isCover ? "Product vision" : "Your work. Your pace."}</span></div>
          </div>
          <div className={styles.coverArt} data-deck-interactive onPointerDown={() => setAutoAdvance(false)} onFocusCapture={() => setAutoAdvance(false)}><AgentArtifact still={reduced} /></div>
          <div className={styles.coverFoot}><span>{isCover ? "An interactive product walkthrough" : "Choose a goal. Review the work. Make it a routine."}</span><button onClick={() => openPanel("help")}><Keyboard size={14} /> Use arrow keys to explore</button></div>
        </> : <>
          <div className={styles.slideCopy}>
            <h2>{slide.title}</h2>
            <p className={styles.description}>{slide.description}</p>
            <div className={styles.takeaway}><ArrowDown size={16} /><p>{slide.takeaway}</p></div>
            <button className={styles.sourceButton} onClick={() => openPanel("notes")}><FileText size={14} /> Explore the explanation<ArrowRight size={14} /></button>
          </div>
          <div className={styles.visualArea} data-deck-interactive="true" onPointerDown={() => setAutoAdvance(false)} onFocusCapture={() => setAutoAdvance(false)}><SlideVisual slide={slide} /></div>
          <div className={styles.slideFoot}><span className={styles.status} data-status={slide.status}><i />{slide.status === "Future" ? "Future · VM implementation" : "Interactive product walkthrough"}</span><span>Click the diagram to explore</span></div>
        </>}
      </article>
    </main>

    <footer className={styles.footer}>
      <nav className={styles.sectionRail} style={{ gridTemplateColumns: `repeat(${sections.length}, minmax(0, 1fr))` }} aria-label="Presentation sections">{sections.map((section) => <button key={section} aria-label={section} onClick={() => { setAutoAdvance(false); navigate(slides.findIndex((entry) => entry.section === section)); }} aria-current={section === slide.section ? "step" : undefined}><span /><span>{section}</span></button>)}</nav>
      <div className={styles.bottomBar}>
        <div className={styles.playback}><button onClick={() => setAutoAdvance((value) => !value)} disabled={isFinale} aria-label={isFinale ? "Automatic presentation complete" : autoAdvance ? "Pause automatic slides" : "Play automatic slides"} title="Auto-advance every 18 seconds" aria-pressed={playing}>{playing ? <Pause size={16} /> : <Play size={16} />}</button><span>{playing ? "Auto-advance" : "Your pace"}</span><button onClick={() => openPanel("help")} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts"><CircleHelp size={16} /></button></div>
        <div className={styles.slideDots} aria-label="Choose slide">{slides.map((entry, entryIndex) => <button key={entry.id} aria-label={`Slide ${entryIndex + 1}: ${entry.title}`} aria-current={entryIndex === index ? "step" : undefined} onClick={() => { setAutoAdvance(false); navigate(entryIndex); }}><span /></button>)}</div>
        <div className={styles.navigation}><span className={styles.slideCount}>{String(index + 1).padStart(2, "0")}<span> / {slides.length}</span></span><button onClick={() => { setAutoAdvance(false); navigate(index - 1); }} disabled={index === 0} aria-label="Previous slide"><ArrowLeft size={18} /></button><button className={styles.next} onClick={() => { setAutoAdvance(false); navigate(index + 1); }} disabled={index === slides.length - 1} aria-label="Next slide"><ArrowRight size={18} /></button></div>
      </div>
      <div className={styles.progress}><div style={{ width: `${progress}%` }} />{playing && <span key={slide.id} className={styles.autoProgress} />}</div>
    </footer>

    <dialog ref={dialog} className={`${styles.dialog} ${panel === "notes" ? styles.notesDialog : ""}`} onCancel={(event) => { event.preventDefault(); setPanel(null); }} onClose={(event) => { if (!event.currentTarget.open) setPanel(null); }} onClick={(event) => { if (event.target === event.currentTarget) setPanel(null); }} aria-labelledby="deck-panel-title">
      <div className={styles.dialogBody}><div className={styles.dialogHeader}><h2 id="deck-panel-title">{panel === "outline" ? "Explore the presentation" : panel === "notes" ? "Behind this slide" : "Make it your presentation"}</h2><button onClick={() => setPanel(null)} aria-label="Close panel"><X size={20} /></button></div>
        {panel === "outline" && <><label className={styles.search}><span>Find a slide</span><input placeholder="Try work, accounts, or routines…" value={search} onChange={(event) => setSearch(event.target.value)} /></label><div className={styles.outlineGrid}>{sections.map((section) => { const entries = slides.filter((entry) => entry.section === section && matchesSearch(entry)); return entries.length ? <section key={section}><h3>{section}</h3>{entries.map((entry) => { const entryIndex = slides.indexOf(entry); return <button key={entry.id} onClick={() => { navigate(entryIndex); setPanel(null); }} aria-current={entryIndex === index ? "step" : undefined}><span>{String(entryIndex + 1).padStart(2, "0")}</span><strong>{entry.id === "cover" ? "Inside the agent" : entry.title}</strong><ArrowRight size={16} /></button>; })}</section> : null; })}</div>{!slides.some(matchesSearch) && <p className={styles.empty}>No slides match. Try a different topic.</p>}</>}
        {panel === "notes" && <div className={styles.presenterNotes}><span className={styles.notesCount}>Slide {index + 1} of {slides.length} · {slide.section}</span><h3>{slide.title}</h3><p className={styles.notesTakeaway}>{slide.takeaway}</p><h4>Talking points</h4>{slide.notes.map((note) => <p key={note}>{note}</p>)}<button className={styles.printButton} onClick={() => window.print()}><Printer size={16} /> Print the reading copy</button></div>}
        {panel === "help" && <div className={styles.help}>{fullScreenError && <p role="status">{fullScreenError}</p>}<p>Move through the story, interact with the diagrams, and open the notes for more detail about each workflow.</p><dl>{[["Next / previous", "←  →"], ["First / last slide", "Home / End"], ["Slide map", "G"], ["Presenter notes", "N"], ["Full screen", "F"], ["Reduce motion", "M"], ["Close a panel", "Esc"]].map(([label, key]) => <div key={label}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl><p className={styles.helpNote}>Demo actions only change this presentation. They do not connect accounts, send messages, or save project data.</p><button className={styles.printButton} onClick={() => window.print()}><Printer size={16} /> Print the reading copy</button></div>}
      </div>
    </dialog>
    <div className={styles.announcement} aria-live="polite" aria-atomic="true">Slide {index + 1} of {slides.length}: {isCover ? "Inside the agent" : slide.title}</div>
    <div className={styles.printDeck} data-reading-copy>{slides.map((entry, entryIndex) => <section className={styles.printSlide} data-reading-slide={entry.id} key={entry.id}><div className={styles.printBrand}><BrandMark /> aevlo<span>{entryIndex + 1} / {slides.length}</span></div><h2>{entry.id === "cover" ? "Inside the agent" : entry.title}</h2>{entry.status === "Future" && <p>Future · VM implementation</p>}<p>{entry.description}</p><h3>{entry.takeaway}</h3>{entry.notes.map((note) => <p key={note}>{note}</p>)}</section>)}</div>
  </div>;
}
