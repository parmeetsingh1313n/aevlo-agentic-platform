"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { ArrowLeft, ArrowRight, ArrowUp, Check, LockKeyhole, X } from "lucide-react";
import { LoadingMark } from "@/components/brand-loader";
import { Button } from "@/components/ui/button";
import type { BrowserLoginChallenge, HistoricalBrowserLoginChallenge } from "@/lib/browser-login-types";
import type { PrivateLogin } from "@/lib/private-login";
import { executionLabels, isRetiredExecutionMode } from "@/lib/agent-execution-choice";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { useBrowser } from "./browser-provider";
import questionStyles from "./agent-question-card.module.css";
import styles from "./browser-login-card.module.css";

type BrowserLoginCardProps = {
  challenge: HistoricalBrowserLoginChallenge;
  disabled?: boolean;
  superseded?: boolean;
  docked?: boolean;
  signInOnly?: boolean;
  onDismiss?: () => void;
  onSubmit?: SubmitBrowserLogin;
  onContinue?: (id: string) => boolean;
  savedResult?: BrowserLoginSubmission;
  initialPrivateLogin?: PrivateLogin;
};

export function RememberSteelLogin({ checked, onChange, disabled }: {
  checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  return <button type="button" role="checkbox" aria-checked={checked} disabled={disabled}
    className={styles.remember} onClick={() => onChange(!checked)}>
    <span className={styles.box} aria-hidden="true">{checked && <Check size={13} />}</span>
    <span>Remember sign-in for this agent on Cloud Steel
      <small>Save encrypted credentials for future visits to this site.</small>
    </span>
  </button>;
}

export function BrowserLoginCard(props: BrowserLoginCardProps) {
  const { challenge, docked = false } = props;
  if (isRetiredExecutionMode(challenge.provider) || challenge.retired) return <section className={`${questionStyles.form} ${styles.form}${docked ? ` ${questionStyles.docked}` : ""}`} data-agent-browser-login-id={challenge.id} aria-label={`Saved sign-in request for ${challenge.siteLabel}`}>
    <div className={questionStyles.heading}><h3>Sign in to {challenge.siteLabel}</h3></div>
    <p className={styles.destination}>{challenge.origin}</p>
    <p className={`${questionStyles.hint} ${styles.privacy}`}>{executionLabels[challenge.provider]} · Saved sign-in request</p>
    <p className={styles.status} role="status">This saved sign-in request can no longer be used. Send your task again to choose Cloud Steel and get a fresh sign-in request.</p>
  </section>;
  const initial = challenge.captcha && !props.superseded && props.initialPrivateLogin?.origin === challenge.origin
    ? props.initialPrivateLogin : undefined;
  return <ActiveBrowserLoginCard key={`${challenge.id}:${Boolean(initial)}`} {...props} challenge={challenge} initialPrivateLogin={initial} />;
}

function ActiveBrowserLoginCard({ challenge, disabled = false, superseded = false, docked = false, signInOnly = false, onDismiss, onSubmit, onContinue, savedResult, initialPrivateLogin }: Omit<BrowserLoginCardProps, "challenge"> & { challenge: BrowserLoginChallenge }) {
  // The workspace and live dialog can display the same challenge together.
  const formId = useId();
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const captcha = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const pending = useRef(false);
  const submitIntent = useRef(false);
  const [usingSavedLogin, setUsingSavedLogin] = useState(Boolean(challenge.savedLogin && challenge.captcha && !initialPrivateLogin));
  const startAtCaptcha = Boolean(initialPrivateLogin || usingSavedLogin);
  const focusStep = useRef(startAtCaptcha);
  const [activeStep, setActiveStep] = useState(startAtCaptcha ? 2 : 0);
  const [validSteps, setValidSteps] = useState([startAtCaptcha, startAtCaptcha, false]);
  const [rememberLogin, setRememberLogin] = useState(initialPrivateLogin?.rememberLogin ?? true);
  const [submitting, setSubmitting] = useState(false);
  const [submissionResult, setResult] = useState<BrowserLoginSubmission | null>(null);
  const result = savedResult ?? submissionResult;
  const hasResult = Boolean(result);
  const saveNotice = result?.ok && result.page
    ? result.message?.match(/Sign-in details (?:saved|could not be saved)\b.*/)?.[0] : undefined;
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">("loading");
  const [imageAttempt, setImageAttempt] = useState(0);
  const browser = useBrowser();
  const steps = challenge.captcha ? ["Username", "Password", "CAPTCHA"] : ["Username", "Password"];
  const lastField = steps.length - 1;
  const fieldStep = Math.min(activeStep, lastField);
  const blocked = disabled || submitting || superseded || Boolean(result) || !onSubmit;
  const captchaUnavailable = Boolean(challenge.captcha && imageState !== "ready");
  const initialUser = initialPrivateLogin?.username;
  const initialPassword = initialPrivateLogin?.password;
  useEffect(() => {
    const inputs = [username.current, password.current, captcha.current];
    if (!hasResult && initialUser && initialPassword && username.current && password.current) {
      // Populate the live controls only. Rendering values into markup would expose them in snapshots.
      username.current.value = initialUser;
      password.current.value = initialPassword;
    }
    // Keep the captured elements so values are cleared even when the result
    // removes the fields or moves this card out of the composer.
    return () => { for (const input of inputs) if (input) input.value = ""; };
  }, [challenge.id, hasResult, initialUser, initialPassword, usingSavedLogin]);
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
    const invalidStep = inputs.slice(0, steps.length).findIndex((input, index) => (!usingSavedLogin || index === 2) && !input?.checkValidity());
    if (invalidStep !== -1) {
      navigateStep(invalidStep);
      return;
    }
    if (captchaUnavailable) return;
    pending.current = true;
    setActiveStep(steps.length);
    setSubmitting(true);
    try {
      const outcome = await onSubmit(challenge, username.current?.value ?? "", password.current?.value ?? "", clearCredentials,
        challenge.captcha ? captcha.current?.value ?? "" : undefined, usingSavedLogin ? false : challenge.provider === "steel" ? rememberLogin : undefined);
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
  const providerLabel = executionLabels[challenge.provider];
  const descriptionId = `browser-login-description-${formId}`;
  const captchaDescriptionId = `browser-login-captcha-description-${formId}`;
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
      {superseded && !result?.ok && !result?.browserClosed ? <p className={styles.status}>This sign-in request has been replaced.</p> : result ? (
        <div className={styles.result}>
          <p role={result.ok ? "status" : "alert"} className={styles.status}>
            {result.browserClosed || (!result.ok ? result.error : signInOnly
              ? result.verificationRequired
                ? "Your details were entered. Complete any remaining verification in the browser, then verify sign-in. The browser stays open. Use Run now separately to start the routine."
                : "Sign-in submitted. Verify sign-in with the browser kept open, then use Run now separately to start the routine."
              : result.verificationRequired
              ? challenge.captcha ? "The portal still shows verification. Get a new sign-in card to retry, or complete verification in the browser." : "Your details were entered. Complete any CAPTCHA or verification in the browser, then continue."
              : result.continued ? "Sign-in submitted. Checking the portal and continuing your task."
              : "Sign-in submitted. Continue to check the portal and finish your task.")}
          </p>
          {saveNotice && <p className={styles.status}>{saveNotice}</p>}
          {result.ok && result.page && <section aria-label="Page observed after submission">
            <h4 className={styles.destination}>Page observed after submission</h4>
            {result.page.title && <p className={styles.destination}>{result.page.title}</p>}
            <p className={styles.destination}><a href={result.page.url} target="_blank" rel="noopener noreferrer">{result.page.url}</a></p>
            <p className={styles.status}><time dateTime={result.page.observedAt}>{new Date(result.page.observedAt).toLocaleString()}</time></p>
            {result.page.text && <><p className={styles.status}>Visible page excerpt</p><p className={styles.status} style={{ whiteSpace: "pre-wrap" }}>{result.page.text}</p></>}
          </section>}
          {result.ok && !result.page && result.message && <p className={styles.status}>{result.message}</p>}
          {!superseded && !result.browserClosed && (!result.ok || result.verificationRequired || !result.continued) && <div className={styles.actions}>
            {result.ok && result.verificationRequired && browser && <Button type="button" variant="outline" className={styles.button} onClick={() => { browser.inspect(challenge.provider); browser.setOpen(true); }}>Open browser</Button>}
            <Button type="button" className={styles.button} disabled={disabled || !onContinue} onClick={() => { onContinue?.(challenge.id); }}>{signInOnly ? "Verify sign-in" : result.ok && result.verificationRequired ? challenge.captcha ? "Get new sign-in card" : "Continue after verification" : "Continue task"}</Button>
          </div>}
        </div>
      ) : <>
        {usingSavedLogin ? <div className={styles.saved}>
          <p>Using saved sign-in for {challenge.siteLabel}</p>
          <Button type="button" variant="ghost" size="sm" className={styles.button} disabled={blocked} onClick={() => {
            clearCredentials();
            setUsingSavedLogin(false);
            navigateStep(0);
          }}>Use a different sign-in</Button>
        </div> : <nav className={questionStyles.questionNav} aria-label="Sign-in steps">
          {steps.map((label, index) => <button key={label} type="button" className={questionStyles.questionTab} disabled={blocked || index > 0 && !validSteps.slice(0, index).every(Boolean)} aria-current={activeStep === index ? "step" : undefined} onClick={() => navigateStep(index)}>
            {validSteps[index] && <Check size={12} aria-hidden="true" />}{label}
          </button>)}
          <button type="button" className={questionStyles.questionTab} disabled={blocked || !validSteps.slice(0, steps.length).every(Boolean) || captchaUnavailable} aria-current={activeStep === steps.length ? "step" : undefined} onClick={() => { submitIntent.current = true; form.current?.requestSubmit(); }}>Submit <ArrowRight size={12} aria-hidden="true" /></button>
        </nav>}
        <fieldset className={`${questionStyles.questions} ${styles.fields}`} disabled={disabled || submitting || !onSubmit} aria-describedby={descriptionId}>
          {!usingSavedLogin && <div className={styles.field} hidden={fieldStep !== 0}>
            <label htmlFor={`browser-login-user-${formId}`}>Username or account ID</label>
            <input className={questionStyles.textInput} ref={username} id={`browser-login-user-${formId}`} type="text" required maxLength={320} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={event => updateValidity(0, event.currentTarget)} />
          </div>}
          {!usingSavedLogin && <div className={styles.field} hidden={fieldStep !== 1}>
            <label htmlFor={`browser-login-password-${formId}`}>Password</label>
            <input className={questionStyles.textInput} ref={password} id={`browser-login-password-${formId}`} type="password" required maxLength={1024} autoComplete="off" onChange={event => updateValidity(1, event.currentTarget)} />
          </div>}
          {challenge.captcha && <div className={styles.field} hidden={fieldStep !== 2}>
            <label htmlFor={`browser-login-captcha-${formId}`}>CAPTCHA text</label>
            <div className={styles.captchaImage} aria-busy={imageState === "loading"}>
              {imageUrl && imageState !== "error" && <Image key={imageAttempt} src={imageUrl} alt="Website CAPTCHA. Enter the characters shown below." width={240} height={80} unoptimized loading="eager" className={styles.captchaRaster} onLoad={() => setImageState("ready")} onError={() => setImageState("error")} />}
              {imageState === "loading" && imageUrl && <p role="status" className={styles.imageHint}><LoadingMark /> Loading website CAPTCHA…</p>}
              {(imageState === "error" || !imageUrl) && <p role="alert" className={styles.imageHint}>The CAPTCHA image could not be loaded. Retry it or open the browser.</p>}
            </div>
            <p id={captchaDescriptionId} className={questionStyles.hint}>Enter the characters in the image. The app will fill them into the portal.</p>
            <input className={questionStyles.textInput} ref={captcha} id={`browser-login-captcha-${formId}`} type="text" required maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={imageState !== "ready"} aria-describedby={captchaDescriptionId} onChange={event => updateValidity(2, event.currentTarget)} />
          </div>}
        </fieldset>
        {!usingSavedLogin && challenge.provider === "steel" && <RememberSteelLogin checked={rememberLogin} onChange={setRememberLogin} disabled={blocked} />}
        <div className={`${questionStyles.footer} ${styles.footer}`}>
          <div className={styles.actions}>
            {!usingSavedLogin && fieldStep > 0 && <Button type="button" variant="ghost" size="sm" className={styles.button} disabled={blocked} onClick={() => navigateStep(fieldStep - 1)}><ArrowLeft size={14} aria-hidden="true" /> Back</Button>}
            <Button type="submit" size={docked ? "sm" : "lg"} className={`${questionStyles.submit} ${styles.button}`} disabled={blocked || !validSteps[fieldStep] || fieldStep === lastField && captchaUnavailable} aria-label={fieldStep === lastField ? "Sign in and continue" : undefined}>
              {submitting && <LoadingMark />}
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
