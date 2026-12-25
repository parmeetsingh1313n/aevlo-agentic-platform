"use client";

import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, Cloud, FileText, Fingerprint, Laptop, LockKeyhole, MousePointer2, RotateCcw } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { usePreviewMotion } from "./use-preview-motion";
import { WebsiteMonitorShowcase } from "./website-monitor-showcase";
import styles from "./browser-showcase.module.css";

const modes = {
  playwright: {
    label: "Local Playwright", icon: Laptop,
    description: "Uses a browser on the machine running Aevlo. Take over in that browser window.",
  },
  steel: {
    label: "Cloud Steel", icon: Cloud,
    description: "Uses a hosted browser. Its live view lets you take over for sign-in or verification.",
  },
} as const;
type Mode = keyof typeof modes;
const providers: Mode[] = ["playwright", "steel"];
const views = ["Task", "Sources", "History", "Takeover"] as const;
type View = (typeof views)[number];

const stages = [
  { title: "Open the guide", short: "Open", duration: 1900 },
  { title: "Compare the options", short: "Compare", duration: 2700 },
  { title: "Show sample result", short: "Result", duration: 0 },
];

const materials = [
  { name: "Returnable crate", material: "Polypropylene", use: "Retail deliveries", consideration: "Plan a collection route" },
  { name: "Refillable glass", material: "Glass", use: "Food refills", consideration: "Check cleaning and breakage" },
  { name: "Paper sleeve", material: "Uncoated paper", use: "Dry goods", consideration: "Single use only" },
] as const;

// Both tablists use the same roving focus and automatic keyboard activation.
function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
  const tabs = Array.from(event.currentTarget.parentElement!.querySelectorAll("button"));
  const current = tabs.indexOf(event.currentTarget);
  let next: number;
  switch (event.key) {
    case "ArrowRight": next = (current + 1) % tabs.length; break;
    case "ArrowLeft": next = (current + tabs.length - 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

export function BrowserShowcase() {
  const panel = useRef<HTMLDivElement>(null);
  const motion = usePreviewMotion(panel);
  const [mode, setMode] = useState<Mode>("playwright");
  const [view, setView] = useState<View>("Task");
  const [stage, setStage] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [inControl, setInControl] = useState(false);
  const [history, setHistory] = useState<Mode[]>([]);
  const eligible = motion && playing && view === "Task" && stage < 2;

  const moveToStage = useCallback((next: number) => {
    setStage(next);
    if (next === 2) {
      setHistory((previous) => previous.includes(mode) ? previous : [mode, ...previous]);
    }
  }, [mode]);

  useEffect(() => {
    if (!eligible) return;
    const timer = window.setTimeout(() => moveToStage(stage + 1), stages[stage].duration);
    return () => window.clearTimeout(timer);
  }, [eligible, stage, moveToStage]);

  useEffect(() => {
    function openTakeover() {
      if (window.location.hash === "#browser-takeover") setView("Takeover");
    }
    openTakeover();
    window.addEventListener("hashchange", openTakeover);
    return () => window.removeEventListener("hashchange", openTakeover);
  }, []);

  function chooseMode(next: Mode) {
    if (mode === next) return;
    setMode(next);
    setStage(0);
    setPlaying(true);
    setInControl(false);
  }

  function chooseView(next: View, focus = false) {
    setView(next);
    setInControl(false);
    if (focus) document.getElementById("browser-" + next.toLowerCase())?.focus();
  }

  function visitStage(next: number, focus = false) {
    setPlaying(false);
    chooseView("Task", focus);
    moveToStage(next);
  }

  return (
    <>
      <section className={styles.section} aria-labelledby="browser-title" id="browser" data-browser-showcase>
        <div className={styles.inner}>
          <div className={styles.introduction}>
            <h2 id="browser-title">An agent that can use the web.</h2>
            <p>Ask your agent to compare options on a website. Check its sources or take over for sign-in.</p>

            <ol className={styles.workflow} aria-label="Browser sample steps">
              {stages.map((step, index) => (
                <li key={step.short} data-complete={index < stage}>
                  <button type="button" onClick={() => visitStage(index)} aria-label={step.title}
                    aria-current={index === stage && view === "Task" ? "step" : undefined}>
                    <span>{index < stage ? <Check size={15} aria-hidden="true" /> : index + 1}</span>
                    <strong>{step.title}</strong><b>{step.short}</b>
                  </button>
                </li>
              ))}
            </ol>
          </div>

          <div className={styles.preview}>
            <p className={styles.disclosure} data-sample-disclosure>
              <strong>Illustrative browser sample.</strong> No website or account is accessed.
            </p>
            <div className={styles.workbench} ref={panel} data-browser-workbench data-stage={stage} data-playing={eligible} data-motion-active={motion}>
              <div className={styles.viewTabs} role="tablist" aria-label="Sample workspace views">
                {views.map((item) => (
                  <button type="button" key={item} role="tab" id={"browser-" + item.toLowerCase()} aria-controls="browser-view-panel"
                    aria-selected={item === view} tabIndex={item === view ? 0 : -1} onClick={() => chooseView(item)} onKeyDown={navigateTabs}>
                    {item === "Takeover" && <Fingerprint size={17} aria-hidden="true" />}{item}
                  </button>
                ))}
              </div>
              <div className={styles.viewPanel} role="tabpanel" id="browser-view-panel" aria-labelledby={"browser-" + view.toLowerCase()} tabIndex={0}>
                {view === "Task" && (
                  <>
                    <div className={styles.chrome}>
                      <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>
                      <LockKeyhole size={13} aria-hidden="true" />fieldnote.example/materials
                    </div>
                    <div className={styles.site}>
                      <div className={styles.masthead}>
                        <span>fieldnote<span>.</span></span>
                        <h3>Packaging guide</h3>
                      </div>
                      <ul className={styles.materials} aria-label="Packaging formats on the sample source page">
                        {materials.map((item, index) => (
                          <li key={item.name} data-match={stage > 0 && index === 0}>
                            <ProductSketch index={index} />
                            <div><strong>{item.name}</strong><span>{item.use}</span></div>
                            {stage === 1 && index === 0 && <MousePointer2 className={styles.cursor} size={24} aria-hidden="true" />}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className={styles.reply}>
                      <BrandMark width={27} height={27} />
                      <div role="status">
                        <strong>{stage === 2 ? "Sample answer" : stage === 1 ? "Comparing formats" : "Your request"}</strong>
                        <p key={stage === 2 ? "answer" : "question"}>{stage === 2
                          ? "Try the returnable crate for retail deliveries. Plan a pickup route so you can reuse it."
                          : "Which packaging can we reuse for local deliveries? What should we plan for?"}</p>
                      </div>
                    </div>
                    <div className={styles.actions}>
                      <button type="button" onClick={() => chooseView("Sources", true)}><FileText size={16} aria-hidden="true" />Inspect source</button>
                      <button type="button" onClick={() => {
                        if (stage < 2) visitStage(2);
                        else { setStage(0); setPlaying(motion); }
                      }}>{stage === 2 ? <>Start over <RotateCcw size={15} aria-hidden="true" /></> : <>See result <ArrowRight size={16} aria-hidden="true" /></>}</button>
                    </div>
                  </>
                )}

                {view === "Sources" && (
                  <div className={styles.detail}>
                    <h3>What the guide says</h3>
                    <code>fieldnote.example/materials</code>
                    <dl>
                      {materials.map((item) => (
                        <div key={item.name}><dt>{item.name}</dt><dd>{item.material} · {item.use}<br />{item.consideration}</dd></div>
                      ))}
                    </dl>
                    <button type="button" onClick={() => visitStage(2, true)}>Compare with sample answer <ArrowRight size={16} aria-hidden="true" /></button>
                  </div>
                )}
                {view === "History" && (
                  <div className={styles.detail}>
                    <h3>Sample history</h3>
                    <p>{history.length ? "One sample result per browser, kept only in this preview." : "Finish a packaging comparison to see its result here."}</p>
                    <dl>
                      {history.map((provider) => (
                        <div key={provider}><dt>{modes[provider].label}</dt><dd>Returnable crates for local deliveries.<br />Source · Fieldnote packaging guide</dd></div>
                      ))}
                    </dl>
                    <button type="button" onClick={() => visitStage(2, true)}>Show result for {modes[mode].label} <ArrowRight size={16} aria-hidden="true" /></button>
                  </div>
                )}
                {view === "Takeover" && (
                  <div className={styles.takeover}>
                    <div role="status" key={String(inControl)}>
                      {inControl ? <Fingerprint size={40} aria-hidden="true" /> : <LockKeyhole size={36} aria-hidden="true" />}
                      <h3>{inControl ? "You’re in control." : "Sign-in needed."}</h3>
                      <p>{inControl
                        ? "You’d complete the sign-in " + (mode === "steel" ? "in Steel’s live view." : "in the local browser window.") + " Hand the page back to see the sample answer."
                        : "Imagine the guide requires a sign-in. Your agent stops here until you step in. No notification goes out."}</p>
                    </div>
                    <button type="button" onClick={() => inControl ? visitStage(2, true) : setInControl(true)}>
                      {inControl ? "Return control to agent" : "Take over browser"} <ArrowRight size={16} aria-hidden="true" />
                    </button>
                    <span>Simulation only. No sign-in required.</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className={styles.providers}>
            <div className={styles.modeTabs} role="tablist" aria-label="Browser showcase modes">
              {providers.map((item) => {
                const Icon = modes[item].icon;
                return <button type="button" key={item} id={"provider-" + item} role="tab" aria-selected={item === mode} aria-controls="browser-provider-panel"
                  tabIndex={item === mode ? 0 : -1} onClick={() => chooseMode(item)} onKeyDown={navigateTabs}>
                  <Icon size={17} aria-hidden="true" />{modes[item].label}
                </button>;
              })}
            </div>
            <p role="tabpanel" id="browser-provider-panel" aria-labelledby={"provider-" + mode}>{modes[mode].description}</p>
            <details>
              <summary>Technical details <ChevronDown size={15} aria-hidden="true" /></summary>
              <p>The Agent SDK coordinates the conversation and tools. Website tasks use your selected browser, either Local Playwright or Cloud Steel.</p>
            </details>
          </div>
        </div>
      </section>
      <WebsiteMonitorShowcase />
    </>
  );
}

function ProductSketch({ index }: { index: number }) {
  return (
    <svg viewBox="0 0 144 112" className={styles.sketch} stroke="#384033" strokeWidth="1.35" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <ellipse cx="72" cy="92" rx={index === 1 ? 33 : 55} ry="7" fill="currentColor" opacity=".12" stroke="none" />
      {index === 0 && (
        <>
          <path d="M15 41 78 22l51 17-62 22Z" fill="#f5b491" />
          <path d="M25 41 78 26l41 13-52 17Z" fill="#994b37" />
          <path d="M78 26v24" />
          <path d="m19 45 48 17v35L23 78Z" fill="#c56143" />
          <path d="m67 62 58-19-4 36-54 18Z" fill="#ee9268" />
          <path d="m15 41 52 18 62-20v7L67 67 15 48Z" fill="#f8b895" />
          <path d="M23 65 67 83l55-19M22 59l45 18 56-19M26 73l41 17 52-18" fill="none" />
          <path d="m35 58 13 5v4l-13-5ZM87 64l16-6v4l-16 6Z" fill="#384033" />
          <path d="m25 53 2 24m32-12v24m15-23v26m42-40-2 26" strokeWidth="3" stroke="#f5b491" />
        </>
      )}
      {index === 1 && (
        <>
          <path d="M60 25v10c0 7-11 9-11 20v31c0 10 46 10 46 0V55c0-11-11-13-11-20V25Z" fill="#b5c49d" />
          <path d="M85 47q4 4 4 9v30q-12 6-32 2" fill="none" stroke="#70825b" strokeWidth="4" />
          <path d="M65 31v5c0 6-10 9-10 19v26" fill="none" stroke="#edf1dc" strokeWidth="4" />
          <path d="M49 56q23 5 46 0v23q-23 6-46 0Z" fill="#f8f0dc" />
          <path d="M72 76q-9-3-7-11 8 0 7 11 0-13 9-13-1 10-9 13Z" fill="#70825b" />
          <path d="M57 19h30v8q-15 4-30 0Z" fill="#e59366" />
          <ellipse cx="72" cy="19" rx="15" ry="2.8" fill="#f7cca6" />
        </>
      )}
      {index === 2 && (
        <>
          <path d="m35 34 46-15 29 11-45 16Z" fill="#faf4e2" />
          <path d="m35 34 30 12v50L35 82Z" fill="#c6aa88" />
          <path d="m65 46 45-16v50L65 96Z" fill="#f4e6c9" />
          <path d="m39 40 22 9v39L39 79Z" fill="#9c7f60" />
          <path d="M42 45v30l17 8m-17-8 17-5" fill="none" />
          <path d="m73 56 28-10m-28 15 20-7m-20 27 13-5" />
          <circle cx="94" cy="69" r="8" fill="#ef946e" />
        </>
      )}
    </svg>
  );
}
