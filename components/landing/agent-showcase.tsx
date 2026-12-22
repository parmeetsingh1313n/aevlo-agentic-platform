"use client";

import { ArrowUpRight, Clock3 } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import styles from "./agent-showcase.module.css";

export function AgentShowcase() {
  const { sampleId, sample, draft, selectSample } = useLandingSample();
  const samples = ["morning", "weekly"] as const;

  return (
    <section className={styles.section} aria-labelledby="agent-showcase-title">
      <div className={styles.intro}>
        <p className={styles.eyebrow}>Personal agents · sample profiles</p>
        <h2 id="agent-showcase-title">An agent for every kind of work.</h2>
        <p>Give each agent a purpose, clear instructions and the tools it needs.</p>
      </div>

      <div className={styles.studio}>
        <div className={styles.selector} role="group" aria-label="Choose a sample agent">
          {samples.map((id) => {
            const option = id === "morning" ? { name: "Morning brief", hint: "Start the day with context" } : { name: "Weekly recap", hint: "Gather the week’s loose ends" };
            return (
              <button
                key={id}
                type="button"
                data-agent-option={id}
                aria-pressed={sampleId === id}
                onClick={() => selectSample(id)}
                className={styles.option}
              >
                <span className={styles.optionAvatar}><BrandMark aria-hidden="true" /></span>
                <span className={styles.optionText}><strong>{option.name}</strong><span>{option.hint}</span></span>
                <span className={styles.optionArrow} aria-hidden="true"><ArrowUpRight size={16} /></span>
              </button>
            );
          })}
        </div>

        <article className={styles.profile} data-agent-profile data-selected-sample={sampleId} aria-live="polite">
          <header className={styles.profileHeader}>
            <span className={styles.profileAvatar}><BrandMark aria-hidden="true" /></span>
            <div><h3>{sample.name}</h3><p>{sample.role}</p></div>
            <span className={styles.sampleBadge}>Sample</span>
          </header>

          <div className={styles.profileBody}>
            <p className={styles.label}>Example instruction</p>
            <p className={styles.prompt}>{draft.prompt}</p>
            <div className={styles.profileMeta}>
              <div>
                <p className={styles.label}>Connected tools · example only</p>
                <ul className={styles.tools} aria-label="Sample tools">
                  {sample.tools.map((tool) => <li key={tool} data-sample-tool={tool}><IntegrationBrandIcon slug={tool} size={19} /><span>{tool === "googlecalendar" ? "Calendar" : tool === "googledocs" ? "Google Docs" : tool.charAt(0).toUpperCase() + tool.slice(1)}</span></li>)}
                </ul>
              </div>
              <div className={styles.schedule}>
                <p className={styles.label}>Routine idea</p>
                <p><Clock3 size={15} aria-hidden="true" />{sample.schedule} · {draft.time}</p>
                <span>Local sample schedule</span>
              </div>
            </div>
          </div>
          <footer className={styles.profileFooter}>
            <span>Illustrative profile · no account connected</span>
            <a href="#routines">Explore routines <ArrowUpRight size={15} aria-hidden="true" /></a>
          </footer>
        </article>
      </div>
    </section>
  );
}
