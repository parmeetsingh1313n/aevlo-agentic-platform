"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ArrowUpRight, Check, ChevronRight, Clock3, FileText, Layers, Mail, MessageSquare } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import styles from "./landing-interactions.module.css";

const tools = [
  { slug: "gmail", name: "Gmail", x: 16, y: 25, detail: "Bring relevant email into your agent's work." },
  { slug: "slack", name: "Slack", x: 50, y: 12, detail: "Gather team updates and send a reviewed summary." },
  { slug: "googlecalendar", name: "Calendar", x: 84, y: 25, detail: "Give your agent the context of your day." },
  { slug: "notion", name: "Notion", x: 90, y: 62, detail: "Keep useful notes in the workspace you already use." },
  { slug: "github", name: "GitHub", x: 68, y: 88, detail: "Include development activity in recurring work." },
  { slug: "googledocs", name: "Google Docs", x: 32, y: 88, detail: "Work with the documents behind your tasks." },
  { slug: "reddit", name: "Reddit", x: 10, y: 62, detail: "Bring relevant community discussions into a brief." },
];

const steps = [
  { title: "Give your agent a direction.", short: "Start with a task", body: "A morning brief. A weekly recap. The work you keep coming back to. Describe what you need, then choose the tools that give your agent context." },
  { title: "Turn the repeat work into a routine.", short: "Review the routine", body: "Answer the missing details. Review the instructions, tools and timing together. Save a plan you understand, then choose when to activate it." },
  { title: "Come back to a clear outcome.", short: "See what happened", body: "Your agent's work has a place to land. Inspect each run in History, read its result, and spot anything that still needs your attention." },
];

function subscribeScene(callback: () => void) {
  const desktop = window.matchMedia("(min-width: 960px)");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  desktop.addEventListener("change", callback);
  motion.addEventListener("change", callback);
  return () => { desktop.removeEventListener("change", callback); motion.removeEventListener("change", callback); };
}
function sceneSnapshot() {
  return window.matchMedia("(min-width: 960px)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function PlatformStory() {
  const enhanced = useSyncExternalStore(subscribeScene, sceneSnapshot, () => false);
  const [active, setActive] = useState(0);
  const section = useRef<HTMLElement>(null);
  const panelRefs = useRef<(HTMLElement | null)[]>([]);
  const geometry = useRef({ top: 0, travel: 1 });

  useEffect(() => {
    const element = section.current;
    if (!enhanced || !element) return;
    let frame: number | null = null;
    let visible = false;
    const measure = () => {
      geometry.current = { top: element.getBoundingClientRect().top + window.scrollY, travel: Math.max(1, element.offsetHeight - window.innerHeight) };
    };
    const update = () => {
      frame = null;
      const { top, travel } = geometry.current;
      const progress = Math.max(0, Math.min(1, (window.scrollY - top) / travel));
      panelRefs.current.forEach((panel, index) => {
        const y = Math.max(0, Math.min(105, (index - progress * (steps.length - 1)) * 105));
        panel?.style.setProperty("--panel-y", `${y.toFixed(2)}%`);
      });
      setActive(Math.round(progress * (steps.length - 1)));
    };
    const queue = () => { if (visible && frame === null) frame = requestAnimationFrame(update); };
    const resize = () => { measure(); queue(); };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) { measure(); queue(); } }, { threshold: 0 });
    measure();
    observer.observe(element);
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", resize);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [enhanced]);

  function goToStep(index: number) {
    if (enhanced) {
      const { top, travel } = geometry.current;
      window.scrollTo({ top: top + travel * index / (steps.length - 1), behavior: "smooth" });
    } else document.getElementById(`aevlo-step-${index}`)?.scrollIntoView({ behavior: "auto", block: "start" });
  }

  return (
    <section ref={section} id="how-it-works" className={styles.story} data-enhanced={enhanced} aria-label="How Aevlo works">
      <div className={styles.storyInner}>
        <nav className={styles.storyNav} aria-label="Explore the workflow">
          {steps.map((step, index) => <button key={step.short} type="button" onClick={() => goToStep(index)} aria-current={active === index && enhanced ? "step" : undefined}><span aria-hidden="true" />{step.short}<ChevronRight size={15} aria-hidden="true" /></button>)}
          <p>A task.<br />A thoughtful routine.<br />Room to move on.</p>
        </nav>
        <div className={styles.panels}>
          {steps.map((step, index) => <article key={step.short} ref={element => { panelRefs.current[index] = element; }} id={`aevlo-step-${index}`} className={styles.panel} style={{ "--panel-y": `${index ? 105 : 0}%`, zIndex: index + 1 } as CSSProperties} aria-hidden={enhanced && index !== active}>
            <div className={styles.panelCopy}><h2>{step.title}</h2><p>{step.body}</p><span className={styles.panelCount}>{index + 1} / {steps.length}</span></div>
            <div className={styles.panelVisual}>
              {index === 0 ? <TaskVisual /> : index === 1 ? <RoutineVisual /> : <HistoryVisual />}
            </div>
          </article>)}
        </div>
      </div>
    </section>
  );
}

function TaskVisual() {
  return <div className={styles.appPreview}>
    <div className={styles.appBar}><BrandMark /><span>Morning agent</span><span>Sample workspace</span></div>
    <div className={styles.chatBody}>
      <div className={styles.userPrompt}>Help me start each day with what matters.</div>
      <div className={styles.agentReply}><BrandMark /><p>I can bring your calendar and team updates into one morning brief. Where would you like it delivered?</p></div>
      <div className={styles.choiceRow}><span><MessageSquare size={13} /> Slack</span><span><Mail size={13} /> Gmail</span></div>
      <div className={styles.connectedRow}><span>Context for this task</span><div>{tools.slice(0, 3).map(tool => <IntegrationBrandIcon key={tool.slug} slug={tool.slug} size={22} />)}</div></div>
    </div>
    <div className={styles.mockComposer}><span>Give your agent the next detail…</span><ArrowUpRight size={17} aria-hidden="true" /></div>
  </div>;
}

function RoutineVisual() {
  return <div className={styles.appPreview}>
    <div className={styles.appBar}><Layers size={17} /><span>Morning brief</span></div>
    <div className={styles.routineBody}>
      <div className={styles.schedule}><Clock3 size={18} /><div><strong>Weekdays at 09:00</strong><span>Asia/Kolkata</span></div><span className={styles.inactive}>Inactive</span></div>
      <ol className={styles.steps}><li><span>1</span><div><strong>Gather the context</strong><p>Calendar events and relevant Slack updates</p></div></li><li><span>2</span><div><strong>Prepare the morning brief</strong><p>Priorities, upcoming meetings and loose ends</p></div></li><li><span>3</span><div><strong>Deliver the summary</strong><p>Send the brief to the selected Slack destination</p></div></li></ol>
      <p className={styles.reviewNote}><Check size={14} /> Instructions reviewed. Activation is your next choice.</p>
    </div>
  </div>;
}

function HistoryVisual() {
  return <div className={styles.appPreview}>
    <div className={styles.appBar}><FileText size={17} /><span>Run history</span><span>Sample results</span></div>
    <div className={styles.historyRows}>
      <div><span className={styles.done}><Check size={13} /> Completed</span><time>09:02</time></div>
      <h3>Your morning, in perspective.</h3>
      <p>Design review at 10:30.<br />Two team updates to catch up on.<br />A project note ready for your attention.</p>
      <div className={styles.historyReceipt}><span>Morning brief</span><span>View sample receipt <ArrowUpRight size={13} /></span></div>
      <div className={styles.blockedRow}><span>Weekly recap</span><span>Blocked · connection needs attention</span></div>
      <p className={styles.sampleLabel}>Illustrative data. No tools have been run.</p>
    </div>
  </div>;
}

export function IntegrationScene() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState(0);
  const [visible, setVisible] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const running = expanded && visible && pageVisible && !reducedMotion;
  useEffect(() => {
    const element = sceneRef.current;
    if (!element) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updateMotion = () => setReducedMotion(media.matches);
    const updateVisibility = () => setPageVisible(!document.hidden);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0 });
    updateMotion();
    updateVisibility();
    observer.observe(element);
    media.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => { observer.disconnect(); media.removeEventListener("change", updateMotion); document.removeEventListener("visibilitychange", updateVisibility); };
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setSelected(index => (index + 1) % tools.length);
    }, 4200);
    return () => window.clearInterval(timer);
  }, [running]);
  return <div ref={sceneRef} className={styles.integrationScene}>
    <div className={styles.network} data-expanded={expanded} data-running={running}>
      <span className={styles.orbitTrack} aria-hidden="true"><span /></span>
      <span className={`${styles.orbitTrack} ${styles.orbitInner}`} aria-hidden="true"><span /></span>
      <svg className={styles.connections} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{tools.map((tool, index) => <line key={tool.slug} data-active={selected === index} x1="50" y1="50" x2={tool.x} y2={tool.y} />)}</svg>
      <button type="button" className={styles.cubeButton} onClick={() => setExpanded(value => !value)} aria-pressed={expanded} aria-label={expanded ? "Fold tool connections" : "Expand tool connections"}>
        <span className={styles.cube} aria-hidden="true"><span className={styles.cubeFront}><BrandMark /></span><span className={styles.cubeTop} /><span className={styles.cubeSide} /></span>
      </button>
      {tools.map((tool, index) => <button key={tool.slug} type="button" className={styles.toolNode} aria-pressed={selected === index} onClick={() => { setExpanded(true); setSelected(index); }} style={{ "--node-x": `${tool.x}%`, "--node-y": `${tool.y}%`, "--fold-x": `${50 + (tool.x - 50) * .76}%`, "--fold-y": `${50 + (tool.y - 50) * .76}%` } as CSSProperties}>
        <IntegrationBrandIcon slug={tool.slug} size={25} /><span>{tool.name}</span>
      </button>)}
    </div>
    <div className={styles.sceneCaption}><p><strong>{tools[selected].name}</strong><br />{tools[selected].detail}</p></div>
    <p className={styles.connectionNote}>Explore the connection map. Connect your accounts in the workspace.</p>
  </div>;
}
