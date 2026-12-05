"use client";

import { useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { LoaderCircle, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BrowserLoginChallenge } from "@/lib/browser-login-types";
import type { BrowserLoginSubmission, SubmitBrowserLogin } from "@/hooks/use-agent-chat";
import { useBrowser } from "./browser-provider";
import styles from "./browser-login-card.module.css";

export function BrowserLoginCard({ challenge, disabled = false, superseded = false, onSubmit, onContinue }: {
  challenge: BrowserLoginChallenge;
  disabled?: boolean;
  superseded?: boolean;
  onSubmit?: SubmitBrowserLogin;
  onContinue?: (id: string) => boolean;
}) {
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const captcha = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BrowserLoginSubmission | null>(null);
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">("loading");
  const [imageAttempt, setImageAttempt] = useState(0);
  const browser = useBrowser();
  const clearCredentials = () => {
    if (username.current) username.current.value = "";
    if (password.current) password.current.value = "";
    if (captcha.current) captcha.current.value = "";
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || disabled || superseded || result || !onSubmit || challenge.captcha && imageState !== "ready") return;
    pending.current = true;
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
    <form className={styles.form} onSubmit={submit} data-agent-browser-login-id={challenge.id} aria-label={`Sign in to ${challenge.siteLabel}`} autoComplete="off">
      <div className={styles.heading}>
        <LockKeyhole size={17} aria-hidden="true" />
        <h3>Sign in to {challenge.siteLabel}</h3>
      </div>
      <p className={styles.destination}>{challenge.origin}</p>
      <p id={descriptionId} className={styles.hint}>{providerLabel} · Your sign-in details stay out of conversation history.</p>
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
        <fieldset className={styles.fields} disabled={disabled || submitting || !onSubmit} aria-describedby={descriptionId}>
          <div className={styles.field}>
            <label htmlFor={`browser-login-user-${challenge.id}`}>Student ID or username</label>
            <input ref={username} id={`browser-login-user-${challenge.id}`} type="text" required maxLength={320} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </div>
          <div className={styles.field}>
            <label htmlFor={`browser-login-password-${challenge.id}`}>Password</label>
            <input ref={password} id={`browser-login-password-${challenge.id}`} type="password" required maxLength={1024} autoComplete="off" />
          </div>
          {challenge.captcha && <div className={styles.field}>
            <label htmlFor={`browser-login-captcha-${challenge.id}`}>CAPTCHA text</label>
            <div className={styles.captchaImage} aria-busy={imageState === "loading"}>
              {imageUrl && imageState !== "error" && <Image key={imageAttempt} src={imageUrl} alt="Website CAPTCHA. Enter the characters shown below." width={240} height={80} unoptimized loading="eager" className={styles.captchaRaster} onLoad={() => setImageState("ready")} onError={() => setImageState("error")} />}
              {imageState === "loading" && imageUrl && <p role="status" className={styles.imageHint}>Loading website CAPTCHA…</p>}
              {(imageState === "error" || !imageUrl) && <p role="alert" className={styles.imageHint}>The CAPTCHA image could not be loaded. Retry it or open the browser.</p>}
            </div>
            <p id={captchaDescriptionId} className={styles.hint}>Enter the characters in the image. The app will fill them into the portal.</p>
            <input ref={captcha} id={`browser-login-captcha-${challenge.id}`} type="text" required maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={imageState !== "ready"} aria-describedby={captchaDescriptionId} />
          </div>}
        </fieldset>
        <div className={styles.actions}>
          <Button type="submit" className={styles.button} disabled={disabled || submitting || !onSubmit || Boolean(challenge.captcha && imageState !== "ready")}>
            {submitting && <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {submitting ? "Signing in…" : "Sign in and continue"}
          </Button>
          {challenge.captcha && imageState === "error" && imageUrl && <Button type="button" variant="outline" className={styles.button} disabled={disabled || submitting} onClick={() => { setImageState("loading"); setImageAttempt(value => value + 1); }}>Retry image</Button>}
          {challenge.captcha && (imageState === "error" || !imageUrl) && onContinue && <Button type="button" variant="outline" className={styles.button} disabled={disabled || submitting} onClick={() => { clearCredentials(); onContinue(challenge.id); }}>Get new sign-in card</Button>}
          {challenge.captcha && (imageState === "error" || !imageUrl) && browser && <Button type="button" variant="outline" className={styles.button} onClick={() => { browser.inspect(challenge.provider); browser.setOpen(true); }}>Open browser</Button>}
        </div>
      </>}
    </form>
  );
}
