"use client";

import { useId, useState } from "react";
import { ArrowRight, Check, Cloud, Monitor, WandSparkles } from "lucide-react";
import { executionLabels, type ExecutionChoice, type ExecutionMode } from "@/lib/agent-execution-choice";
import { browserUserMessage } from "@/lib/browser-client";
import styles from "./execution-choice-card.module.css";

export function ExecutionChoiceCard({ choice, disabled = false, selectedMode = null, superseded = false, onChoose }: {
  choice: ExecutionChoice; disabled?: boolean; selectedMode?: ExecutionMode | null; superseded?: boolean;
  onChoose?: (choiceId: string, mode: ExecutionMode) => boolean;
}) {
  const headingId = useId();
  const [error, setError] = useState("");
  const selected = superseded ? null : selectedMode;
  const completed = selected !== null;
  const blocked = disabled || completed || superseded || !onChoose;
  return <section className={styles.card} aria-labelledby={headingId} data-agent-execution-choice-id={choice.id}>
    <h3 id={headingId}>Choose how to run this task</h3>
    <p className={styles.summary}>{browserUserMessage(choice.summary)}</p>
    <p className={styles.hint}>{completed ? "Method selected." : superseded ? "A newer task or method choice has replaced this one." : "Nothing has started. Choose a method to continue."}</p>
    <div className={styles.options}>
      {choice.options.map((option) => {
        const Icon = option.id === "automatic" ? WandSparkles : option.id === "playwright" ? Monitor : Cloud;
        const unavailable = !option.available;
        return <button key={option.id} type="button" className={styles.option} disabled={blocked || unavailable}
          data-selected={selected === option.id} aria-describedby={`${headingId}-${option.id}-description`}
          onClick={() => {
            if (blocked || unavailable) return;
            if (onChoose?.(choice.id, option.id)) setError("");
            else setError("This choice is no longer available. Reload the conversation to continue.");
          }}>
          <Icon size={18} aria-hidden="true" />
          <span className={styles.optionCopy}><span className={styles.label}>{executionLabels[option.id]}</span>
            <span id={`${headingId}-${option.id}-description`} className={styles.description}>{browserUserMessage(unavailable ? option.unavailableReason ?? "This method is unavailable right now." : option.description)}</span>
          </span>
          {selected === option.id ? <Check size={17} className={styles.selectedIcon} aria-hidden="true" /> : !unavailable && !blocked ? <ArrowRight size={16} aria-hidden="true" /> : null}
        </button>;
      })}
    </div>
    {selected && <p className={styles.confirmation} role="status">{executionLabels[selected]} selected.</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </section>;
}
