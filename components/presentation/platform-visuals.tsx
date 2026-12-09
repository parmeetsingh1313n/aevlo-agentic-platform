"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight, Bot, CalendarDays, Check, CheckCheck, ChevronRight, Cloud, FileText, Globe2, History, KeyRound, Laptop, LockKeyhole, Mail, MousePointer2, Play, Plus, Save, Search, ShieldCheck, Sparkles, Square, Workflow } from "lucide-react";
import { BrandMark } from "@/components/brand";
import styles from "./platform-visuals.module.css";

function Badge({ children, warm = false }: { children: ReactNode; warm?: boolean }) {
  return <span className={styles.badge} data-warm={warm}>{children}</span>;
}
function Panel({ title, label = "Illustrative view", children, footer }: { title: string; label?: string; children: ReactNode; footer?: ReactNode }) {
  return <div className={styles.panel}><div className={styles.panelHeader}><span className={styles.windowDots} aria-hidden="true"><i /><i /><i /></span><strong>{title}</strong><span>{label}</span></div><div className={styles.panelBody}>{children}</div>{footer && <div className={styles.panelFooter}>{footer}</div>}</div>;
}
function Fact({ number, title, children }: { number: string; title: string; children: ReactNode }) {
  return <div className={styles.fact}><span className={styles.number}>{number}</span><h3>{title}</h3><p>{children}</p></div>;
}
function Steps({ items }: { items: { title: string; text: string }[] }) {
  return <div className={styles.steps}>{items.map((item, index) => <div className={styles.step} key={item.title}><span>{String(index + 1).padStart(2, "0")}</span><div><strong>{item.title}</strong><p>{item.text}</p></div>{index < items.length - 1 && <ChevronRight className={styles.stepArrow} size={16} />}</div>)}</div>;
}
function Workspace({ cover = false }: { cover?: boolean }) {
  const [tab, setTab] = useState("Chat");
  return <Panel title="Aevlo workspace" label="Product illustration" footer={<><ShieldCheck size={14} /> Owner-scoped agents · Light & dark themes</>}><div className={styles.workspace} data-cover={cover}><aside className={styles.sidebar}><div className={styles.miniBrand}><BrandMark /><span>aevlo.</span></div><span className={styles.tinyLabel}>YOUR AGENTS</span><div className={styles.sidebarAgent}><Bot size={16} /><span>Research assistant</span></div><div className={styles.sidebarOther}><Mail size={15} /> Inbox assistant</div><div className={styles.sidebarOther}><CalendarDays size={15} /> Meeting organiser</div><div className={styles.sidebarNew}><Plus size={14} /> Create agent</div></aside><div className={styles.workspaceMain}><div className={styles.agentHeading}><div className={styles.avatar}><Bot size={22} /></div><div><strong>Research assistant</strong><span>A dedicated purpose. A saved workspace.</span></div></div><div className={styles.tabs}>{["Chat", "General", "Tools", "Schedule", "History"].map((name) => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div><div className={styles.workspaceContent} aria-live="polite">{tab === "Chat" ? <><div className={styles.request}>Prepare a concise project brief.</div><div className={styles.answer}><Sparkles size={16} /><div><strong>Let’s define the outcome.</strong><p>I can collect the context, ask for missing details and return a structured summary.</p></div></div><div className={styles.composer}><span>Ask your agent…</span><ArrowRight size={16} /></div></> : tab === "General" ? <><span className={styles.fieldLabel}>Saved instructions</span><div className={styles.instructions}>Prepare concise research briefs. Ask for missing context and distinguish facts from assumptions.</div><div className={styles.receiptLine}><Save size={15} /><span>Review drafts before explicitly saving.</span></div></> : tab === "Tools" ? <><div className={styles.row}><FileText size={17} /><strong>Notion</strong><Badge>Connected</Badge></div><div className={styles.row}><Mail size={17} /><strong>Gmail</strong><Badge warm>Authorization needed</Badge></div><p className={styles.muted}>Select capabilities, then verify account access.</p></> : tab === "Schedule" ? <><div className={styles.row}><CalendarDays size={17} /><strong>Weekly project brief</strong><Badge>Inactive</Badge></div><p className={styles.muted}>Review the goal, local time and tools before activation.</p><div className={styles.smallActions}><span>Review</span><span>Run now</span></div></> : <><div className={styles.row}><History size={17} /><strong>Recent runs</strong></div><p className={styles.muted}>Search outcomes and inspect manual or scheduled run details.</p><div className={styles.receiptLine}><CheckCheck size={15} /><span>Results return to chat and history.</span></div></>}</div></div></div></Panel>;
}
function Architecture() {
  const stages = [
    ["Workspace", "Sign in · save an agent · submit a task", "Next.js 16 · React 19 · TypeScript", "Tailwind 4 · shadcn / Base UI"],
    ["Orchestration", "Owner checks · saved context · clarification", "NextAuth · OpenAI Agents SDK", "gpt-6.1-sol (default)"],
    ["Execution", "Enabled apps or a chosen browser", "Composio · Playwright", "Local app host / Cloud Steel + CDP"],
    ["Recurring work", "Review · save · activate · discover due runs", "Inngest · Drizzle ORM", "PostgreSQL / Neon"],
    ["Results", "Verify output · save receipts · restore history", "PostgreSQL · Drizzle ORM", "Chat + searchable run history"],
  ];
  return <div className={styles.architecture}><div className={styles.architectureStages}>{stages.map(([title, detail, tech, more], index) => <div key={title} className={styles.archStage}><div className={styles.archTop}><span>{String(index + 1).padStart(2, "0")}</span>{index < stages.length - 1 && <ArrowRight size={17} />}</div><h3>{title}</h3><p>{detail}</p><div className={styles.tech}><strong>{tech}</strong><span>{more}</span></div></div>)}</div><div className={styles.architectureNote}><Workflow size={15} /><span>Immediate tasks go from execution to results. Reviewed, active routines use the recurring branch.</span></div></div>;
}
function AgentConfig() {
  const [saved, setSaved] = useState(false);
  return <Panel title="Agent configuration" label="Local simulation" footer={<><Save size={14} /> General settings persist after an explicit Save.</>}><div className={styles.configHead}><div className={styles.avatar}><Bot size={29} /></div><div><span className={styles.tinyLabel}>NAME & IDENTITY</span><h3>Research assistant</h3></div><Badge>{saved ? "Saved" : "Draft"}</Badge></div><label className={styles.fieldLabel}>Instructions</label><div className={styles.instructions}>Research the task carefully. Keep the brief concise, distinguish facts from assumptions and ask for missing context.</div><div className={styles.configFoot}><span><ShieldCheck size={15} /> Draft protection & conflict recovery</span><button className={styles.action} onClick={() => setSaved((value) => !value)}>{saved ? <Check size={15} /> : <Save size={15} />}{saved ? "Saved locally" : "Try Save"}</button></div></Panel>;
}
function Conversation() {
  const [answer, setAnswer] = useState("");
  return <Panel title="A conversation that moves the work forward" label="Local simulation" footer={<><History size={14} /> Submitted turns restore within three-day retention limits.</>}><div className={styles.request}>Summarise the updates and prepare a brief.</div><div className={styles.answer}><Sparkles size={17} /><div><strong>Which time range should I use?</strong><p>Choose the detail that changes the result.</p></div></div><div className={styles.questionOptions}>{["Today", "This week", "This month"].map((value) => <button key={value} aria-pressed={answer === value} onClick={() => setAnswer(value)}>{value}{answer === value && <Check size={14} />}</button>)}</div><div className={styles.structured} aria-live="polite"><span className={styles.tinyLabel}>{answer ? `SELECTED · ${answer.toUpperCase()}` : "STRUCTURED RESPONSES"}</span><div><FileText size={16} /><span>Answers, focused questions, tool suggestions and routine drafts</span></div></div><div className={styles.smallActions}><span><Square size={11} /> Stop</span><span>Stop and send</span><span>Recover from errors</span></div></Panel>;
}
function Execution() {
  const [chosen, setChosen] = useState(0);
  const methods = [
    { icon: Sparkles, title: "Act automatically", place: "Agent-led choice", text: "Let the agent choose available capabilities for the task.", detail: "Uses the task context and enabled tools." },
    { icon: Laptop, title: "Local Playwright", place: "Computer hosting the app", text: "Run the browser on the app host with local takeover.", detail: "A private local Chromium profile." },
    { icon: Cloud, title: "Cloud Steel", place: "Remote browser", text: "Work in a cloud browser with a live view and takeover.", detail: "App-controlled Playwright over CDP." },
  ];
  return <div><div className={styles.methodGrid}>{methods.map((method, index) => <button className={styles.method} key={method.title} onClick={() => setChosen(index)} aria-pressed={chosen === index}><div className={styles.methodTop}><method.icon size={27} /><span>{chosen === index ? <Check size={17} /> : String(index + 1).padStart(2, "0")}</span></div><h3>{method.title}</h3><span className={styles.place}>{method.place}</span><p>{method.text}</p></button>)}</div><p className={styles.selection} aria-live="polite"><MousePointer2 size={14} /> Example selection: {methods[chosen].detail}</p></div>;
}
function Integrations() {
  const apps = [["G", "Gmail", "Email"], ["S", "Slack", "Team messages"], ["31", "Google Calendar", "Events"], ["N", "Notion", "Knowledge"], ["GH", "GitHub", "Repositories"], ["D", "Google Docs", "Documents"], ["R", "Reddit", "Community"]];
  return <div className={styles.appCatalog}>{apps.map(([mark, title, use]) => <div className={styles.app} key={title}><span className={styles.appMark}>{mark}</span><div><h3>{title}</h3><p>{use}</p></div><Check size={15} /></div>)}<div className={styles.catalogNote}><Workflow size={24} /><strong>Composio</strong><span>Authorized service actions</span></div></div>;
}
function Authorization() {
  const [stage, setStage] = useState(0);
  const labels = ["Select toolkit", "Authorize account", "Verify readiness"];
  return <Panel title="From selected to ready" label="Local simulation" footer={<><ShieldCheck size={14} /> A complete waiting task continues once after every required app is ready.</>}><div className={styles.authApp}><span className={styles.appMark}>G</span><div><h3>Gmail</h3><p>Preference and account access are separate.</p></div></div><div className={styles.authStages}>{labels.map((label, index) => <button key={label} onClick={() => setStage(index)} aria-pressed={stage === index}><span>{index <= stage ? <Check size={15} /> : index + 1}</span><strong>{label}</strong></button>)}</div><div className={styles.authDetail} aria-live="polite"><Badge warm={stage < 2}>{["Enabled", "Authorization pending", "Verified ready"][stage]}</Badge><p>{["The agent is allowed to request Gmail capabilities. Account consent is still required.", "Consent grants access; returning from the provider alone does not prove readiness.", "The provider confirms usable access. Refresh status or deliberately disconnect the account when needed."][stage]}</p></div></Panel>;
}
function Browser() {
  const [provider, setProvider] = useState("Cloud Steel");
  return <Panel title="Agent browser" label="Product illustration" footer={<><LockKeyhole size={14} /> Private profile · Reconnect · Stop · Reset profile</>}><div className={styles.browserToolbar}><div className={styles.browserProviders}>{["Cloud Steel", "Local Playwright"].map((name) => <button key={name} aria-pressed={provider === name} onClick={() => setProvider(name)}>{name}</button>)}</div><Badge>Ready</Badge></div><div className={styles.address}><LockKeyhole size={13} /><span>example.com / workspace</span><ArrowRight size={14} /></div><div className={styles.browserPage}><div className={styles.browserPageHeader}><Globe2 size={27} /><span>Website workspace</span></div><div className={styles.browserPageRows}><i /><i /><i /></div><div className={styles.browserPageFooter}><span>{provider === "Cloud Steel" ? "Remote live view" : "Local browser preview"}</span><span><MousePointer2 size={13} /> Take over</span></div></div><p className={styles.selection} aria-live="polite">{provider === "Cloud Steel" ? "Steel hosts the browser; the app controls it with Playwright / CDP." : "The browser runs on the computer hosting the app."}</p></Panel>;
}
function Login() {
  return <Panel title="Secure website sign-in" footer={<><ShieldCheck size={14} /> Credentials are redacted from conversation and model-facing output.</>}><div className={styles.loginLead}><KeyRound size={26} /><div><h3>Human input when the website needs it</h3><p>The app pauses and exposes the right handoff.</p></div></div><div className={styles.loginPaths}><div><span className={styles.tinyLabel}>RECOGNIZED FORM</span><strong>Secure login card</strong><span>Credentials entered by the user</span></div><div><span className={styles.tinyLabel}>SUPPORTED IMAGE CAPTCHA</span><strong>User-entered answer</strong><span>Verification remains a human step</span></div><div><span className={styles.tinyLabel}>OTP / OTHER VERIFICATION</span><strong>Browser takeover</strong><span>Complete unsupported steps directly</span></div></div></Panel>;
}
function Profiles() {
  return <div className={styles.profileGrid}><div className={styles.profileIdentity}><div className={styles.avatar}><Bot size={30} /></div><h3>One agent</h3><p>Provider-specific private browser state</p><LockKeyhole size={26} /></div><div className={styles.profile}><Laptop size={28} /><h3>Local Playwright</h3><strong>Private Chromium profile</strong><p>Reuses browser state on the app host.</p><Badge>Agent + provider isolation</Badge></div><div className={styles.profile}><Cloud size={28} /><h3>Cloud Steel</h3><strong>Private cloud profile</strong><p>Supplemental encrypted cookie snapshots preserve transient session state.</p><Badge>Explicit profile reset</Badge></div></div>;
}
function Routine({ browser = false }: { browser?: boolean }) {
  const [saved, setSaved] = useState(false);
  return <Panel title={browser ? "Browser routine settings" : "Review a routine draft"} label="Local simulation" footer={<><ShieldCheck size={14} /> {browser ? "New and edited browser routines save inactive until activation." : "Review first, then Create or Update the saved routine."}</>}><div className={styles.routineHeading}><CalendarDays size={24} /><div><h3>{browser ? "Website project brief" : "Weekly project brief"}</h3><span>Goal + instructions + schedule + capabilities</span></div><Badge warm>Inactive</Badge></div><div className={styles.routineFields}><div><span>Goal</span><strong>{browser ? "Collect website updates and prepare a report" : "Prepare a concise weekly project update"}</strong></div><div><span>Schedule</span><strong>Monday · 09:00 · Asia/Kolkata</strong></div><div><span>{browser ? "Browser" : "Tools"}</span><strong>{browser ? "Cloud Steel / Local Playwright" : "Notion · Gmail"}</strong></div>{browser && <div><span>Reporting</span><strong>Configured connected services, after verified website work</strong></div>}</div><div className={styles.routineAction}><span>Authored example settings</span><button className={styles.action} onClick={() => setSaved((value) => !value)}>{saved ? <Check size={14} /> : <Save size={14} />}{saved ? "Saved locally · inactive" : "Try saving draft"}</button></div></Panel>;
}
function Scheduling() {
  const [active, setActive] = useState(false);
  return <div className={styles.scheduleGrid}><div className={styles.calendar}><div className={styles.calendarHeader}><CalendarDays size={20} /><strong>Your local schedule</strong></div><div className={styles.week}>{["M", "T", "W", "T", "F", "S", "S"].map((day, i) => <span key={i} data-picked={i === 0}>{day}</span>)}</div><div className={styles.time}><strong>09:00</strong><span>Asia/Kolkata</span></div><p>Once · daily · weekly · monthly</p></div><div className={styles.scheduleControl}><span className={styles.tinyLabel}>AUTOMATIC TIMING</span><h3>{active ? "Active" : "Inactive"}</h3><p>Activation enables future due occurrences. Set interval, weekdays, month day or an optional end date.</p><button className={styles.action} aria-pressed={active} onClick={() => setActive((value) => !value)}>{active ? "Try deactivating" : "Try activating"}</button></div><div className={styles.runNow}><Play size={27} /><h3>Run now</h3><p>Confirm a single occurrence without changing the routine’s timing or active state.</p><span className={styles.runNote}><KeyRound size={14} /> Verify sign-in prepares the profile; Run now executes the work.</span></div></div>;
}
function Results() {
  return <div className={styles.resultsGrid}><div className={styles.historyPanel}><div className={styles.historyHeader}><History size={20} /><strong>Execution history</strong><span><Search size={16} /> Search & filter</span></div>{[["Manual run", "Verified result"], ["Scheduled run", "Terminal outcome"], ["Interrupted run", "Needs review"]].map(([type, outcome], index) => <div className={styles.historyRow} key={type}><span className={styles.historyDot} data-warm={index === 2} /><div><strong>{type}</strong><span>Occurrence, time and run details</span></div><Badge warm={index === 2}>{outcome}</Badge></div>)}</div><div className={styles.receipt}><CheckCheck size={30} /><span className={styles.tinyLabel}>RESULTS RETURN TO CHAT</span><h3>Evidence of the outcome</h3><p>Saved outputs and browser receipts distinguish completed, failed and interrupted work.</p><span>Illustrative records · recent conversations retained for three days</span></div></div>;
}
function Safety() {
  return <div className={styles.safety}><div className={styles.safetyHeading}><ShieldCheck size={35} /><span>Control remains visible at every boundary.</span></div><Steps items={[{ title: "Before action", text: "Owner checks, saved intent and account readiness." }, { title: "During work", text: "Task fences, cancellation and browser cleanup." }, { title: "After action", text: "Verified receipts; check uncertain outcomes before repeating." }]} /><div className={styles.safetyStrip}><Mail size={15} /><span>Email detail validation and duplicate-call reservation protect deliberate sends.</span></div></div>;
}
function Example() {
  return <div className={styles.example}><div className={styles.exampleGoal}><span className={styles.tinyLabel}>ILLUSTRATIVE END-TO-END SCENARIO</span><h3>“Prepare my weekly project brief.”</h3><Badge warm>Example, not a live delivery</Badge></div><Steps items={[{ title: "Define", text: "Save purpose and clarify the time range." }, { title: "Connect", text: "Verify apps; choose browser execution if needed." }, { title: "Review", text: "Check the draft, timezone and execution settings." }, { title: "Run", text: "Activate future runs or confirm Run now." }, { title: "Inspect", text: "Read the result, receipt and run history." }]} /></div>;
}
function Roadmap() {
  return <div className={styles.roadmap}><div><span className={styles.roadmapLabel}><CheckCheck size={18} /> Implemented in the project</span><h3>A connected agent workspace</h3><ul><li>Saved agents, conversations and service authorization</li><li>Local / Steel browser execution and secure handoffs</li><li>Reviewed routines, scheduling controls and history</li></ul></div><div><span className={styles.roadmapLabel}><ArrowRight size={18} /> Next milestones</span><h3>Validate and deploy</h3><ul><li>Production Inngest registration and compatible hosting</li><li>Broader live browser and connected-service verification</li><li>Paired local-device runner, marketplace and page monitoring</li></ul></div></div>;
}
function Finale() {
  return <div className={styles.finale}><BrandMark /><div className={styles.finaleWords}><span>Purpose.</span><span>Capability.</span><span>Control.</span></div><div className={styles.finaleRule} /><p>From a clear request to visible work — with agents, connected apps and recurring routines in one workspace.</p><div className={styles.finaleTags}><Badge>Agent workspace</Badge><Badge>Browser execution</Badge><Badge>Recurring work</Badge></div></div>;
}

export function PlatformVisual({ kind }: { kind: string }) {
  let content: ReactNode;
  switch (kind) {
    case "cover": content = <Workspace cover />; break;
    case "purpose": content = <div className={styles.facts}><Fact number="01" title="Give work a purpose">Dedicated agents keep instructions and conversations focused on a useful job.</Fact><Fact number="02" title="Connect the capabilities">Authorized apps and chosen browsers let requests reach beyond a text response.</Fact><Fact number="03" title="Make outcomes visible">Reviewed routines, execution records and saved results support repeatable work.</Fact></div>; break;
    case "workspace": content = <Workspace />; break;
    case "architecture": content = <Architecture />; break;
    case "agents": content = <AgentConfig />; break;
    case "conversation": content = <Conversation />; break;
    case "execution": content = <Execution />; break;
    case "integrations": content = <Integrations />; break;
    case "authorization": content = <Authorization />; break;
    case "browser": content = <Browser />; break;
    case "login": content = <Login />; break;
    case "profiles": content = <Profiles />; break;
    case "routine": content = <Routine />; break;
    case "browser-routines": content = <Routine browser />; break;
    case "scheduling": content = <Scheduling />; break;
    case "results": content = <Results />; break;
    case "safety": content = <Safety />; break;
    case "example": content = <Example />; break;
    case "roadmap": content = <Roadmap />; break;
    case "finale": content = <Finale />; break;
    default: content = <div className={styles.finale}><Workflow size={50} /><h3>Aevlo agent workspace</h3></div>;
  }
  return <div className={styles.visual} data-visual={kind}>{content}</div>;
}
