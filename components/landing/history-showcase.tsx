"use client";

import Link from "next/link";
import { ArrowUpRight, CircleAlert, CircleCheck, CircleX, FileClock, ChevronDown } from "lucide-react";
import { useState } from "react";
import { useLandingSample } from "./landing-sample-context";
import { ProfileAvatar, profileNames } from "./profile-avatar";
import { cadenceLabel, SampleReceipt, SampleTools } from "./routine-preview";
import styles from "./history-showcase.module.css";

const states = {
  completed: { label: "Completed", icon: CircleCheck },
  attention: { label: "Needs attention", icon: CircleAlert },
  cancelled: { label: "Cancelled", icon: CircleX },
};
type Status = keyof typeof states;

export function HistoryShowcase() {
  const { sample, draft, sampleId } = useLandingSample();
  const [state, setState] = useState<Status>("completed");
  const { label, icon: Icon } = states[state];
  const attention = state === "attention";
  const agent = attention ? "research" : sampleId;
  const custom = draft.prompt.trim() !== sample.prompt;

  return (
    <section id="history" className={styles.section} aria-labelledby="history-title" data-history-showcase>
      <div className={styles.intro}>
        <h2 id="history-title">You always know what happened.</h2>
        <p>Open a run to see what your agent used, what it returned and where it needed a hand.</p>
        <div className={styles.selector} role="group" aria-label="Choose a sample history state">
          {(Object.keys(states) as Status[]).map(key => {
            const { label, icon: Symbol } = states[key];
            return (
              <button key={key} type="button" aria-pressed={state === key} onClick={() => setState(key)}>
                <Symbol size={17} aria-hidden="true" />{label}
              </button>
            );
          })}
        </div>
        <Link className={styles.link} href="/sign-up">Create your first agent <ArrowUpRight size={17} aria-hidden="true" /></Link>
      </div>

      <div className={styles.frame}>
        <div className={styles.bar}><FileClock size={18} aria-hidden="true" />Run history <span>Illustrative sample</span></div>
        <div aria-live="polite">
          <article className={styles.receipt} key={state + agent} data-state={state}>
            <div className={styles.identity}>
              <ProfileAvatar id={agent} size={48} />
              <div>
                <p>{profileNames[agent]}</p>
                <h3>{attention ? "Website research" : sample.name}</h3>
              </div>
              <strong><Icon size={18} aria-hidden="true" />{label}</strong>
            </div>
            {attention ? (
              <>
                <p className={styles.request}>The website asked for a sign-in before Scout could open the full guide.</p>
                <div className={styles.notice}>
                  <strong>Browser work stopped.</strong>
                  <p>No dependent notification was sent.</p>
                </div>
                <a className={styles.link} href="#browser-takeover">See how takeover works <ArrowUpRight size={16} aria-hidden="true" /></a>
              </>
            ) : (
              <>
                <p className={styles.request}>{draft.prompt || "Add a task in the routine studio."}</p>
                <dl className={styles.details}>
                  <div><dt>Schedule</dt><dd>{cadenceLabel(draft.days)} · {draft.time || "Time needed"}</dd></div>
                  {state === "completed" && <>
                    <div><dt>Sample sources</dt><dd><SampleTools /></dd></div>
                    <div><dt>Destination</dt><dd>{draft.destination}</dd></div>
                  </>}
                </dl>
                {state === "completed" ? (
                  <details>
                    <summary>{custom ? "View task reminder" : "View sample result"}<ChevronDown size={18} aria-hidden="true" /></summary>
                    <SampleReceipt compact />
                  </details>
                ) : (
                  <div className={styles.notice}><strong>Cancelled before starting.</strong><p>In this example, the run was cancelled while queued. No tools were used.</p></div>
                )}
              </>
            )}
          </article>
        </div>
        <div className={styles.stub}>Sample data only · nothing ran or was sent</div>
      </div>
    </section>
  );
}
