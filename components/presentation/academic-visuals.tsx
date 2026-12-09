"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight, Bot, CalendarDays, Check, CheckCheck, ChevronRight, Cloud, Database, FileText, FlaskConical, Globe2, History, KeyRound, Laptop, LockKeyhole, MessageSquare, Search, ShieldCheck, Sparkles, Workflow } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { PlatformVisual } from "./platform-visuals";
import styles from "./academic-visuals.module.css";

type Item = { title: string; text: string };
function Label({ children, warm = false }: { children: ReactNode; warm?: boolean }) { return <span className={styles.label} data-warm={warm}>{children}</span>; }
function Numbered({ items }: { items: Item[] }) { return <div className={styles.numbered}>{items.map((item, index) => <div key={item.title}><span>{String(index + 1).padStart(2, "0")}</span><h3>{item.title}</h3><p>{item.text}</p></div>)}</div>; }
function Process({ items, note }: { items: Item[]; note?: string }) {
  const [selected, setSelected] = useState(0);
  return <div className={styles.process}><div className={styles.processSteps}>{items.map((item, index) => <button key={item.title} aria-pressed={selected === index} onClick={() => setSelected(index)}><span>{String(index + 1).padStart(2, "0")}{index < items.length - 1 && <ArrowRight size={16} />}</span><strong>{item.title}</strong><p>{item.text}</p></button>)}</div><div className={styles.processFocus} aria-live="polite"><Check size={15} /><span>Explore step {selected + 1}: <strong>{items[selected].title}</strong>{note ? ` · ${note}` : ""}</span></div></div>;
}
function Cover() { return <div className={styles.cover}><div className={styles.coverBrand}><BrandMark /><span>Aevlo<span>.</span></span></div><div className={styles.coverRule} /><span className={styles.kicker}>AI AGENTIC PLATFORM</span><p className={styles.coverPurpose}>Personal agents.<br />Connected capabilities.<br /><span>Visible outcomes.</span></p><div className={styles.coverTags}><Label>Browser workspace</Label><Label>Recurring tasks</Label><Label>Human control</Label></div></div>; }
function Introduction() {
  const [selected, setSelected] = useState(0);
  const areas = [{ icon: Bot, title: "Agent workspace", text: "A saved purpose, persistent conversation and owner-scoped configuration." }, { icon: Globe2, title: "Connected execution", text: "Authorized service tools and a chosen local or cloud browser." }, { icon: CalendarDays, title: "Repeatable work", text: "Reviewed routines, scheduled occurrences and inspectable results." }];
  return <div className={styles.introduction}><div className={styles.introHeading}><BrandMark /><strong>One workspace for purposeful AI work</strong></div><div className={styles.introTopics}>{areas.map((area, index) => <button key={area.title} onClick={() => setSelected(index)} aria-pressed={selected === index}><area.icon size={23} /><span>{area.title}</span><ChevronRight size={17} /></button>)}</div><div className={styles.topicDetail} aria-live="polite"><span className={styles.kicker}>PROJECT SCOPE</span><p>{areas[selected].text}</p></div></div>;
}
function Objectives() {
  const [selected, setSelected] = useState(0);
  const items = [{ title: "Persistent workspace", text: "Create owner-scoped agents with saved instructions and conversations." }, { title: "Controlled execution", text: "Integrate authorized services and local / cloud browser workflows." }, { title: "Recurring automation", text: "Review, save, activate and inspect routine occurrences." }, { title: "Reliable interaction", text: "Expose questions, human handoffs, cancellation and verified outcomes." }];
  return <div className={styles.objectives}>{items.map((item, index) => <button key={item.title} aria-pressed={selected === index} onClick={() => setSelected(index)}><span className={styles.objectiveNumber}>{String(index + 1).padStart(2, "0")} {selected === index && <Check size={16} />}</span><h3>{item.title}</h3><p>{item.text}</p></button>)}</div>;
}
function Literature() {
  const [selected, setSelected] = useState(0);
  const rows = [
    { source: "ReAct [1]", type: "Reasoning + acting", contribution: "Interleaves reasoning traces with environment actions.", scope: "A reasoning / action method; Aevlo also requires product state and user controls." },
    { source: "Toolformer [2]", type: "Tool-use learning", contribution: "Studies self-supervised learning of API-call use.", scope: "A training approach; Aevlo integrates existing models and authorized APIs." },
    { source: "WebArena [3]", type: "Browser benchmark", contribution: "Evaluates agents on realistic, reproducible web tasks.", scope: "A benchmark environment; no WebArena score is claimed for this project." },
    { source: "AutoGen [4]", type: "Multi-agent framework", contribution: "Supports applications through configurable agent conversations.", scope: "A framework; the comparison here concerns design scope, not superiority." },
  ];
  return <div className={styles.literature}><div className={styles.tableHead}><span>Research / system</span><span>Contribution</span><span>Scope</span></div>{rows.map((row, index) => <button className={styles.literatureRow} key={row.source} onClick={() => setSelected(index)} aria-pressed={selected === index}><div><strong>{row.source}</strong><span>{row.type}</span></div><p>{row.contribution}</p><p>{row.scope}</p></button>)}<div className={styles.tableNote} aria-live="polite"><FileText size={14} /><span>Selected reading: {rows[selected].source}. Numbered citations map to the reference slides.</span></div></div>;
}
function Gap() {
  const rows = [["Reasoning & tool use", "A practical assignment", "Saved agent purpose and guided clarification"], ["Environment interaction", "Permission and human input", "Readiness checks, secure login and takeover"], ["Repeated execution", "Durable operational state", "Reviewed schedules, occurrence records and receipts"]];
  return <div className={styles.gap}><div className={styles.tableHead}><span>Research foundation</span><span>Application need</span><span>Aevlo design response</span></div>{rows.map(([foundation, need, response]) => <div className={styles.gapRow} key={foundation}><strong>{foundation}</strong><p>{need}</p><span><ArrowRight size={15} />{response}</span></div>)}<p className={styles.tableNote}>The project addresses application integration and control; it does not introduce a new foundation model.</p></div>;
}
function Solution() { return <div className={styles.solution}><div className={styles.solutionCore}><BrandMark /><div><span className={styles.kicker}>PROPOSED & IMPLEMENTED SYSTEM</span><h3>Aevlo workspace</h3></div></div><div className={styles.solutionFlow}>{[{ icon: MessageSquare, title: "Describe the outcome", text: "Saved instructions and focused questions shape the request." }, { icon: Workflow, title: "Use the capabilities", text: "Verified service access and a chosen browser support execution." }, { icon: CheckCheck, title: "Review and repeat", text: "Results return to chat; reviewed routines support future work." }].map((item, index) => <div key={item.title}><span>{index + 1}</span><item.icon size={20} /><div><h3>{item.title}</h3><p>{item.text}</p></div></div>)}</div><Label>Human choices remain part of the workflow</Label></div>; }
function Dataset() {
  return <div className={styles.dataGrid}><section><div className={styles.sectionLabel}><Database size={21} /><span>Operational data</span></div><h3>Application records</h3><div className={styles.dataRows}><div><strong>Identity & agents</strong><span>Users, ownership, instructions, saved configuration</span></div><div><strong>Work & outcomes</strong><span>Conversation turns, routines, occurrences, run receipts</span></div><div><strong>Access & browser state</strong><span>Toolkit settings, private profiles, encrypted cookie snapshots</span></div></div></section><section><div className={styles.sectionLabel}><FlaskConical size={21} /><span>Evaluation fixtures</span></div><h3>Controlled test inputs</h3><p>Authored requests, mocked provider replies, persistence fixtures and browser UI scenarios exercise defined contracts.</p><div className={styles.dataNotice}><ShieldCheck size={18} /><span>These are operational records and test fixtures, not a machine-learning training corpus.</span></div></section></div>;
}
function AgentWorkspace() {
  const [tab, setTab] = useState(0);
  const entries = [{ name: "General", icon: Bot, title: "Purpose & saved guidance", text: "Name, avatar and instructions; explicit Save, draft protection and concurrent-edit recovery." }, { name: "Chat", icon: MessageSquare, title: "Guided conversation", text: "Conversation starters, answers, focused questions, tool suggestions, routine drafts and Stop controls." }, { name: "Tools", icon: Workflow, title: "Seven supported integrations", text: "Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit through Composio." }, { name: "Schedule", icon: CalendarDays, title: "Reviewed recurring work", text: "Create / Update, activation, schedule edits, delete and confirmed Run now." }, { name: "History", icon: History, title: "Inspectable outcomes", text: "Search manual and scheduled runs; submitted conversations restore within three-day bounds." }];
  const current = entries[tab];
  return <div className={styles.agentWorkspace}><div className={styles.agentToolbar}><div className={styles.agentIdentity}><Bot size={25} /><div><strong>Research assistant</strong><span>Google / GitHub OAuth · Owner-scoped workspace</span></div></div><Label>Saved agent</Label></div><div className={styles.workspaceTabs}>{entries.map((entry, index) => <button key={entry.name} onClick={() => setTab(index)} aria-pressed={tab === index}><entry.icon size={16} />{entry.name}</button>)}</div><div className={styles.workspaceDetail} aria-live="polite"><current.icon size={29} /><div><h3>{current.title}</h3><p>{current.text}</p></div><ArrowRight size={23} /></div></div>;
}
function BrowserSystem() {
  const [mode, setMode] = useState(2);
  const modes = [{ name: "Act automatically", icon: Sparkles, title: "Agent-led execution choice", text: "Suitable ready tools or a saved browser method can resolve execution. Ask among three choices if no route resolves." }, { name: "Local Playwright", icon: Laptop, title: "Browser on the app host", text: "Local Chromium runs on the computer hosting the app, with local takeover." }, { name: "Cloud Steel", icon: Cloud, title: "Remote browser infrastructure", text: "Steel hosts the browser; Aevlo controls it with Playwright over CDP." }];
  const current = modes[mode];
  return <div className={styles.browser}><div className={styles.browserChoice}>{modes.map((item, index) => <button key={item.name} onClick={() => setMode(index)} aria-pressed={mode === index}><item.icon size={18} />{item.name}</button>)}</div><div className={styles.browserPlace} aria-live="polite"><current.icon size={31} /><div><h3>{current.title}</h3><p>{current.text}</p></div></div><div className={styles.browserLayers}><div><LockKeyhole size={18} /><strong>Private profile</strong><span>Per agent and provider; session-state reuse</span></div><div><KeyRound size={18} /><strong>Human sign-in</strong><span>Secure credentials, supported image CAPTCHA, takeover for OTP / other verification</span></div><div><CheckCheck size={18} /><strong>Visible execution</strong><span>Status, navigation, reconnect, stop and verified browser receipts</span></div></div></div>;
}
function RoutineSystem() { return <Process items={[{ title: "Draft", text: "Review the goal, instructions, tools and browser settings." }, { title: "Save", text: "Create / Update deliberately. Browser routines save inactive." }, { title: "Schedule", text: "Choose local time, timezone and recurrence; activate future runs." }, { title: "Execute", text: "Inngest discovers due work; Run now confirms one occurrence." }, { title: "Inspect", text: "Terminal results and verified receipts return to chat and history." }]} note="Run now does not change timing or activation." />; }
function Reliability() {
  const [selected, setSelected] = useState(0);
  const rows = [{ title: "Before action", text: "Owner checks, saved task intent, authorized account readiness and occurrence reservation." }, { title: "During action", text: "Task fences, claim-before-action, cancellation and browser session cleanup." }, { title: "After action", text: "Verified receipts, terminal run records and deliberate checks before repeating uncertain actions." }];
  return <div className={styles.reliability}><div className={styles.reliabilityHeader}><ShieldCheck size={32} /><strong>Boundaries for controlled execution</strong></div>{rows.map((row, index) => <button key={row.title} aria-expanded={selected === index} onClick={() => setSelected(index)}><span>{String(index + 1).padStart(2, "0")}</span><div><h3>{row.title}</h3>{selected === index && <p>{row.text}</p>}</div><ChevronRight size={17} /></button>)}<div className={styles.reliabilityNote}><Search size={16} /><span>External uncertainty requires checking the service before a new deliberate action.</span></div></div>;
}
function Evaluation() {
  return <div className={styles.evaluation}><Numbered items={[{ title: "Unit contracts", text: "Intent, routine validation, schedules, login rules, retries and receipt semantics." }, { title: "Integration checks", text: "API ownership, persistence, run occurrence lifecycle and provider boundaries." }, { title: "UI & interaction", text: "Questions, execution choices, browser panels, routine controls and presentation navigation." }]} /><div className={styles.evaluationBoundary}><FlaskConical size={18} /><span>Broad live service delivery, current browser outcomes and production scheduling require separate validation. No benchmark score is reported.</span></div></div>;
}
function Results() {
  return <div className={styles.results}><div className={styles.resultMetrics}><div><strong>234</strong><span>Selected contract tests</span></div><div><strong>233</strong><span>Passed</span></div><div><strong>1</strong><span>Failed, 0 skipped</span></div></div><div className={styles.resultsOutcomes}>{[{ icon: Bot, title: "Persistent product flow", text: "Owner-scoped agents, explicit settings saves, guided chat and connected-account controls." }, { icon: Globe2, title: "Browser & routine system", text: "Local / Steel execution, secure handoffs, saved schedules and manual / scheduled run history." }, { icon: CheckCheck, title: "Observable execution", text: "Run records, browser receipts, cancellation and uncertain-action recovery paths." }].map((result) => <div key={result.title}><result.icon size={25} /><h3>{result.title}</h3><p>{result.text}</p></div>)}</div><div className={styles.resultNote}><Label>Implemented capabilities</Label><span>14-file selected run. One planning-only dispatch fixture remains unresolved. Live task metrics and production deployment remain pending.</span></div></div>;
}
function Comparison() {
  const rows = [["Primary scope", "Reasoning / learned tool use", "Browser-task evaluation", "Multi-agent conversations", "Personal agent workspace"], ["Role in this work", "Conceptual foundations", "Evaluation reference", "Framework reference", "Implemented application"], ["Project focus", "Model / method behavior", "Reproducible web tasks", "Agent collaboration", "Access, browser, routines, history"]];
  return <div className={styles.comparison}><div className={styles.compareHead}><span>Dimension</span><strong>ReAct / Toolformer</strong><strong>WebArena</strong><strong>AutoGen</strong><strong>Aevlo</strong></div>{rows.map((row) => <div className={styles.compareRow} key={row[0]}>{row.map((entry, index) => index === 0 ? <strong key={entry}>{entry}</strong> : <span key={entry}>{entry}</span>)}</div>)}<p className={styles.tableNote}>Qualitative scope comparison only. Different research methods, benchmarks and applications do not establish a performance ranking.</p></div>;
}
function Conclusion() { return <div className={styles.conclusion}><section><div className={styles.sectionLabel}><CheckCheck size={23} /><span>Project contribution</span></div><h3>From requests to controlled work</h3><p>Aevlo integrates persistent agents, authorized capabilities, browser execution and reviewed recurring workflows into a coherent application.</p></section><section><div className={styles.sectionLabel}><ArrowRight size={23} /><span>Future work</span></div><h3>Validation and deployment</h3><ul><li>Production Inngest registration and compatible hosting</li><li>Broader live provider and browser workflow verification</li><li>Paired local runner, marketplace and page monitoring</li></ul></section></div>; }

export function AcademicVisual({ kind }: { kind: string }) {
  let content: ReactNode;
  switch (kind) {
    case "cover": content = <Cover />; break;
    case "introduction": content = <Introduction />; break;
    case "problem": content = <Numbered items={[{ title: "Scattered context", text: "Useful work spans conversations, inboxes, documents and websites." }, { title: "Unclear execution", text: "Text responses alone do not expose access, action state or human handoffs." }, { title: "Fragile repetition", text: "Recurring tasks need reviewed schedules, saved state and visible outcomes." }]} />; break;
    case "objectives": content = <Objectives />; break;
    case "literature": content = <Literature />; break;
    case "gap": content = <Gap />; break;
    case "solution": content = <Solution />; break;
    case "dataset": content = <Dataset />; break;
    case "methodology": content = <Process items={[{ title: "Define", text: "Map user tasks, permissions and interaction boundaries." }, { title: "Model", text: "Design owner-scoped records and execution state." }, { title: "Integrate", text: "Connect model, tool, browser and workflow providers." }, { title: "Implement", text: "Build persistent UI and controlled action paths." }, { title: "Verify", text: "Check contracts, persistence and user flows; document limits." }]} />; break;
    case "architecture": content = <PlatformVisual kind="architecture" />; break;
    case "agent-workspace": content = <AgentWorkspace />; break;
    case "browser-system": content = <BrowserSystem />; break;
    case "routine-system": content = <RoutineSystem />; break;
    case "reliability": content = <Reliability />; break;
    case "evaluation": content = <Evaluation />; break;
    case "results": content = <Results />; break;
    case "comparison": content = <Comparison />; break;
    case "conclusion": content = <Conclusion />; break;
    case "references-1": case "references-2": content = <div className={styles.referenceFallback}><FileText size={28} /><p>Numbered references and source links are provided in the slide’s reference list.</p></div>; break;
    default: content = <Introduction />;
  }
  return <div className={styles.visual} data-academic-visual={kind}>{content}</div>;
}
