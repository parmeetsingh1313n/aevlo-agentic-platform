"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, Check, Sun } from "lucide-react";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { useLandingSample } from "./landing-sample-context";
import { landingSamples } from "./landing-samples";
import { usePreviewMotion } from "./use-preview-motion";
import styles from "./routine-preview.module.css";

export const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function cadenceLabel(days: readonly number[]) {
  if (days.length === 7) return "Every day";
  if (days.join(",") === "0,1,2,3,4") return "Every weekday";
  if (days.join(",") === "5,6") return "Every weekend";
  if (days.length === 1) return `Every ${dayNames[days[0]]}`;
  return days.map((day) => weekdays[day]).join(", ") || "Choose a day";
}

export function deliveryTool(destination: string) {
  return destination === "Example Slack channel" ? "slack" : "gmail";
}

const toolNames: Record<string, string> = {
  googlecalendar: "Google Calendar", gmail: "Gmail", notion: "Notion",
  slack: "Slack", github: "GitHub", googledocs: "Google Docs",
};

export function SamplePicker({ studio = false }: { studio?: boolean }) {
  const { sampleId, selectSample } = useLandingSample();
  return (
    <div className={styles.picker} role="group" aria-label={studio ? "Choose an example task" : "Choose a routine template"} data-selected={sampleId}>
      {(["morning", "weekly"] as const).map((id) => {
        const Icon = id === "morning" ? Sun : CalendarDays;
        return (
          <button key={id} type="button" data-routine-template={id} aria-pressed={sampleId === id} onClick={() => selectSample(id)}>
            <Icon size={17} aria-hidden="true" />{landingSamples[id].name}
          </button>
        );
      })}
    </div>
  );
}

export function SampleTools() {
  const { sample } = useLandingSample();
  return (
    <span className={styles.tools} role="img" aria-label={sample.tools.map((slug) => toolNames[slug]).join(", ")}>
      {sample.tools.map((slug) => (
        <span key={slug} title={toolNames[slug]}><IntegrationBrandIcon slug={slug} size={17} /></span>
      ))}
    </span>
  );
}

const taskSteps: Record<string, string> = {
  googlecalendar: "Check upcoming meetings", gmail: "Find priority emails", notion: "Gather today’s tasks",
  slack: "Collect project updates", github: "Review pull requests", googledocs: "Summarize team notes",
};

type PlaybackProps = {
  completed?: boolean;
  compact?: boolean;
} & ({ loop: true; onComplete?: never } | { loop?: false; onComplete: () => void });

// Advance just the visible example. Each step has one timer, suspended when
// hidden. The adjacent result action always works without waiting for motion.
export function RunSteps({ completed = false, compact = false, loop, onComplete }: PlaybackProps) {
  const { sample, draft } = useLandingSample();
  const ref = useRef<HTMLOListElement>(null);
  const playing = usePreviewMotion(ref);
  const [index, setIndex] = useState(0);
  const destination = deliveryTool(draft.destination);
  const steps = [...sample.tools, destination];
  const current = completed ? steps.length : index;
  const atDelivery = index === steps.length - 1;
  const delay = loop && atDelivery ? 5000 : compact ? 670 : 900;

  useEffect(() => {
    if (completed || !playing) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      if (!atDelivery) setIndex(index + 1);
      else if (loop) setIndex(0);
      else onComplete();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [atDelivery, completed, delay, index, loop, onComplete, playing]);

  const customized = draft.prompt.trim() !== sample.prompt;
  return (
    <ol className={styles.trace} ref={ref} data-compact={compact} data-playing={playing && !completed} aria-label="Sample workflow">
      {steps.map((slug, order) => {
        const task = customized ? `Review sample ${toolNames[slug]} data` : taskSteps[slug];
        const delivery = slug === "slack" ? "Draft a Slack message" : "Prepare an email";
        return (
          <li key={order} aria-current={order === current ? "step" : undefined} data-done={order < current}>
            <span className={styles.node}><IntegrationBrandIcon slug={slug} size={17} /></span>
            <span>{order === steps.length - 1 ? delivery : task}</span>
            {order < current && <Check size={16} aria-label="Complete" />}
          </li>
        );
      })}
    </ol>
  );
}

export function SampleReceipt({ compact = false }: { compact?: boolean }) {
  const { sample, draft } = useLandingSample();
  const destination = deliveryTool(draft.destination);
  const edited = draft.prompt.trim() !== sample.prompt;
  const channel = sample.id === "weekly" ? "#weekly-recap" : "#daily-updates";
  return (
    <div className={styles.receipt} data-delivery={destination} data-compact={compact}>
      <div className={styles.destination}>
        <IntegrationBrandIcon slug={destination} size={19} />
        <strong>{draft.destination}</strong>
        <span>{draft.time || "Time needed"}</span>
      </div>
      <p className={styles.recipient}>
        {destination === "slack" ? channel : "From Aevlo"} · {cadenceLabel(draft.days)}
      </p>
      {edited ? (
        <>
          <strong>Your task reminder</strong>
          <p className={styles.request}>{draft.prompt || "Add a task to preview your request."}</p>
          <p className={styles.caption}>This preview quotes your task. It doesn’t generate an answer.</p>
        </>
      ) : (
        <>
          <p className={styles.request}>{draft.prompt}</p>
          <ul className={styles.items}>
            {sample.resultItems.map((item) => (
              <li key={item.label}>
                <span>{item.label}</span>
                <strong>{item.title}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={styles.sources}><SampleTools /> Sample only · nothing sent</div>
    </div>
  );
}
