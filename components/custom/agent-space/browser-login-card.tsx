"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { ArrowLeft, ArrowRight, ArrowUp, Check, LoaderCircle, LockKeyhole, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BrowserLoginChallenge } from "@/lib/browser-login-types";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { useBrowser } from "./browser-provider";
import questionStyles from "./agent-question-card.module.css";
import styles from "./browser-login-card.module.css";

export function BrowserLoginCard({ challenge, disabled = false, superseded = false, docked = false, onDismiss, onSubmit, onContinue }: {
  challenge: BrowserLoginChallenge;
  disabled?: boolean;
  superseded?: boolean;
  docked?: boolean;
  onDismiss?: () => void;
  onSubmit?: SubmitBrowserLogin;
  onContinue?: (id: string) => boolean;
}) {
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const captcha = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const pending = useRef(false);
  const submitIntent = useRef(false);
  const focusStep = useRef(false);
  const [activeStep, setActiveStep] = useState(0);
  const [validSteps, setValidSteps] = useState([false, false, false]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BrowserLoginSubmission | null>(null);
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">("loading");
  const [imageAttempt, setImageAttempt] = useState(0);
  const browser = useBrowser();
  const steps = challenge.captcha ? ["Username", "Password", "CAPTCHA"] : ["Username", "Password"];
  const lastField = steps.length - 1;
  const fieldStep = Math.min(activeStep, lastField);
  const blocked = disabled || submitting || superseded || Boolean(result) || !onSubmit;
  const captchaUnavailable = Boolean(challenge.captcha && imageState !== "ready");
  useEffect(() => {
    if (!focusStep.current) return;
    const input = [username, password, captcha][Math.min(activeStep, challenge.captcha ? 2 : 1)].current;
    if (blocked || !input || input.matches(":disabled")) return;
    input.focus({ preventScroll: true });
    focusStep.current = false;
  }, [activeStep, blocked, challenge.captcha, imageState]);
  function navigateStep(index: number) {
    if (blocked) return;
    focusStep.current = true;
    setActiveStep(index);
  }
  function updateValidity(index: number, input: HTMLInputElement) {
    // Only validity is state. The sign-in values remain in the input refs.
    setValidSteps(previous => previous.map((valid, step) => step === index ? input.validity.valid : valid));
  }
  const clearCredentials = () => {
    if (username.current) username.current.value = "";
    if (password.current) password.current.value = "";
    if (captcha.current) captcha.current.value = "";
    setValidSteps([false, false, false]);
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const directlySubmit = submitIntent.current;
    submitIntent.current = false;
    if (pending.current || blocked || !onSubmit) return;
    const inputs = [username.current, password.current, captcha.current];
    if (!directlySubmit && activeStep < lastField) {
      if (inputs[activeStep]?.reportValidity()) navigateStep(activeStep + 1);
      return;
    }
    const invalidStep = inputs.slice(0, steps.length).findIndex(input => !input?.checkValidity());
    if (invalidStep !== -1) {
      navigateStep(invalidStep);
      return;
    }
    if (captchaUnavailable) return;
    pending.current = true;
    setActiveStep(steps.length);
    setSubmitting(true);
    try {
      const outcome = await onSubmit(challenge, username.current?.value ?? "", password.current?.value ?? "", clearCredentials, challenge.captcha ? captcha.current?.value ?? "" : undefined);
      clearCredentials();
      setResult(outcome);
      if (outcome.ok) {
        browser?.inspect(challenge.provider);
        if (outcome.verificationRequired) browser?.setOpen(true);
      }
    } catch {
      clearCredentials();
      setResult({ ok: false, error: "Website sign-in could not be confirmed. Check the browser, then continue your task." });
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }
  const providerLabel = challenge.provider === "playwright" ? "Local Playwright" : "Cloud Browserbase";
  const descriptionId = `browser-login-description-${challenge.id}`;
  const captchaDescriptionId = `browser-login-captcha-description-${challenge.id}`;
  const imageUrl = browser ? `/api/agent/browser/login/captcha?${new URLSearchParams({ agentId: browser.agentId, provider: challenge.provider, id: challenge.id })}` : null;
  return (
    <form ref={form} className={`${questionStyles.form} ${styles.form}${docked ? ` ${questionStyles.docked}` : ""}`} onSubmit={submit} onKeyDown={event => {
      if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (!event.repeat) event.currentTarget.requestSubmit();
    }} noValidate data-agent-browser-login-id={challenge.id} aria-label={`Sign in to ${challenge.siteLabel}`} autoComplete="off">
      <div className={questionStyles.heading}>
        <h3>Sign in to {challenge.siteLabel}</h3>
        {docked && onDismiss && <button type="button" className={questionStyles.dismiss} onClick={onDismiss} aria-label="Dismiss sign-in card and write a message"><X size={15} aria-hidden="true" /></button>}
      </div>
      <p className={styles.destination}>{challenge.origin}</p>
      <p id={descriptionId} className={`${questionStyles.hint} ${styles.privacy}`}><LockKeyhole size={12} aria-hidden="true" />{providerLabel} · Your sign-in details stay out of conversation history.</p>
      {superseded ? <p className={styles.status}>This sign-in request has been replaced.</p> : result ? (
        <div className={styles.result}>
          <p role={result.ok ? "status" : "alert"} className={styles.status}>
            {!result.ok ? result.error : result.verificationRequired
              ? challenge.captcha ? "The portal still shows verification. Get a new sign-in card to retry, or complete verification in the browser." : "Your details were entered. Complete any CAPTCHA or verification in the browser, then continue."
              : result.continued ? "Sign-in submitted. Checking the portal and continuing your task."
              : "Sign-in submitted. Continue to check the portal and finish your task."}
          </p>
          {(!result.ok || result.verificationRequired || !result.continued) && <div className={styles.actions}>
            {result.ok && result.verificationRequired && browser && <Button type="button" variant="outline" className={styles.button} onClick={() => { browser.inspect(challenge.provider); browser.setOpen(true); }}>Open browser</Button>}
            <Button type="button" className={styles.button} disabled={disabled || !onContinue} onClick={() => { onContinue?.(challenge.id); }}>{result.ok && result.verificationRequired ? challenge.captcha ? "Get new sign-in card" : "Continue after verification" : "Continue task"}</Button>
          </div>}
        </div>
      ) : <>
        <nav className={questionStyles.questionNav} aria-label="Sign-in steps">
          {steps.map((label, index) => <button key={label} type="button" className={questionStyles.questionTab} disabled={blocked || index > 0 && !validSteps.slice(0, index).every(Boolean)} aria-current={activeStep === index ? "step" : undefined} onClick={() => navigateStep(index)}>
            {validSteps[index] && <Check size={12} aria-hidden="true" />}{label}
          </button>)}
          <button type="button" className={questionStyles.questionTab} disabled={blocked || !validSteps.slice(0, steps.length).every(Boolean) || captchaUnavailable} aria-current={activeStep === steps.length ? "step" : undefined} onClick={() => { submitIntent.current = true; form.current?.requestSubmit(); }}>Submit <ArrowRight size={12} aria-hidden="true" /></button>
        </nav>
        <fieldset className={`${questionStyles.questions} ${styles.fields}`} disabled={disabled || submitting || !onSubmit} aria-describedby={descriptionId}>
          <div className={styles.field} hidden={fieldStep !== 0}>
            <label htmlFor={`browser-login-user-${challenge.id}`}>Student ID or username</label>
            <input className={questionStyles.textInput} ref={username} id={`browser-login-user-${challenge.id}`} type="text" required maxLength={320} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={event => updateValidity(0, event.currentTarget)} />
          </div>
          <div className={styles.field} hidden={fieldStep !== 1}>
            <label htmlFor={`browser-login-password-${challenge.id}`}>Password</label>
            <input className={questionStyles.textInput} ref={password} id={`browser-login-password-${challenge.id}`} type="password" required maxLength={1024} autoComplete="off" onChange={event => updateValidity(1, event.currentTarget)} />
          </div>
          {challenge.captcha && <div className={styles.field} hidden={fieldStep !== 2}>
            <label htmlFor={`browser-login-captcha-${challenge.id}`}>CAPTCHA text</label>
            <div className={styles.captchaImage} aria-busy={imageState === "loading"}>
              {imageUrl && imageState !== "error" && <Image key={imageAttempt} src={imageUrl} alt="Website CAPTCHA. Enter the characters shown below." width={240} height={80} unoptimized loading="eager" className={styles.captchaRaster} onLoad={() => setImageState("ready")} onError={() => setImageState("error")} />}
              {imageState === "loading" && imageUrl && <p role="status" className={styles.imageHint}>Loading website CAPTCHA…</p>}
              {(imageState === "error" || !imageUrl) && <p role="alert" className={styles.imageHint}>The CAPTCHA image could not be loaded. Retry it or open the browser.</p>}
            </div>
            <p id={captchaDescriptionId} className={questionStyles.hint}>Enter the characters in the image. The app will fill them into the portal.</p>
            <input className={questionStyles.textInput} ref={captcha} id={`browser-login-captcha-${challenge.id}`} type="text" required maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={imageState !== "ready"} aria-describedby={captchaDescriptionId} onChange={event => updateValidity(2, event.currentTarget)} />
          </div>}
        </fieldset>
        <div className={`${questionStyles.footer} ${styles.footer}`}>
          <div className={styles.actions}>
            {fieldStep > 0 && <Button type="button" variant="ghost" size="sm" className={styles.button} disabled={blocked} onClick={() => navigateStep(fieldStep - 1)}><ArrowLeft size={14} aria-hidden="true" /> Back</Button>}
            <Button type="submit" size={docked ? "sm" : "lg"} className={`${questionStyles.submit} ${styles.button}`} disabled={blocked || !validSteps[fieldStep] || fieldStep === lastField && captchaUnavailable} aria-label={fieldStep === lastField ? "Sign in and continue" : undefined}>
              {submitting && <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {submitting ? "Signing in…" : fieldStep === lastField ? "Submit" : "Next"}
              {!submitting && (fieldStep === lastField ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowRight size={14} aria-hidden="true" />)}
            </Button>
            {fieldStep === lastField && challenge.captcha && imageState === "error" && imageUrl && <Button type="button" variant="outline" className={styles.button} disabled={blocked} onClick={() => { setImageState("loading"); setImageAttempt(value => value + 1); }}>Retry image</Button>}
            {fieldStep === lastField && challenge.captcha && (imageState === "error" || !imageUrl) && onContinue && <Button type="button" variant="outline" className={styles.button} disabled={blocked} onClick={() => { clearCredentials(); onContinue(challenge.id); }}>Get new sign-in card</Button>}
            {fieldStep === lastField && challenge.captcha && (imageState === "error" || !imageUrl) && browser && <Button type="button" variant="outline" className={styles.button} onClick={() => { browser.inspect(challenge.provider); browser.setOpen(true); }}>Open browser</Button>}
          </div>
        </div>
      </>}
    </form>
  );
}
