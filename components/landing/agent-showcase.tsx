"use client";

import { useState } from "react";
import { ArrowDownRight, ArrowUpRight, CalendarDays, ChevronRight, Globe2, Radar, Sun } from "lucide-react";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import { ProfileAvatar, profileNames, type ProfileId } from "./profile-avatar";
import { cadenceLabel } from "./routine-preview";
import styles from "./agent-showcase.module.css";

const agents = [
  ["morning", "Morning assistant", "Plan your day"],
  ["weekly", "Project tracker", "Catch up on team progress"],
  ["research", "Research partner", "Compare suppliers"],
  ["watcher", "Website watcher", "Watch for a restock"],
] as const;

const webProfiles = {
  research: {
    role: "Research partner", name: "Supplier comparison", schedule: "On request",
    prompt: "Compare packaging suppliers for my next order. Keep the sources so I can check the details.",
    tools: ["browser"], outcome: "A shortlist of suppliers with the evidence behind each choice.",
    href: "#browser", action: "Compare sources",
  },
  watcher: {
    role: "Website watcher", name: "Back in stock", schedule: "Every 30 minutes",
    prompt: "Check the product page and let me know by email when the item comes back in stock.",
    tools: ["browser", "gmail"], outcome: "The item is available again. The last check showed it was sold out.",
    href: "#monitoring", action: "Explore monitoring",
  },
};
const toolLabels: Record<string, string> = {
  googlecalendar: "Calendar", gmail: "Gmail", notion: "Notion", slack: "Slack",
  github: "GitHub", googledocs: "Google Docs", browser: "Browser",
};

function Landscape({ id }: { id: ProfileId }) {
  return (
    <svg className={styles.landscape} viewBox="0 0 540 150" preserveAspectRatio="xMidYMid slice" fill="currentColor" aria-hidden="true">
      <g className={styles.sun}>
        <circle cx="405" cy="83" r="55" fill="var(--sun)" />
        {id === "weekly" && <circle cx="382" cy="62" r="45" fill="var(--sky)" />}
      </g>
      <path opacity=".24" d="M0 71Q84 36 167 72T312 83Q397 53 460 73T540 67V150H0Z" />
      <path opacity=".55" d="M0 99Q91 65 192 94T383 100Q465 76 540 93V150H0Z" />
      <path className={styles.hill} d="M-10 121Q54 88 198 119T422 120Q494 103 550 110V152H-10Z" />
      <g fill="none" stroke="var(--foreground)" strokeWidth="1.7" strokeLinecap="round" opacity=".68">
        <path d="M264 45q7-1 10 4q1-6 8-8M293 30q6-2 9 3q1-5 6-7M310 54q5-2 8 2q1-4 6-6" />
      </g>
    </svg>
  );
}

export function AgentShowcase() {
  return (
    <section id="agents" className={styles.section} aria-labelledby="agent-showcase-title">
      <div className={styles.intro}>
        <h2 id="agent-showcase-title">An agent for every kind of work.</h2>
        <p>Give each agent its own instructions and tools. Pick up where you left off in a separate conversation for each one.</p>
      </div>
      <AgentProfiles />
    </section>
  );
}

function AgentProfiles() {
  const { sampleId, sample, draft, selectSample } = useLandingSample();
  const [webSelection, setWebSelection] = useState<{ id: keyof typeof webProfiles; sampleId: string } | null>(null);
  // Routine edits can change the shared sample outside this selector. Keep a
  // web-only profile scoped to the sample it was chosen from so it cannot go
  // stale when another routine becomes active.
  const web = webSelection?.sampleId === sampleId ? webSelection.id : null;
  const id = web ?? sampleId;
  const profile = web ? webProfiles[web] : {
    ...sample,
    prompt: draft.prompt.trim() || "Add a task in the routine studio.",
    schedule: [cadenceLabel(draft.days), draft.time].filter(Boolean).join(" · "),
    outcome: sample.resultItems.map(item => item.title).join(" · "),
    href: "#routines", action: "Explore routine",
  };

  return (
    <div className={styles.studio}>
      <div className={styles.selector} role="group" aria-label="Choose a sample agent">
        {agents.map(([key, role, hint]) => (
          <button key={key} type="button" data-agent-option={key} aria-pressed={id === key}
            onClick={() => {
              if (key === "research" || key === "watcher") setWebSelection({ id: key, sampleId });
              else {
                setWebSelection(null);
                selectSample(key);
              }
            }} className={styles.option}>
            <ProfileAvatar id={key} size={48} />
            <span><strong>{role}</strong><small>{hint}</small></span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        ))}
      </div>
      <article className={styles.profile} data-agent-profile data-selected-sample={id} aria-label="Sample agent">
        <div className={styles.cover} key={id}>
          <Landscape id={id} />
          <ProfileAvatar id={id} size={76} />
        </div>
        <div className={styles.profileBody} key={`body-${id}`}>
          <div className={styles.profileHeader}>
            <h3>{profileNames[id]}</h3>
            <span>{profile.role}</span>
          </div>
          <p className={styles.prompt}>“{profile.prompt}”</p>
          <div className={styles.meta}>
            <ul aria-label="Sample tools">
              {profile.tools.map(tool => (
                <li key={tool} data-sample-tool={tool}>
                  {tool === "browser" ? <Globe2 size={18} aria-hidden="true" /> : <IntegrationBrandIcon slug={tool} size={18} />}
                  {toolLabels[tool]}
                </li>
              ))}
            </ul>
            <span>{profile.schedule}</span>
          </div>
          <div className={styles.links}>
            <details>
              <summary>Sample result <ChevronRight size={16} aria-hidden="true" /></summary>
              <p><strong>{profile.name}</strong> · {profile.outcome}</p>
            </details>
            <a href={profile.href}>{profile.action}<ArrowDownRight size={16} aria-hidden="true" /></a>
          </div>
        </div>
        <span className={styles.tag}>Sample · {profile.name}</span>
      </article>
    </div>
  );
}

export function SampleShortcuts() {
  const { selectSample } = useLandingSample();
  return (
    <nav className={styles.shortcuts} aria-label="Explore a sample task">
      <a href="#studio" onClick={() => selectSample("morning")}><Sun />Prepare my morning brief<ArrowUpRight /></a>
      <a href="#monitoring"><Radar />Monitor a website<ArrowUpRight /></a>
      <a href="#studio" onClick={() => selectSample("weekly")}><CalendarDays />Summarize my week<ArrowUpRight /></a>
    </nav>
  );
}
