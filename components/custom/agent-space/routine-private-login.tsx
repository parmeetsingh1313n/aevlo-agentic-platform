"use client";

import { useRef, useState } from "react";
import { privateLoginOrigin, type PrivateLogin } from "@/lib/private-login";
import { publicUrl } from "@/lib/routine-browser-binding";
import { RememberSteelLogin } from "./browser-login-card";
import styles from "./agent-routine-card.module.css";
import editorStyles from "./routine-schedule-editor.module.css";

type LoginOptions = {
  saved?: boolean;
  disabled: boolean;
  initial?: PrivateLogin;
  website?: string;
  active?: boolean;
  steel: boolean;
};

/** Keep the account and password in the inputs until an explicit routine save. */
export function useRoutinePrivateLogin({ saved, disabled, initial, website, active, steel }: LoginOptions) {
  const [mode, setMode] = useState<"keep" | "save" | "remove">("keep");
  const [site, setSite] = useState("");
  const [complete, setComplete] = useState(false);
  const [remember, setRemember] = useState(true);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const origin = privateLoginOrigin(site);
  const mismatch = Boolean(website && origin && origin !== publicUrl(website, true)?.origin);
  const saving = mode === "save";
  const changed = mode !== "keep";
  const invalid = saving && (!origin || mismatch || !complete);
  const validate = () => {
    const user = username.current?.value.trim();
    const pass = password.current?.value;
    setComplete(Boolean(user && user.length <= 512 && pass && pass.length <= 1024));
  };
  const choose = (next: typeof mode) => {
    const values = next === "save" ? initial : undefined;
    if (username.current) username.current.value = values?.username ?? "";
    if (password.current) password.current.value = values?.password ?? "";
    setSite(values?.origin ?? "");
    setRemember(values?.rememberLogin ?? true);
    validate();
    setMode(next);
  };
  const read = (): PrivateLogin | null | undefined => {
    if (mode === "remove") return null;
    if (!saving || invalid || !origin) return undefined;
    return { origin, username: username.current!.value.trim(), password: password.current!.value, ...(steel ? { rememberLogin: remember } : {}) };
  };
  const editor = <details className={editorStyles.options}>
    <summary>Private login {changed ? "(unsaved)" : saved ? "(saved)" : initial ? "(available from chat)" : "(optional)"}</summary>
    <fieldset className={styles.login} disabled={disabled}>
      <p className={editorStyles.hint}>The browser can sign in on one HTTPS site. Your login is encrypted and kept out of the model’s instructions. You may still need to complete verification.</p>
      {steel && !saving && (!saved || mode === "remove") && <p className={editorStyles.hint}>Cloud Steel can reuse a login this agent already remembers for that site.</p>}
      <label className={styles.choice}>
        <input type="checkbox" checked={saving} onChange={event => choose(event.target.checked ? "save" : "keep")} />
        {initial ? "Save the login from this chat for future runs" : saved ? "Replace saved login" : "Save a login for this routine"}
      </label>
      <div hidden={!saving}>
        <div className={`${editorStyles.fields} ${styles.inputs}`}>
          <label className={editorStyles.wide}><span>Sign-in website</span>
            <input type="url" placeholder="https://portal.example.com" disabled={!saving} value={site}
              maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false}
              onChange={event => setSite(event.target.value)} aria-invalid={Boolean(site) && (!origin || mismatch)} />
          </label>
          <label><span>Username or account ID</span>
            <input type="text" ref={username} disabled={!saving} onChange={validate} maxLength={512} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <label><span>Password</span>
            <input type="password" ref={password} disabled={!saving} onChange={validate} maxLength={1024} autoComplete="off" />
          </label>
        </div>
        {mismatch ? <p className={styles.error} role="alert">Use the exact HTTPS site in the website binding.</p>
          : site && !origin ? <p className={styles.error} role="alert">Enter a public HTTPS address without embedded credentials.</p>
          : <p className={editorStyles.hint}>{origin ? <>Only <strong>{origin}</strong> can receive this login.</> : "Enter the exact HTTPS site where the browser should sign in."}</p>}
        {steel && <>
          <RememberSteelLogin checked={remember} onChange={setRemember} disabled={disabled || !saving} />
          {remember && <p className={editorStyles.hint}>This agent can use the login for other Cloud Steel tasks on the same site.</p>}
        </>}
      </div>
      {saved && <label className={styles.choice}>
        <input type="checkbox" checked={mode === "remove"} onChange={event => choose(event.target.checked ? "remove" : "keep")} />
        Remove saved login
      </label>}
      {mode === "remove" && <p className={editorStyles.hint}>This removes the routine’s copy. Existing browser sessions and any login remembered for the agent stay available.</p>}
    </fieldset>
    {changed && active && <p className={editorStyles.hint}>After saving, reactivate this routine to resume scheduled runs.</p>}
  </details>;
  return { editor, read, invalid, changed, reset: () => choose("keep") };
}
