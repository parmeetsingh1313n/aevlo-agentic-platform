"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ArrowDown, ArrowUp, Check, ChevronRight, CirclePause, Clock3, Globe2, Pause, Play } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import { landingSamples, type LandingSampleId } from "./landing-samples";
import { ProfileAvatar, profileNames } from "./profile-avatar";
import { cadenceLabel, deliveryTool, weekdays } from "./routine-preview";
import { usePreviewMotion } from "./use-preview-motion";
import styles from "./landing-interactions.module.css";

const tools = [
  { slug: "gmail", name: "Gmail", x: 17, y: 23, detail: "Find important emails or prepare an inbox update." },
  { slug: "slack", name: "Slack", x: 50, y: 10, detail: "Gather team updates or post a summary to a channel." },
  { slug: "googlecalendar", name: "Calendar", x: 83, y: 23, detail: "Bring meetings and upcoming commitments into a brief." },
  { slug: "notion", name: "Notion", x: 89, y: 62, detail: "Pull priorities from project notes and checklists." },
  { slug: "github", name: "GitHub", x: 68, y: 88, detail: "Summarize open issues and pull requests." },
  { slug: "googledocs", name: "Google Docs", x: 32, y: 88, detail: "Use project documents to put team updates in context." },
  { slug: "reddit", name: "Reddit", x: 11, y: 62, detail: "Include community discussions in your research." },
];

const steps = [
  { title: "Describe the task", short: "Task", body: "Your agent asks for any details it still needs." },
  { title: "Review the plan", short: "Plan", body: "Check the instructions, schedule and destination." },
  { title: "Choose when to start", short: "Activate", body: "Save it inactive. Only activation starts the schedule." },
  { title: "Inspect the result", short: "Result", body: "Find the output and the tools used in History." },
];

const desktopStory = "(min-width: 960px) and (min-height: 650px) and (prefers-reduced-motion: no-preference)";
function subscribeScene(callback: () => void) {
  const media = window.matchMedia(desktopStory);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}
const sceneSnapshot = () => window.matchMedia(desktopStory).matches;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function PlatformStory() {
  const { sampleId, sample, draft } = useLandingSample();
  const enhanced = useSyncExternalStore(subscribeScene, sceneSnapshot, () => false);
  const [active, setActive] = useState(0);
  const section = useRef<HTMLElement>(null);
  const panels = useRef<(HTMLElement | null)[]>([]);
  const rail = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = section.current;
    if (!enhanced || !element) return;
    let frame: number | null = null;
    let visible = false;
    let top = 0;
    let travel = 1;
    let lastStep = -1;

    // Measure only on entry and layout changes. Scroll frames write transforms and
    // opacity directly, with React involved only when the active step changes.
    const update = () => {
      frame = null;
      const progress = clamp((window.scrollY - top) / travel);
      const position = progress * (steps.length - 1);
      const reveal = clamp((position - .24) / .52);
      panels.current.forEach((panel, index) => {
        if (!panel) return;
        const distance = index - position;
        const offset = clamp((Math.abs(distance) - .24) / .52);
        const shift = Math.sign(distance) * offset * 100;
        // Keep the request in place as the answer underneath becomes a plan.
        // Move adjacent views one full height apart so pausing mid-scroll
        // never superimposes two blocks of text.
        const sharedPrompt = index < 2 && position <= 1;
        panel.style.opacity = String(offset === 1 ? 0 : 1 - offset * .2);
        panel.style.transform = `translateY(${sharedPrompt ? 0 : shift}%)`;
        if (index < 2) {
          panel.style.setProperty("--exchange-y", `${sharedPrompt ? shift : 0}%`);
          panel.style.setProperty("--prompt-x", `${-reveal * 12}%`);
        }
      });
      if (rail.current) rail.current.style.transform = `scaleY(${progress})`;
      const step = Math.round(position);
      if (lastStep !== step) {
        lastStep = step;
        setActive(step);
      }
    };

    const queue = () => {
      if (visible && !document.hidden && frame === null) frame = requestAnimationFrame(update);
    };
    const measure = () => {
      if (!visible) return;
      top = element.getBoundingClientRect().top + window.scrollY;
      travel = Math.max(1, element.offsetHeight - window.innerHeight);
      queue();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      measure();
    });
    const resize = new ResizeObserver(measure);
    observer.observe(element);
    resize.observe(document.body);
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", measure);
    document.addEventListener("visibilitychange", measure);
    return () => {
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", measure);
      document.removeEventListener("visibilitychange", measure);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [enhanced]);

  function goToStep(index: number) {
    const element = section.current;
    if (enhanced && element) {
      const top = element.getBoundingClientRect().top + window.scrollY;
      const travel = element.offsetHeight - window.innerHeight;
      window.scrollTo({ top: top + travel * index / (steps.length - 1), behavior: "smooth" });
    } else {
      const panel = panels.current[index];
      panel?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: "start" });
    }
  }

  const destination = deliveryTool(draft.destination);
  const cadence = cadenceLabel(draft.days);
  const prompt = draft.prompt.trim() || "Add a task in the example to see it here.";
  const name = profileNames[sampleId];
  const custom = prompt !== sample.prompt;

  return (
    <section ref={section} id="how-it-works" className={styles.story} data-enhanced={enhanced} aria-labelledby="workflow-title">
      <div className={styles.storyInner}>
        <div>
          <p className={styles.eyebrow}>How it works</p>
          <h2 id="workflow-title">From one request<br />to a routine.</h2>
          <nav className={styles.storyNav} aria-label="Explore the workflow">
            <span className={styles.rail} aria-hidden="true"><span ref={rail} /></span>
            {steps.map((step, index) => (
              <button key={step.short} type="button" onClick={() => goToStep(index)}
                aria-controls={`aevlo-step-${index}`} aria-current={active === index && enhanced ? "step" : undefined}>
                <span className={styles.stepNumber} aria-hidden="true">0{index + 1}</span>
                <span className={styles.stepDescription}><strong>{step.title}</strong>{step.body}</span>
                <span className={styles.shortLabel}>{step.short}</span>
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            ))}
          </nav>
        </div>
        <div className={styles.workspace}>
          <header className={styles.appBar}>
            <ProfileAvatar id={sampleId} size={40} />
            <div><strong>{name}</strong><span>{sample.name}</span></div>
            <span>Sample workspace</span>
          </header>
          <div className={styles.panels}>
            {steps.map((step, index) => (
              <article key={step.short} ref={element => { panels.current[index] = element; }}
                id={`aevlo-step-${index}`} className={styles.panel} aria-hidden={enhanced && index !== active}
                tabIndex={enhanced ? undefined : -1}>
                <h3><span>0{index + 1}</span> {step.title}</h3>
                {index === 0 && (
                  <div className={styles.conversation}>
                    <p className={styles.prompt}>{prompt}</p>
                    <div className={styles.exchange}>
                      <div>
                        <p className={styles.reply}><ProfileAvatar id={sampleId} size={30} />When and where would you like your update?</p>
                        <p className={styles.answer}>{cadence} at {draft.time} · {draft.destination}</p>
                      </div>
                    </div>
                  </div>
                )}
                {index === 1 && (
                  <div className={styles.proposal}>
                    <p className={styles.prompt}>{prompt}</p>
                    <div className={styles.exchange}>
                      <dl>
                        <div><dt>Schedule</dt><dd>{cadence} · {draft.time}</dd></div>
                        <div><dt>Tools</dt><dd>{tools.filter(tool => sample.tools.includes(tool.slug)).map(tool => tool.name).join(", ")}</dd></div>
                        <div><dt>Delivery</dt><dd><IntegrationBrandIcon slug={destination} size={17} />{draft.destination}</dd></div>
                      </dl>
                    </div>
                  </div>
                )}
                {index === 2 && (
                  <div className={styles.activation}>
                    <p><CirclePause size={18} aria-hidden="true" />Saved inactive</p>
                    <div aria-hidden="true" className={styles.days}>
                      {weekdays.map((day, i) => <span key={day} data-on={draft.days.includes(i)}>{day}</span>)}
                    </div>
                    <strong>{cadence} at {draft.time}</strong>
                    <p>Activate the routine to start this schedule. You can pause it any time.</p>
                  </div>
                )}
                {index === 3 && (
                  <div className={styles.receipt}>
                    <p><Check size={16} aria-hidden="true" />Completed example <span>{draft.time} · local</span></p>
                    {custom ? <p className={styles.prompt}>Your request · {prompt}</p> : (
                      <ul>{sample.resultItems.map(item => <li key={item.label}>{item.title}</li>)}</ul>
                    )}
                    <div><IntegrationBrandIcon slug={destination} size={18} />{draft.destination} · {custom ? "Sample only" : "Preview"}</div>
                  </div>
                )}
              </article>
            ))}
          </div>
          <div className={styles.workspaceFooter}>
            <span role="img" aria-label={tools.filter(tool => sample.tools.includes(tool.slug)).map(tool => tool.name).join(", ")}>{sample.tools.map(slug => <IntegrationBrandIcon key={slug} slug={slug} size={20} />)}</span>
            <span><Clock3 size={15} aria-hidden="true" />{draft.time}</span>
            <button type="button" onClick={() => goToStep((active + 1) % steps.length)}>
              {["Review plan", "See saved draft", "Preview result", "Start over"][active]}
              {active === 3 ? <ArrowUp size={16} aria-hidden="true" /> : <ArrowDown size={16} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

const workflows = [
  { id: "morning", label: landingSamples.morning.name },
  { id: "weekly", label: landingSamples.weekly.name },
  { id: "website", label: "Website alert" },
] as const;

export function IntegrationScene() {
  const { sample, sampleId, draft, selectSample } = useLandingSample();
  const sceneRef = useRef<HTMLDivElement>(null);
  // Website alerts are an independent example and never replace a routine draft.
  const [alertFor, setAlertFor] = useState<LandingSampleId | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [selectedSlug, setSelectedSlug] = useState("");
  const visible = usePreviewMotion(sceneRef);
  const [paused, setPaused] = useState(false);
  // A routine picker elsewhere can change the shared sample. Treat a stale
  // website selection as inactive when deriving the current workflow.
  const alert = alertFor === sampleId;
  const workflow = alert ? "website" : sampleId;
  const destination = alert ? "gmail" : deliveryTool(draft.destination);
  const participating = new Set(alert ? [destination] : [...sample.tools, destination]);
  const route = tools.filter(tool => participating.has(tool.slug));
  const selectedTool = (paused ? tools : route).find(tool => tool.slug === selectedSlug) ?? route[0];
  const selected = selectedTool.slug;
  const animated = expanded && visible;
  const running = animated && !paused && route.length > 1;
  const sources = alert ? "Website" : tools.filter(tool => sample.tools.includes(tool.slug)).map(tool => tool.name).join(", ");
  const outputName = destination === "gmail" ? "Gmail" : "Slack";

  const next = route[(route.indexOf(selectedTool) + 1) % route.length].slug;
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) setSelectedSlug(next);
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [running, next]);

  function chooseWorkflow(id: typeof workflows[number]["id"]) {
    setPaused(true);
    if (id === workflow) return;
    setAlertFor(id === "website" ? sampleId : null);
    if (id !== "website") selectSample(id);
    setExpanded(true);
    setSelectedSlug("");
  }

  function selectTool(slug: string) {
    setExpanded(true);
    setSelectedSlug(slug);
    setPaused(true);
  }

  const custom = draft.prompt.trim() !== sample.prompt;
  const result = alert ? "Back in stock · The item is available again."
    : custom ? draft.prompt.trim() || "Add a task in the example to see it here." : sample.resultItems[0].title;

  return (
    <div ref={sceneRef} className={styles.integrationScene} data-integration-scene>
      <div className={styles.workflows} role="group" aria-label="Sample workflows">
        {workflows.map(item => (
          <button key={item.id} type="button" aria-pressed={workflow === item.id}
            onClick={() => chooseWorkflow(item.id)}>{item.label}</button>
        ))}
      </div>
      <div className={styles.network} data-expanded={expanded} data-running={running}
        role="group" aria-label={`Sample workflow from ${sources} to ${outputName}`}>
        <span className={styles.orbitTrack} aria-hidden="true" />
        <svg className={styles.connections} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {tools.map(tool => (
            <line key={tool.slug} data-active={selected === tool.slug} data-participating={participating.has(tool.slug)}
              x1="50" y1="50" x2={tool.x} y2={tool.y} vectorEffect="non-scaling-stroke" />
          ))}
          {alert && <line data-participating="true" x1="50" y1="50" x2="50" y2="28" vectorEffect="non-scaling-stroke" />}
        </svg>
        {alert && <span role="img" aria-label="Website" className={styles.webSource}><Globe2 size={20} aria-hidden="true" /></span>}
        {animated && (
          <div className={styles.signals} key={`${workflow}-${destination}-${selected}`} aria-hidden="true">
            {(alert ? [{ x: 50, y: 28, slug: "website" }, ...route] : route).map(tool => (
              <span key={tool.slug} data-out={tool.slug === destination}
                style={{ "--dx": `${tool.x - 50}%`, "--dy": `${tool.y - 50}%` } as CSSProperties} />
            ))}
          </div>
        )}
        <button type="button" className={styles.cubeButton} onClick={() => setExpanded(value => !value)}
          aria-pressed={expanded} aria-label={expanded ? "Fold tool connections" : "Expand tool connections"}>
          <span className={styles.cube} aria-hidden="true">
            <span className={styles.cubeFront}><BrandMark /></span><span className={styles.cubeTop} /><span className={styles.cubeSide} />
          </span>
        </button>
        {tools.map(tool => (
          <div className={styles.nodeSlot} key={tool.slug} style={{
            "--node-x": `${tool.x}%`, "--node-y": `${tool.y}%`,
          } as CSSProperties}>
            <button type="button" className={styles.toolNode} data-integration-tool={tool.slug}
              data-participating={participating.has(tool.slug)} aria-pressed={selected === tool.slug}
              onFocus={() => setPaused(true)} onMouseEnter={() => setPaused(true)} onClick={() => selectTool(tool.slug)}>
              <IntegrationBrandIcon slug={tool.slug} size={24} /><span>{tool.name}</span>
            </button>
          </div>
        ))}
      </div>
      <div className={styles.sceneCaption}>
        <p aria-live={paused ? "polite" : "off"}><strong>{selectedTool.name}</strong> {selectedTool.detail}</p>
        {!alert && <button type="button" className={styles.playToggle} onClick={() => { setExpanded(true); setPaused(value => !value); }}
          aria-label={paused ? "Resume exploration" : "Pause exploration"}>
          {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
          {paused ? "Resume" : "Pause"}
        </button>}
      </div>
      <div className={styles.output} aria-live="polite">
        <IntegrationBrandIcon slug={destination} size={22} />
        <div key={workflow}>
          <strong>{!alert && custom ? "Sample request" : "Sample result"} · {outputName}</strong>
          <p>{result}</p>
        </div>
      </div>
    </div>
  );
}
