import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Session } from "next-auth";
import type { Page, Route } from "playwright";
import { isAgentId } from "./agent-validation";
import { browserProviderSchema, BrowserRuntimeError, type BrowserProvider, type BrowserSession } from "./browser-types";
import type { BrowserLoginChallenge, BrowserLoginPage } from "./browser-login-types";
import { publicBrowserNavigationUrl } from "./browser-navigation";
import type { PrivateLogin } from "./private-login";

const CHALLENGE_TTL_MS = 5 * 60_000;
const LOGIN_MODAL_ACTION_TIMEOUT_MS = 20_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const LOGIN_CONTROLS = 'button, input[type="submit"], input[type="button"], [role="button"], a:not([href]), a[href="#"], a[href="#!"], [onclick]';
const VERIFICATION_CONTROLS = 'iframe[src*="captcha" i], [class*="captcha" i], [id*="captcha" i], img[alt*="captcha" i], input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="captcha" i]';
export type BrowserLoginCredentials = { id: string; username: string; password: string; captcha?: string; useSavedLogin?: true };
type ResolveLogin = (origin: string) => Promise<PrivateLogin | null>;
export type BrowserLoginForm = {
  origin: string; url: string; documentId: string; fingerprint: string;
  formIndex: number; usernameIndex: number; passwordIndex: number; submitIndex: number; verificationRequired: boolean;
  captcha?: { inputIndex: number; imageIndex: number; digest: string };
};
export type BrowserLoginResult = { session: BrowserSession; submitted: boolean; verificationRequired: boolean; message: string; page?: BrowserLoginPage | null; loginOrigin?: string };
export type SubmitBrowserLogin = (email: string, agentId: string, provider: BrowserProvider, input: BrowserLoginCredentials, signal?: AbortSignal) => Promise<BrowserLoginResult>;
type LoginContext = { session: BrowserSession; readForm(): Promise<BrowserLoginForm | null>; readPage?(): Promise<BrowserLoginPage | null>; captureCaptcha?(form: BrowserLoginForm): Promise<Uint8Array>; submit(form: BrowserLoginForm, credentials: BrowserLoginCredentials): Promise<{ submitted: boolean; verificationRequired: boolean }> };
type WithSession = <T>(email: string, agentId: string, provider: BrowserProvider, signal: AbortSignal | undefined, run: (context: LoginContext) => Promise<T>) => Promise<T>;
const stale = () => new BrowserRuntimeError("This sign-in request changed or expired. Ask the agent to check the current login page again.", 409, "BROWSER_LOGIN_STALE");
const sameForm = (a: BrowserLoginForm, b: BrowserLoginForm) => a.origin === b.origin && a.url === b.url && a.documentId === b.documentId && a.fingerprint === b.fingerprint && a.verificationRequired === b.verificationRequired && a.captcha?.digest === b.captcha?.digest;
function credentials(input: BrowserLoginCredentials): BrowserLoginCredentials {
  if (!input || typeof input.id !== "string" || !UUID.test(input.id) || typeof input.username !== "string" || !input.username.trim() || input.username.length > 512 || /[\u0000-\u001f\u007f]/.test(input.username) || typeof input.password !== "string" || !input.password || input.password.length > 1024 || /[\u0000\r\n]/.test(input.password)) throw new BrowserRuntimeError("Enter a username and password for this sign-in request.", 400, "BROWSER_LOGIN_INPUT");
  if (input.captcha !== undefined && (typeof input.captcha !== "string" || !input.captcha.trim() || input.captcha.length > 128 || /[\u0000-\u001f\u007f]/.test(input.captcha))) throw new BrowserRuntimeError("Enter the CAPTCHA text shown in this sign-in card.", 400, "BROWSER_LOGIN_INPUT");
  return { id: input.id, username: input.username.trim(), password: input.password, ...(input.captcha === undefined ? {} : { captcha: input.captcha.trim() }) };
}

export function browserLoginRedactor(secrets: readonly string[]) {
  const redactions = [...new Set(secrets.filter(Boolean).flatMap(secret => [secret, encodeURIComponent(secret)]))].sort((a, b) => b.length - a.length);
  return (value: string) => redactions.reduce((text, secret) => text.split(secret).join("[redacted]"), value);
}

/** Display only visible text and routing metadata; never retain submitted secrets. */
export function sanitizeBrowserPageObservation(raw: BrowserLoginPage | null, secrets: readonly string[] = []): BrowserLoginPage | null {
  if (!raw || typeof raw.url !== "string" || typeof raw.title !== "string" || typeof raw.text !== "string" || typeof raw.observedAt !== "string") return null;
  const redact = browserLoginRedactor(secrets);
  try {
    const publicUrl = publicBrowserNavigationUrl(redact(raw.url));
    if (!publicUrl || !/^https:\/\//.test(publicUrl)) return null;
    const url = new URL(publicUrl); url.search = ""; url.hash = "";
    if (new Date(raw.observedAt).toISOString() !== raw.observedAt) return null;
    return { url: url.href, title: redact(raw.title).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300),
      text: redact(raw.text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, 2000), observedAt: raw.observedAt };
  } catch { return null; }
}

export function createBrowserLoginManager(withSession: WithSession, now = () => Date.now()) {
  type Pending = { owner: string; provider: BrowserProvider; sessionId: string; form: BrowserLoginForm; expires: number; resolveLogin?: ResolveLogin };
  const pending = new Map<string, Pending>();
  const owner = (email: string, agentId: string) => createHash("sha256").update(`${email.trim().toLowerCase()}\0${agentId.toLowerCase()}`).digest("hex");
  function checkOwner(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    if (!email.trim() || !isAgentId(agentId.toLowerCase()) || !browserProviderSchema.safeParse(provider).success) throw new BrowserRuntimeError("This agent browser is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
    if (signal?.aborted) throw new BrowserRuntimeError("Sign-in was stopped.", 499, "BROWSER_CANCELLED");
  }
  function prune() { for (const [id, item] of pending) if (item.expires <= now()) pending.delete(id); }
  return {
    async prepare(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal,
      mode: "challenge" | "inspect" = "challenge", resolveLogin?: ResolveLogin): Promise<BrowserLoginChallenge | Pick<BrowserLoginChallenge, "siteLabel">> {
      checkOwner(email, agentId, provider, signal); prune();
      return withSession(email, agentId, provider, signal, async context => {
        const form = await context.readForm();
        checkOwner(email, agentId, provider, signal);
        if (!form || !context.session.sessionId) throw new BrowserRuntimeError("A recognizable username and password sign-in form is not visible. Open the login page in this browser first.", 409, "BROWSER_LOGIN_FORM_REQUIRED");
        const siteLabel = new URL(form.origin).hostname;
        // The app cannot consume a challenge from a different process.
        const saved = resolveLogin && (!form.verificationRequired || form.captcha) &&
          (await resolveLogin(form.origin).catch(() => null))?.origin === form.origin;
        checkOwner(email, agentId, provider, signal);
        if (mode === "inspect" && (!saved || form.captcha)) return { siteLabel };
        const identity = owner(email, agentId);
        for (const [id, item] of pending) if (item.owner === identity && item.provider === provider) pending.delete(id);
        const id = randomUUID();
        pending.set(id, { owner: identity, provider, sessionId: context.session.sessionId, form, expires: now() + CHALLENGE_TTL_MS, resolveLogin: saved ? resolveLogin : undefined });
        return { id, provider, sessionId: context.session.sessionId, origin: form.origin, siteLabel, ...(saved ? { savedLogin: true as const } : {}), ...(form.captcha ? { captcha: { kind: "image" as const } } : {}) };
      });
    },
    async captureCaptcha(email: string, agentId: string, provider: BrowserProvider, id: string, signal?: AbortSignal): Promise<Uint8Array> {
      checkOwner(email, agentId, provider, signal); prune();
      const challenge = pending.get(id);
      if (!UUID.test(id) || !challenge || challenge.owner !== owner(email, agentId) || challenge.provider !== provider) throw stale();
      return withSession(email, agentId, provider, signal, async context => {
        if (context.session.sessionId !== challenge.sessionId || challenge.expires <= now()) throw stale();
        const current = await context.readForm();
        checkOwner(email, agentId, provider, signal);
        if (!current || !sameForm(challenge.form, current)) throw stale();
        if (!current.captcha || !context.captureCaptcha) throw new BrowserRuntimeError("Open the browser to complete this website verification.", 409, "BROWSER_LOGIN_CAPTCHA_UNAVAILABLE");
        const bytes = await context.captureCaptcha(current);
        checkOwner(email, agentId, provider, signal);
        if (challenge.expires <= now() || pending.get(id) !== challenge) throw stale();
        return bytes;
      });
    },
    async submit(email: string, agentId: string, provider: BrowserProvider, input: BrowserLoginCredentials, signal?: AbortSignal): Promise<BrowserLoginResult> {
      checkOwner(email, agentId, provider, signal); prune();
      const entered = input?.useSavedLogin ? null : credentials(input);
      const challenge = pending.get(input.id);
      if (!challenge || challenge.owner !== owner(email, agentId) || challenge.provider !== provider) throw stale();
      if (challenge.form.captcha && !input.captcha) throw new BrowserRuntimeError("Enter the CAPTCHA text shown in this sign-in card.", 400, "BROWSER_LOGIN_INPUT");
      // Consume before awaiting browser work: a lost response never authorizes a second submission.
      pending.delete(input.id);
      return withSession(email, agentId, provider, signal, async context => {
        if (context.session.sessionId !== challenge.sessionId || challenge.expires <= now()) throw stale();
        // Resolve again after ownership checks so a forgotten login cannot be
        // used via an outstanding card. The pending entry never stores secrets.
        const saved = !entered && await challenge.resolveLogin?.(challenge.form.origin);
        if (!entered && (!saved || saved.origin !== challenge.form.origin)) throw stale();
        const values = entered ?? credentials({ id: input.id, username: saved ? saved.username : "", password: saved ? saved.password : "", captcha: input.captcha });
        const current = await context.readForm();
        checkOwner(email, agentId, provider, signal);
        if (!current || !sameForm(challenge.form, current)) throw stale();
        const result = await context.submit(current, values);
        checkOwner(email, agentId, provider, signal);
        let page: BrowserLoginPage | null | undefined;
        if (result.submitted && context.readPage) {
          // Reading is part of the same authorized operation. A failed observation
          // cannot undo a submission or permit the consumed challenge to be replayed.
          try { page = sanitizeBrowserPageObservation(await context.readPage(), [values.username, values.password, values.captcha ?? ""]); }
          catch { page = null; }
          checkOwner(email, agentId, provider, signal);
        }
        const message = result.verificationRequired ? "Complete the website verification in your browser, then continue the agent." : "Sign-in was submitted in your browser. The agent must check whether it succeeded before continuing.";
        return { session: context.session, ...result, loginOrigin: current.origin, ...(page !== undefined ? { page } : {}),
          message: page === null ? `${message} The browser page could not be read after submission. Check the selected browser and continue without submitting again.` : message };
      });
    },
  };
}

// Form inspection returns only bounded descriptors; input values are never returned.
// Opening a clearly labelled login modal needs no model decision. Credential
// submission remains a separate, owner-bound operation.
function browserLoginModalCandidates(input: Element[] | Element): { index: number; target: string }[] {
    const elements = Array.isArray(input) ? input : [input];
    if (location.protocol !== "https:") return [];
    const visible = (element: Element) => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"; };
    return elements.flatMap((element, index) => {
      const label = (element.textContent || (element as HTMLInputElement).value || element.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      if (!element.isConnected || !visible(element) || !/^(?:log\s*in|sign\s*in|click\s+to\s+log\s*in)$/i.test(label) || (element as HTMLButtonElement).disabled || element.getAttribute("aria-disabled") === "true") return [];
      if (element instanceof HTMLButtonElement && element.type !== "button" || element instanceof HTMLInputElement && element.type !== "button") return [];
      if (!(element instanceof HTMLAnchorElement || element instanceof HTMLButtonElement || element instanceof HTMLInputElement)) return [];
      const target = element.getAttribute("data-target") || element.getAttribute("data-bs-target") || "";
      if (!/^#[a-z][a-z0-9_-]{0,99}$/i.test(target)) return [];
      const modal = document.getElementById(target.slice(1));
      if (!modal || visible(modal) || !(modal.classList.contains("modal") || modal.getAttribute("role") === "dialog")) return [];
      if (element instanceof HTMLAnchorElement && ![null, "#", "#!", target].includes(element.getAttribute("href"))) return [];
      if (element.closest("form")?.querySelector('input[type="password"]')) return [];
      const forms = [...modal.querySelectorAll("form")].filter(form => form.querySelectorAll('input[type="password"]').length === 1 && [...form.querySelectorAll("input")].some(input => ["text", "email", "tel"].includes(input.type)));
      return forms.length === 1 ? [{ index, target }] : [];
    });
}

export async function revealBrowserLoginModal(page: Page, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const controls = page.locator('[data-toggle="modal"][data-target], [data-bs-toggle="modal"][data-bs-target]');
  const candidates = await controls.evaluateAll(browserLoginModalCandidates);
  if (!candidates.length || new Set(candidates.map(candidate => candidate.target)).size !== 1) return false;
  signal?.throwIfAborted();
  const candidate = candidates[0];
  const opener = await controls.nth(candidate.index).elementHandle();
  if (!opener) return false;
  try {
    // Keep the selected node stable across rerenders rather than clicking a
    // different element that replaces it at the same locator index.
    const current = await opener.evaluate(browserLoginModalCandidates);
    if (current.length !== 1 || current[0].target !== candidate.target) return false;
    signal?.throwIfAborted();
    await opener.click({ timeout: LOGIN_MODAL_ACTION_TIMEOUT_MS, signal });
    signal?.throwIfAborted();
    await page.locator(candidate.target).waitFor({ state: "visible", timeout: 5000, signal });
    return true;
  } finally { await opener.dispose(); }
}

export async function inspectBrowserLoginForm(page: Page): Promise<BrowserLoginForm | null> {
  await page.locator('img[id*="captcha" i], img[alt*="captcha" i], img[src*="captcha" i]').evaluateAll(async elements => {
    const pending = elements.filter(element => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden" && !(element as HTMLImageElement).complete; });
    if (pending.length) await Promise.race([Promise.allSettled(pending.map(element => (element as HTMLImageElement).decode())), new Promise(resolve => setTimeout(resolve, 2000))]);
  });
  const found = await page.evaluate(({ controlSelector, verificationSelector }) => {
    const visible = (element: Element) => {
      const rect = element.getBoundingClientRect(); const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };
    const enabled = (input: HTMLInputElement | HTMLButtonElement) => visible(input) && !input.disabled;
    const verificationElements = [...document.querySelectorAll(verificationSelector)].filter(visible);
    const candidates: BrowserLoginForm[] = [];
    [...document.forms].forEach((form, formIndex) => {
      if (!visible(form) || location.protocol !== "https:") return;
      const inputs = [...form.querySelectorAll("input")];
      const passwords = inputs.filter(input => input.form === form && input.type === "password" && enabled(input));
      if (passwords.length !== 1 || passwords[0].autocomplete === "new-password") return;
      const text = form.innerText.toLowerCase();
      if (/\b(sign\s*up|register|create\s+(?:an?\s+)?account|reset\s+password|change\s+password)\b/.test(text) && !/\b(log\s*in|sign\s*in)\b/.test(text)) return;
      const users = inputs.filter(input => input.form === form && ["text", "email", "tel"].includes(input.type) && enabled(input) && !input.readOnly && !/otp|captcha|verification|one.time/i.test(`${input.name} ${input.id} ${input.autocomplete}`));
      const preferred = users.filter(input => /username|user.?id|email|roll|student.?id|login|admission|registration/i.test(`${input.name} ${input.id} ${input.autocomplete} ${input.getAttribute("placeholder") ?? ""}`));
      const username = preferred.length === 1 ? preferred[0] : users.length === 1 ? users[0] : null;
      if (!username || passwords[0].readOnly) return;
      const submits = [...form.querySelectorAll<HTMLElement>(controlSelector)];
      const label = (button: HTMLElement) => (button.textContent || (button as HTMLInputElement).value || button.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      const eligible = submits.filter(button => (!(button instanceof HTMLButtonElement || button instanceof HTMLInputElement) || button.form === form) && visible(button) && !(button as HTMLButtonElement).disabled && button.getAttribute("aria-disabled") !== "true" && /^(log\s*in|sign\s*in|login|submit)$/i.test(label(button)));
      if (eligible.length !== 1) return;
      const submit = eligible[0];
      if (submit instanceof HTMLAnchorElement && ![null, "#", "#!"].includes(submit.getAttribute("href"))) return;
      const target = new URL(submit.getAttribute("formaction") || form.action || location.href, location.href);
      const nativeSubmit = submit instanceof HTMLButtonElement && submit.type === "submit" || submit instanceof HTMLInputElement && submit.type === "submit";
      // A JavaScript login control does not submit the form's default GET action.
      // Native submits must still use same-origin HTTPS POST, never a credential URL.
      if (target.origin !== location.origin || target.protocol !== "https:" || target.username || target.password || nativeSubmit && (submit.getAttribute("formmethod") || form.method).toLowerCase() !== "post" || (submit.getAttribute("formtarget") || form.target) && (submit.getAttribute("formtarget") || form.target) !== "_self") return;
      const describe = (input: HTMLInputElement) => [input.type, input.name, input.id, input.autocomplete].map(value => value.slice(0, 120)).join("|");
      const captchaInputs = inputs.filter(input => input.form === form && ["text", "tel"].includes(input.type) && enabled(input) && !input.readOnly && /captcha/i.test(`${input.id} ${input.name} ${input.placeholder}`));
      const images = [...form.querySelectorAll("img")];
      const captchaImages = images.filter(image => visible(image) && image.complete && image.naturalWidth > 0 && image.naturalWidth <= 1024 && image.naturalHeight <= 512 && /captcha/i.test(`${image.id} ${image.alt} ${image.getAttribute("src")}`) && image.getBoundingClientRect().width <= 1024 && image.getBoundingClientRect().height <= 512 && (image.getAttribute("src")?.length ?? 0) <= 2048);
      const captchaInput = captchaInputs.length === 1 ? captchaInputs[0] : null;
      const captchaImage = captchaImages.length === 1 ? captchaImages[0] : null;
      const captchaRefresh = (element: Element) => form.contains(element) && !element.matches("input, iframe, img") && /(?:refresh|reload|new)[-_ ]?captcha|captcha[-_ ]?(?:refresh|reload)/i.test(`${element.id} ${element.className} ${element.getAttribute("aria-label") ?? ""}`);
      const supportedCaptcha = captchaInput && captchaImage && verificationElements.every(element => element === captchaInput || element === captchaImage || element.contains(captchaInput) || element.contains(captchaImage) || captchaRefresh(element));
      const captcha = supportedCaptcha ? { inputIndex: inputs.indexOf(captchaInput), imageIndex: images.indexOf(captchaImage), digest: "" } : undefined;
      const fingerprint = JSON.stringify([formIndex, form.method, target.href, describe(username), describe(passwords[0]), inputs.indexOf(username), inputs.indexOf(passwords[0]), submits.indexOf(submit), submit.tagName, submit.id, submit.getAttribute("type"), submit.getAttribute("role"), submit.getAttribute("href"), submit.getAttribute("onclick"), label(submit), ...(captcha ? [captcha.inputIndex, describe(captchaInput!), captcha.imageIndex, captchaImage!.id, captchaImage!.currentSrc] : [])]);
      candidates.push({ origin: location.origin, url: location.href, documentId: String(performance.timeOrigin), fingerprint, formIndex, usernameIndex: inputs.indexOf(username), passwordIndex: inputs.indexOf(passwords[0]), submitIndex: submits.indexOf(eligible[0]), verificationRequired: verificationElements.length > 0 || Boolean(captcha), ...(captcha ? { captcha } : {}) });
    });
    return candidates.length === 1 ? candidates[0] : null;
  }, { controlSelector: LOGIN_CONTROLS, verificationSelector: VERIFICATION_CONTROLS });
  if (found?.captcha) {
    try { found.captcha.digest = createHash("sha256").update(await captchaPixels(page, found)).digest("hex"); }
    catch { delete found.captcha; }
  }
  return found;
}

async function captchaPixels(page: Page, form: BrowserLoginForm): Promise<Uint8Array> {
  if (!form.captcha) throw stale();
  const image = page.locator("form").nth(form.formIndex).locator("img").nth(form.captcha.imageIndex);
  // Read the already-loaded image at its native resolution. Refetching a CAPTCHA
  // URL can rotate its answer; element screenshots can include adjacent pixels.
  const raster = await image.evaluate(element => {
    const img = element as HTMLImageElement;
    if (!img.complete || !img.naturalWidth || img.naturalWidth > 1024 || img.naturalHeight > 512) return null;
    try {
      const canvas = document.createElement("canvas"); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const context = canvas.getContext("2d"); if (!context) return null;
      context.drawImage(img, 0, 0); return canvas.toDataURL("image/png").split(",")[1];
    } catch { return null; }
  });
  const bytes = raster ? Buffer.from(raster, "base64") : await image.screenshot({ type: "png", animations: "disabled", scale: "css", timeout: 5000 });
  if (bytes.byteLength > 128 * 1024) throw new BrowserRuntimeError("Open the browser to view this website verification.", 409, "BROWSER_LOGIN_CAPTCHA_UNAVAILABLE");
  return bytes;
}

export async function captureBrowserCaptchaImage(page: Page, expected: BrowserLoginForm): Promise<Uint8Array> {
  const current = await inspectBrowserLoginForm(page);
  if (!current?.captcha || !sameForm(expected, current)) throw stale();
  const bytes = await captchaPixels(page, current);
  if (createHash("sha256").update(bytes).digest("hex") !== current.captcha.digest) throw stale();
  return bytes;
}

export async function fillBrowserLoginForm(page: Page, expected: BrowserLoginForm, values: BrowserLoginCredentials, signal?: AbortSignal) {
  if (expected.captcha && (!values.captcha?.trim() || values.captcha.length > 128 || /[\u0000-\u001f\u007f]/.test(values.captcha))) throw new BrowserRuntimeError("Enter the CAPTCHA text shown in this sign-in card.", 400, "BROWSER_LOGIN_INPUT");
  const checkStopped = () => { if (signal?.aborted) throw new BrowserRuntimeError("Sign-in was stopped. Check your browser before trying again.", 499, "BROWSER_CANCELLED"); };
  const check = async () => { checkStopped(); const current = await inspectBrowserLoginForm(page); checkStopped(); if (!current || !sameForm(expected, current)) throw stale(); return current; };
  const form = page.locator("form").nth(expected.formIndex);
  const username = form.locator("input").nth(expected.usernameIndex);
  const password = form.locator("input").nth(expected.passwordIndex);
  let submitted = false;
  let submitAttempted = false;
  let credentialUrlBlocked = false;
  const protectCredentialUrl = async (route: Route) => {
    const url = new URL(route.request().url());
    if ([...url.searchParams.values()].some(value => value === values.username || value === values.password || values.captcha && value === values.captcha)) {
      credentialUrlBlocked = true;
      await route.abort("blockedbyclient");
    } else {
      // Retain the browser context's network policy and any existing routes.
      await route.fallback();
    }
  };
  await page.route("**/*", protectCredentialUrl);
  try {
    await check(); await username.fill(values.username, { timeout: 5000 });
    await check(); await password.fill(values.password, { timeout: 5000 });
    let current = await check();
    if (current.verificationRequired && !current.captcha) return { submitted: false, verificationRequired: true };
    if (current.captcha) {
      await form.locator("input").nth(current.captcha.inputIndex).fill(values.captcha!.trim(), { timeout: 5000 });
      current = await check();
    }
    // The explicit credential-form submission authorizes this recognized login button only.
    submitAttempted = true;
    await form.locator(LOGIN_CONTROLS).nth(expected.submitIndex).click({ timeout: 8000 }); submitted = true;
    await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
    checkStopped();
    if (credentialUrlBlocked) throw new BrowserRuntimeError("The website tried to send sign-in details in a URL. Check its login page before continuing.", 409, "BROWSER_LOGIN_UNCERTAIN");
    if (expected.captcha) {
      // AJAX login handlers can resolve after the click and current load state.
      // Allow the portal to remove verification before choosing continuation.
      await page.waitForFunction(selector => ![...document.querySelectorAll(selector)].some(element => {
        const rect = element.getBoundingClientRect(); const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      }), VERIFICATION_CONTROLS, { timeout: 5000 }).catch(() => {});
      checkStopped();
    }
    const verificationRequired = await page.locator(VERIFICATION_CONTROLS).evaluateAll(elements => elements.some(element => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; })).catch(() => true);
    checkStopped();
    return { submitted, verificationRequired };
  } catch (error) {
    // Clear only the unchanged original form; never type into a navigated page.
    if (!submitAttempted && await inspectBrowserLoginForm(page).then(current => current && sameForm(expected, current)).catch(() => false)) {
      await password.fill("", { timeout: 1000 }).catch(() => {}); await username.fill("", { timeout: 1000 }).catch(() => {});
      if (expected.captcha) await form.locator("input").nth(expected.captcha.inputIndex).fill("", { timeout: 1000 }).catch(() => {});
    }
    if (error instanceof BrowserRuntimeError && (error.code === "BROWSER_CANCELLED" || !submitAttempted && error.code === "BROWSER_LOGIN_STALE")) throw error;
    throw new BrowserRuntimeError("Sign-in could not be confirmed. Check the browser before requesting a new sign-in form.", 409, "BROWSER_LOGIN_UNCERTAIN");
  } finally {
    await page.unroute("**/*", protectCredentialUrl).catch(() => {});
  }
}

// Route bundles must agree on both exported behavior and its private policies.
// This contains code and constants only, never a challenge or entered values.
export const browserLoginImplementationFingerprint = createHash("sha256").update(JSON.stringify([
  CHALLENGE_TTL_MS, LOGIN_MODAL_ACTION_TIMEOUT_MS, UUID.source, LOGIN_CONTROLS, VERIFICATION_CONTROLS,
  ...[stale, sameForm, credentials, browserLoginRedactor, sanitizeBrowserPageObservation, createBrowserLoginManager,
    browserLoginModalCandidates, revealBrowserLoginModal, inspectBrowserLoginForm, captchaPixels,
    captureBrowserCaptchaImage, fillBrowserLoginForm].map(implementation => Function.prototype.toString.call(implementation)),
])).digest("hex");

const responseHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };
export function createBrowserLoginHandler(deps: { getSession(): Promise<Session | null>; getAgent(email: string, id: string): Promise<{ agentId: string } | null>; submit: SubmitBrowserLogin; remember?: (email: string, agentId: string, login: PrivateLogin) => Promise<void> }) {
  return async (request: Request) => {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) throw new BrowserRuntimeError("Sign in to use your agent's browser.", 401, "BROWSER_LOGIN_AUTH");
      if (request.headers.get("origin") !== new URL(request.url).origin) throw new BrowserRuntimeError("Submit sign-in from your Aevlo workspace.", 403, "BROWSER_LOGIN_ORIGIN");
      if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new BrowserRuntimeError("Send sign-in details as JSON.", 415, "BROWSER_LOGIN_INPUT");
      const reader = request.body?.getReader(); if (!reader) throw new BrowserRuntimeError("Enter sign-in details.", 400, "BROWSER_LOGIN_INPUT");
      const chunks: Uint8Array[] = []; let size = 0;
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 8192) { await reader.cancel(); throw new BrowserRuntimeError("Sign-in details are too large.", 413, "BROWSER_LOGIN_INPUT"); } chunks.push(value); } } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      let body: Record<string, unknown>;
      try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new BrowserRuntimeError("Enter valid sign-in details.", 400, "BROWSER_LOGIN_INPUT"); }
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["agentId", "provider", "id", "username", "password", "captcha", "rememberLogin", "useSavedLogin"].includes(key)) || typeof body.agentId !== "string" || !isAgentId(body.agentId.toLowerCase()) || !browserProviderSchema.safeParse(body.provider).success ||
          body.rememberLogin !== undefined && (body.rememberLogin !== true || body.provider !== "steel") ||
          body.useSavedLogin !== undefined && (body.useSavedLogin !== true || body.rememberLogin || "username" in body || "password" in body || typeof body.id !== "string" || !UUID.test(body.id) || typeof body.captcha !== "string" || !body.captcha.trim() || body.captcha.length > 128))
        throw new BrowserRuntimeError("Enter valid sign-in details.", 400, "BROWSER_LOGIN_INPUT");
      const values: BrowserLoginCredentials = body.useSavedLogin
        ? { id: body.id as string, username: "", password: "", captcha: body.captcha as string, useSavedLogin: true }
        : credentials(body as unknown as BrowserLoginCredentials);
      const agentId = body.agentId.toLowerCase();
      const agent = await deps.getAgent(email, agentId); if (!agent || agent.agentId !== agentId) throw new BrowserRuntimeError("This agent is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
      if (request.signal.aborted) throw new BrowserRuntimeError("Sign-in was stopped.", 499, "BROWSER_CANCELLED");
      const result = await deps.submit(email, agentId, body.provider as BrowserProvider, values, AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]));
      let message = result.message;
      if (body.rememberLogin && result.submitted && !result.verificationRequired && result.loginOrigin && deps.remember) {
        try {
          await deps.remember(email, agentId, { origin: result.loginOrigin, username: values.username, password: values.password });
          message += " Sign-in details saved for this agent on Cloud Steel.";
        } catch { message += " Sign-in details could not be saved. Check the server encryption key and database."; }
      }
      return Response.json({ browser: result.session, submitted: result.submitted, verificationRequired: result.verificationRequired, message,
        ...(result.page !== undefined ? { page: result.page } : {}) }, { headers: responseHeaders });
    } catch (error) {
      const known = error instanceof BrowserRuntimeError;
      return Response.json({ error: known ? error.message : "Sign-in could not be confirmed. Check the browser before trying again." }, { status: known ? error.status : 503, headers: responseHeaders });
    }
  };
}

export function createBrowserCaptchaHandler(deps: { getSession(): Promise<Session | null>; getAgent(email: string, id: string): Promise<{ agentId: string } | null>; capture(email: string, agentId: string, provider: BrowserProvider, id: string, signal?: AbortSignal): Promise<Uint8Array> }) {
  return async (request: Request) => {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) throw new BrowserRuntimeError("Sign in to view this website CAPTCHA.", 401, "BROWSER_LOGIN_AUTH");
      if (request.headers.get("sec-fetch-site") === "cross-site" || request.headers.has("origin") && request.headers.get("origin") !== new URL(request.url).origin) throw new BrowserRuntimeError("View this CAPTCHA from your workspace.", 403, "BROWSER_LOGIN_ORIGIN");
      const query = new URL(request.url).searchParams;
      const agentId = query.get("agentId")?.toLowerCase(), provider = query.get("provider"), id = query.get("id");
      if (!agentId || !isAgentId(agentId) || !browserProviderSchema.safeParse(provider).success || !id || !UUID.test(id) || [...query.keys()].length !== 3) throw new BrowserRuntimeError("This CAPTCHA request is unavailable.", 400, "BROWSER_LOGIN_INPUT");
      const agent = await deps.getAgent(email, agentId);
      if (!agent || agent.agentId !== agentId) throw new BrowserRuntimeError("This agent is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
      const bytes = await deps.capture(email, agentId, provider as BrowserProvider, id, AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]));
      return new Response(new Uint8Array(bytes), { headers: { ...responseHeaders, "Content-Type": "image/png" } });
    } catch (error) {
      const known = error instanceof BrowserRuntimeError;
      return Response.json({ error: known ? error.message : "The CAPTCHA could not be loaded. Check the browser or request a new sign-in card." }, { status: known ? error.status : 503, headers: responseHeaders });
    }
  };
}
