"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight, CircleHelp, FileText, Fullscreen, Grid2X2, Keyboard, Moon, Pause, Play, Printer, X } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { slides, team, preparationLead, type DeckSlide } from "./deck-content";
import { AcademicVisual } from "./academic-visuals";
import styles from "./presentation-deck.module.css";

const sections = [...new Set(slides.map((slide) => slide.section))];
const wideSlides = new Set(["problem", "objectives", "literature", "gap", "dataset", "methodology", "architecture", "agent-workspace", "routine-system", "evaluation", "results", "comparison", "conclusion", "references-1", "references-2"]);
const lightSlides = new Set(["problem", "objectives", "gap", "dataset", "architecture", "routine-system", "evaluation", "comparison", "references-1", "references-2"]);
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
  const isFinale = index === slides.length - 1;
  const isReferences = slide.id.startsWith("references-");
  const progress = (index + 1) / slides.length * 100;
  const playing = autoAdvance && visible && !panel && !isFinale;
  const query = search.trim().toLowerCase();
  const matchesSearch = (entry: DeckSlide) => `${entry.id} ${entry.section} ${entry.title} ${entry.description} ${entry.takeaway}`.toLowerCase().includes(query);
  return <div className={styles.deck} data-motion={reduced ? "reduced" : "full"}>
    <a className={styles.skip} href="#presentation-stage" onClick={(event) => { event.preventDefault(); stage.current?.focus(); }}>Skip to slide</a>
    <header className={styles.header}>
      <Link href="/" className={styles.brand} aria-label="Aevlo home"><BrandMark /><span>aevlo<span className={styles.brandDot}>.</span></span></Link>
      <div className={styles.headerContext}><span className={styles.headerDivider} /><span>Project presentation</span><ChevronRight size={12} /><span>{slide.section}</span></div>
      <div className={styles.headerActions}>
        <button onClick={() => openPanel("outline")} className={styles.outlineButton} title="Slide map (G)" aria-label="Slide map"><Grid2X2 size={16} /><span>Slide map</span></button>
        <button onClick={() => openPanel("notes")} title="Presenter notes (N)" aria-label="Presenter notes"><BookOpen size={17} /></button>
        <button onClick={() => setMotionReduced((value) => !value)} disabled={systemReduced} title={systemReduced ? "System reduced motion enabled" : "Reduce motion (M)"} aria-label={systemReduced ? "System reduced motion enabled" : "Reduce motion"} aria-pressed={reduced}><Moon size={16} /></button>
        <button className={styles.fullscreenButton} onClick={toggleFullScreen} title="Full screen (F)" aria-label={fullScreen ? "Exit full screen" : "Enter full screen"} aria-pressed={fullScreen}><Fullscreen size={17} /><span>{fullScreen ? "Exit full screen" : "Full screen"}</span></button>
      </div>
    </header>

    <main className={styles.stage} ref={stage} id="presentation-stage" tabIndex={-1}>
      <article key={slide.id} className={`${styles.slide} ${isCover ? styles.coverSlide : styles.standardSlide}`} data-slide={slide.id} data-layout={wideSlides.has(slide.id) ? "wide" : "split"} data-tone={lightSlides.has(slide.id) ? "light" : "dark"} data-direction={direction} data-section={sections.indexOf(slide.section)} aria-label={`Slide ${index + 1} of ${slides.length}`}>
        {isCover ? <>
          <div className={styles.coverCopy}>
            <span className={styles.eyebrow}>Team {team.number} / Project introduction</span>
            <h1>Aevlo<span>.</span></h1><h2 className={styles.coverSubtitle}>AI Agentic Platform</h2>
            <p>{slide.description}</p>
            <div className={styles.teamMembers}>{team.members.map(member => <div key={member.enrollment}><strong>{member.name}</strong><span>{member.enrollment}</span></div>)}</div>
            <p className={styles.mentor}>Mentor: <strong>{team.mentor}</strong></p>
            <button className={styles.begin} onClick={() => { setAutoAdvance(false); navigate(1); }}>Explore the project<ArrowRight size={20} /></button>
          </div>
          <div className={styles.coverArt} data-deck-interactive onPointerDown={() => setAutoAdvance(false)} onFocusCapture={() => setAutoAdvance(false)}><AcademicVisual kind={slide.id} /></div>
          <div className={styles.coverFoot}><span>{slides.length} slides / Academic project presentation</span><button onClick={() => openPanel("help")}><Keyboard size={14} /> Use arrow keys to explore</button></div>
        </> : <>
          <div className={styles.slideCopy}>
            <span className={styles.eyebrow}>{slide.eyebrow || slide.section}</span>
            <h2>{slide.title}</h2>
            <p className={styles.description}>{slide.description}</p>
            <div className={styles.takeaway}><span /><p>{slide.takeaway}</p></div>
            <button className={styles.sourceButton} onClick={() => openPanel("notes")}><FileText size={14} /> Presenter notes<ArrowRight size={14} /></button>
          </div>
          <div className={styles.visualArea} data-deck-interactive="true" onPointerDown={() => setAutoAdvance(false)} onFocusCapture={() => setAutoAdvance(false)}>{isReferences ? <ol className={styles.references}>{slide.references?.map(reference => <li key={reference.number}><span>[{reference.number}]</span><p>{reference.text} <a href={reference.url} target="_blank" rel="noreferrer">Source</a></p></li>)}</ol> : <AcademicVisual kind={slide.id} />}</div>
          <div className={styles.slideFoot}><span className={styles.status}><i />{slide.id === "literature" || slide.id === "gap" || slide.id === "comparison" ? "Reviewed literature / qualitative scope" : isReferences ? "IEEE reference format" : slide.id === "evaluation" || slide.id === "results" ? "Controlled evaluation / stated limits" : "Project design and implementation"}</span><span>Aevlo / {String(index + 1).padStart(2, "0")}</span></div>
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
        {panel === "outline" && <><label className={styles.search}><span>Find a slide</span><input placeholder="Try work, accounts, or routines…" value={search} onChange={(event) => setSearch(event.target.value)} /></label><div className={styles.outlineGrid}>{sections.map((section) => { const entries = slides.filter((entry) => entry.section === section && matchesSearch(entry)); return entries.length ? <section key={section}><h3>{section}</h3>{entries.map((entry) => { const entryIndex = slides.indexOf(entry); return <button key={entry.id} onClick={() => { navigate(entryIndex); setPanel(null); }} aria-current={entryIndex === index ? "step" : undefined}><span>{String(entryIndex + 1).padStart(2, "0")}</span><strong>{entry.title}</strong><ArrowRight size={16} /></button>; })}</section> : null; })}</div>{!slides.some(matchesSearch) && <p className={styles.empty}>No slides match. Try a different topic.</p>}</>}
        {panel === "notes" && <div className={styles.presenterNotes}><span className={styles.notesCount}>Slide {index + 1} of {slides.length} / {slide.section}</span><h3>{slide.title}</h3><p className={styles.notesTakeaway}>{slide.takeaway}</p><p>Preparation lead: <strong>{preparationLead(index)}</strong></p><h4>Talking points</h4>{slide.notes.map((note) => <p key={note}>{note}</p>)}{slide.references?.map(reference => <p key={reference.number}>[{reference.number}] {reference.text} <a href={reference.url} target="_blank" rel="noreferrer">Source</a></p>)}<button className={styles.printButton} onClick={() => window.print()}><Printer size={16} /> Print all 20 slides</button></div>}
        {panel === "help" && <div className={styles.help}>{fullScreenError && <p role="status">{fullScreenError}</p>}<p>Explore the project, try the illustrated controls and open the notes for more detail about each workflow.</p><dl>{[["Next / previous", "←  →"], ["First / last slide", "Home / End"], ["Slide map", "G"], ["Presenter notes", "N"], ["Full screen", "F"], ["Reduce motion", "M"], ["Close a panel", "Esc"]].map(([label, key]) => <div key={label}><dt>{label}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl><p className={styles.helpNote}>Demo actions only change this presentation. They do not connect accounts, send messages, or save project data.</p><button className={styles.printButton} onClick={() => window.print()}><Printer size={16} /> Print all 20 slides</button></div>}
      </div>
    </dialog>
    <div className={styles.announcement} aria-live="polite" aria-atomic="true">Slide {index + 1} of {slides.length}: {slide.title}</div>
    <div className={styles.printDeck} data-reading-copy>{slides.map((entry, entryIndex) => <section className={styles.printSlide} data-reading-slide={entry.id} key={entry.id}><div className={styles.printBrand}><BrandMark /> aevlo<span>{entryIndex + 1} / {slides.length}</span></div><h2>{entry.title}</h2><p>{entry.eyebrow}</p><p>{entry.description}</p><h3>{entry.takeaway}</h3>{entry.notes.map((note) => <p key={note}>{note}</p>)}{entry.references?.map(reference => <p key={reference.number}>[{reference.number}] {reference.text} {reference.url}</p>)}</section>)}</div>
  </div>;
}
