"use client";

import { useId, useState } from "react";
import { Check, X } from "lucide-react";
import { executionLabels, isRetiredExecutionMode, type HistoricalExecutionChoice, type HistoricalExecutionMode, type ExecutionMode } from "@/lib/agent-execution-choice";
import { browserUserMessage } from "@/lib/browser-client";
import questionStyles from "./agent-question-card.module.css";
import styles from "./execution-choice-card.module.css";

export function ExecutionChoiceCard({ choice, disabled = false, selectedMode = null, superseded = false, docked = false, onDismiss, onChoose }: {
  choice: HistoricalExecutionChoice; disabled?: boolean; selectedMode?: HistoricalExecutionMode | null; superseded?: boolean; docked?: boolean;
  onDismiss?: () => void;
  onChoose?: (choiceId: string, mode: ExecutionMode) => boolean;
}) {
  const headingId = useId();
  const [error, setError] = useState("");
  const retired = choice.options.some(option => isRetiredExecutionMode(option.id)) || choice.retired;
  const recovery = "Send your task again to choose Cloud Steel or Local Playwright with a fresh method choice.";
  const selected = superseded ? null : selectedMode;
  const completed = selected !== null;
  const blocked = disabled || completed || superseded || retired || !onChoose;
  if (selected) return <section className={questionStyles.completed} aria-label="Selected execution method" data-agent-execution-choice-id={choice.id} data-selected="true" role="status">
    <Check size={15} aria-hidden="true" />
    <p className={questionStyles.completedTitle}>{executionLabels[selected]} selected.</p>
    {retired && <p className={questionStyles.hint}>{recovery}</p>}
  </section>;

  return <section className={`${questionStyles.form} ${styles.card}${docked ? ` ${questionStyles.docked}` : ""}`} aria-labelledby={headingId} data-agent-execution-choice-id={choice.id}>
    <div className={questionStyles.heading}>
      <h3 id={headingId}>Choose how to run this task</h3>
      {docked && onDismiss && <button type="button" className={questionStyles.dismiss} onClick={onDismiss} aria-label="Dismiss method choices and write a message"><X size={15} aria-hidden="true" /></button>}
    </div>
    <div className={questionStyles.questions}>
      <fieldset className={questionStyles.question} disabled={blocked}>
        <legend>{browserUserMessage(choice.summary)}</legend>
        <p className={questionStyles.hint}>{retired ? `This saved method choice can no longer be used. ${recovery}` : superseded ? "A newer task or method choice has replaced this one." : disabled ? "Continue when the conversation is ready." : "Nothing has started. Choose a method to continue."}</p>
        <div className={questionStyles.options}>
          {choice.options.map((option) => {
            const unavailable = !option.available;
            return <button key={option.id} type="button" className={`${questionStyles.option} ${styles.option}`} disabled={blocked || unavailable}
              aria-describedby={`${headingId}-${option.id}-description`}
              onClick={() => {
                if (blocked || unavailable || isRetiredExecutionMode(option.id)) return;
                if (onChoose?.(choice.id, option.id)) setError("");
                else setError("This choice is no longer available. Reload the conversation to continue.");
              }}>
              <span className={styles.indicator} aria-hidden="true" />
              <span className={questionStyles.optionCopy}>
                <span className={questionStyles.optionLabel}>{executionLabels[option.id]}</span>
                <span id={`${headingId}-${option.id}-description`} className={questionStyles.optionDescription}>{browserUserMessage(unavailable ? option.unavailableReason ?? "This method is unavailable right now." : option.description)}</span>
              </span>
            </button>;
          })}
        </div>
      </fieldset>
    </div>
    {error && <p className={questionStyles.error} role="alert">{error}</p>}
  </section>;
}
