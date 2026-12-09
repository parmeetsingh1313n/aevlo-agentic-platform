"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatInteractionAnswers,
  getAgentQuestionInputError,
  getAgentQuestionInputHint,
  getInteractionAnswerTextLimit,
  isAgentQuestionAnswered,
  type AgentInteraction,
  type AgentInteractionAnswer,
} from "@/lib/agent-interaction";
import styles from "./agent-question-card.module.css";

type Props = {
  interaction: AgentInteraction;
  disabled?: boolean;
  answered?: boolean;
  docked?: boolean;
  onDismiss?: () => void;
  onSubmit: (message: string) => boolean;
};

export function AgentQuestionCard(props: Props) {
  return <QuestionCardForm key={props.interaction.id} {...props} />;
}

function QuestionCardForm({ interaction, disabled = false, answered = false, docked = false, onDismiss, onSubmit }: Props) {
  const formId = useId();
  const submittedRef = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  const [answers, setAnswers] = useState<AgentInteractionAnswer[]>(() => interaction.questions.map((question) => ({
    questionId: question.id,
    optionIds: [],
    customText: "",
  })));
  const [error, setError] = useState("");
  const [openAnswers, setOpenAnswers] = useState<string[]>([]);
  const [activeQuestion, setActiveQuestion] = useState(0);
  const [submitActive, setSubmitActive] = useState(false);
  const focusQuestion = useRef<string | null>(null);
  const selectionKey = useRef("");
  const answerInputs = useRef(new Map<string, HTMLTextAreaElement | HTMLInputElement>());
  const questionPanels = useRef(new Map<number, HTMLFieldSetElement>());
  const complete = answered || submitted;
  const message = formatInteractionAnswers(interaction, answers);
  const answeredCount = interaction.questions.filter((question) => isAgentQuestionAnswered(question, answers.find((answer) => answer.questionId === question.id))).length;
  const overBudget = answeredCount === interaction.questions.length && !message;
  const currentQuestion = interaction.questions[activeQuestion];
  const currentAnswered = isAgentQuestionAnswered(currentQuestion, answers.find((answer) => answer.questionId === currentQuestion.id));

  function navigateQuestion(index: number) {
    if (disabled || complete || submittedRef.current || index < 0 || index >= interaction.questions.length) return;
    setError("");
    setSubmitActive(false);
    setActiveQuestion(index);
  }

  useEffect(() => {
    if (disabled || complete) return;
    const panel = questionPanels.current.get(activeQuestion);
    const input = panel?.querySelector<HTMLInputElement>("input:checked") ?? panel?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    input?.focus({ preventScroll: true });
  }, [activeQuestion, disabled, complete]);

  useEffect(() => {
    if (focusQuestion.current && !disabled && !complete) answerInputs.current.get(focusQuestion.current)?.focus();
    focusQuestion.current = null;
  }, [answers, openAnswers, disabled, complete]);

  function updateAnswer(questionId: string, update: (answer: AgentInteractionAnswer) => AgentInteractionAnswer) {
    if (disabled || complete || submittedRef.current) return;
    setError("");
    setSubmitActive(false);
    setAnswers((previous) => previous.map((answer) => answer.questionId === questionId ? update(answer) : answer));
  }

  function advance() {
    if (disabled || complete || submittedRef.current) return;
    if (!currentAnswered) {
      setError("Choose an option or enter the details to continue.");
      return;
    }
    if (activeQuestion < interaction.questions.length - 1) navigateQuestion(activeQuestion + 1);
    else submit();
  }

  function submit() {
    if (disabled || complete || submittedRef.current) return;
    const formatted = formatInteractionAnswers(interaction, answers);
    if (!formatted) {
      setError("Answer each question and add any required details.");
      return;
    }
    submittedRef.current = true;
    setSubmitActive(true);
    let accepted = false;
    try { accepted = onSubmit(formatted); }
    catch { /* Keep the answers available when the conversation cannot accept them. */ }
    if (!accepted) {
      submittedRef.current = false;
      setError("Your answers weren’t sent. Keep them here and try again.");
      return;
    }
    setSubmitted(true);
    setAnswers([]);
    setError("");
  }

  if (complete) return (
    <section className={styles.completed} aria-label="Answered agent questions">
      <Check size={15} aria-hidden="true" />
      <div>
        <p className={styles.completedTitle}>Details provided</p>
        <p className={styles.hint}>Your answers are included in the conversation.</p>
      </div>
    </section>
  );

  return (
    <form className={`${styles.form}${docked ? ` ${styles.docked}` : ""}`} data-agent-question-id={interaction.id} aria-label="Answer your agent’s questions" onSubmit={(event) => {
      event.preventDefault();
      submit();
    }}>
      <div className={styles.heading}>
        <h3>{docked ? "Your input" : "A few details to continue"}</h3>
        {docked && onDismiss && <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label="Dismiss questions and write a message"><X size={15} aria-hidden="true" /></button>}
      </div>
      <nav className={styles.questionNav} aria-label="Agent questions">
        {interaction.questions.map((question, index) => <button key={question.id} type="button" disabled={disabled}
          className={styles.questionTab} aria-current={!submitActive && activeQuestion === index ? "step" : undefined} onClick={() => navigateQuestion(index)}>
          {isAgentQuestionAnswered(question, answers.find((answer) => answer.questionId === question.id)) && <Check size={12} aria-hidden="true" />} Question {index + 1}
        </button>)}
        <button type="submit" disabled={disabled || !message} className={styles.questionTab} aria-current={submitActive ? "step" : undefined}>Submit</button>
      </nav>
      <div className={styles.questions}>
        {interaction.questions.map((question, questionIndex) => {
          const answer = answers.find((item) => item.questionId === question.id);
          const optionIds = answer?.optionIds ?? [];
          const questionId = `${formId}-question-${questionIndex}`;
          const helpId = `${questionId}-help`;
          const inputId = `${questionId}-custom`;
          const textOnly = !question.options.length;
          const needsDetails = question.options.some((option) => option.requiresText && optionIds.includes(option.id));
          const customText = answer?.customText ?? "";
          const showCustom = textOnly || needsDetails || openAnswers.includes(question.id) || Boolean(customText);
          const requiredText = textOnly || needsDetails || !optionIds.length;
          const textLimit = getInteractionAnswerTextLimit(interaction, answers, question.id);
          const inputType = question.inputType ?? "textarea";
          const fieldError = customText.trim() ? getAgentQuestionInputError(question, customText) : null;
          const inputHelp = getAgentQuestionInputHint(question);
          const inputProps = {
            ref: (element: HTMLTextAreaElement | HTMLInputElement | null) => {
              if (element) answerInputs.current.set(question.id, element);
              else answerInputs.current.delete(question.id);
            },
            id: inputId,
            "aria-labelledby": textOnly ? `${questionId}-legend` : `${questionId}-legend ${inputId}-label`,
            "aria-describedby": [`${inputId}-limit`, inputHelp ? `${inputId}-help` : "", fieldError ? `${inputId}-error` : ""].filter(Boolean).join(" "),
            "aria-invalid": Boolean(fieldError),
            required: requiredText,
            maxLength: textLimit,
            value: customText,
            placeholder: question.inputPlaceholder ?? (inputType === "email" ? "name@example.com" : inputType === "url" ? "https://…" : needsDetails ? "Add the details the agent needs…" : "Write your answer…"),
            onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => updateAnswer(question.id, (current) => ({ ...current, customText: event.target.value })),
          };
          return (
            <fieldset key={question.id} ref={(panel) => { if (panel) questionPanels.current.set(questionIndex, panel); else questionPanels.current.delete(questionIndex); }}
              className={styles.question} hidden={questionIndex !== activeQuestion} disabled={disabled || questionIndex !== activeQuestion}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented) return;
                const target = event.target as HTMLElement;
                if (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") return;
                event.preventDefault();
                if (!event.repeat) advance();
              }}>
              <legend id={`${questionId}-legend`}>{question.prompt}</legend>
              {!textOnly && <p id={helpId} className={styles.hint}>{question.mode === "multiple" ? "Choose any that apply." : "Choose one."}</p>}
              {!textOnly && <div className={styles.options}>
                {question.options.map((option, optionIndex) => {
                  const id = `${questionId}-option-${optionIndex}`;
                  const selected = optionIds.includes(option.id);
                  return (
                    <label key={option.id} htmlFor={id} className={styles.option} data-selected={selected} onPointerDown={() => { selectionKey.current = ""; }}>
                      <input
                        id={id}
                        type={question.mode === "multiple" ? "checkbox" : "radio"}
                        name={questionId}
                        checked={selected}
                        aria-describedby={option.description ? `${id}-description` : helpId}
                        onKeyDown={(event) => { selectionKey.current = event.key; }}
                        onChange={() => {
                          // Arrow keys stay in the native radio group. Pointer
                          // and Space activation can move into the revealed field.
                          if (option.requiresText && !selected && !selectionKey.current.startsWith("Arrow")) focusQuestion.current = question.id;
                          updateAnswer(question.id, (current) => ({
                            ...current,
                            optionIds: question.mode === "single" ? [option.id] : current.optionIds.includes(option.id)
                              ? current.optionIds.filter((item) => item !== option.id)
                              : [...current.optionIds, option.id],
                          }));
                        }}
                      />
                      <span className={styles.optionCopy}>
                        <span className={styles.optionLabel}>{option.label}</span>
                        {option.description && <span id={`${id}-description`} className={styles.optionDescription}>{option.description}</span>}
                        {option.requiresText && !option.description && <span className={styles.optionDescription}>Add details after selecting.</span>}
                      </span>
                    </label>
                  );
                })}
              </div>}
              {!textOnly && <div className={styles.answerActions}>
                {!showCustom && <button type="button" className={styles.writeAnswer} aria-expanded={false} onClick={() => {
                  focusQuestion.current = question.id;
                  setOpenAnswers((previous) => [...previous, question.id]);
                }}>{optionIds.length ? "Add context" : "Write my own answer"}</button>}
                {optionIds.length > 0 && <button type="button" className={styles.clear} onClick={() => updateAnswer(question.id, (current) => ({ ...current, optionIds: [] }))}>Clear selection</button>}
              </div>}
              {showCustom && <div className={styles.customAnswer}>
                <div className={textOnly ? styles.srOnly : styles.customHeading}>
                  <label id={`${inputId}-label`} htmlFor={inputId}>{needsDetails ? "Your details" : requiredText ? "Your answer" : "Extra context"}</label>
                  {!textOnly && <span className={styles.hint}>{requiredText ? "Required" : "Optional"}</span>}
                </div>
                {inputType === "textarea" ? <textarea {...inputProps} rows={needsDetails ? 3 : 2} /> : <input
                  {...inputProps}
                  type={inputType}
                  className={styles.textInput}
                  autoComplete="off"
                  autoCapitalize={inputType === "email" || inputType === "url" ? "none" : undefined}
                  spellCheck={inputType === "email" || inputType === "url" ? false : undefined}
                  step={inputType === "time" || inputType === "datetime-local" ? 60 : undefined}
                />}
                {inputHelp && <p id={`${inputId}-help`} className={styles.inputHelp}>{inputHelp}</p>}
                {fieldError && <p id={`${inputId}-error`} className={styles.fieldError} role="alert">{fieldError}</p>}
                <p id={`${inputId}-limit`} className={customText.length > textLimit ? styles.error : styles.inputLimit}>
                  {textLimit ? `${Math.max(0, textLimit - customText.length)} characters available` : "Shorten another answer to make room here."}
                </p>
              </div>}
            </fieldset>
          );
        })}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {overBudget && <p className={styles.error} role="alert">These answers are too long for one message. Shorten an answer to continue.</p>}
      <div className={styles.footer}>
        <p className={styles.hint} role="status">{disabled ? "Continue when the conversation is ready." : `${answeredCount} of ${interaction.questions.length} answered`}</p>
        <div className={styles.stepActions}>
          {activeQuestion > 0 && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => navigateQuestion(activeQuestion - 1)}><ArrowLeft size={14} aria-hidden="true" /> Back</Button>}
          <Button type="button" disabled={disabled || !currentAnswered || activeQuestion === interaction.questions.length - 1 && !message} size={docked ? "sm" : "lg"} className={styles.submit} onClick={advance}>Next <ArrowRight size={14} aria-hidden="true" /></Button>
        </div>
      </div>
    </form>
  );
}
