import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { mkdir, rm, lstat, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import sharp from "sharp";
import Steel from "steel-sdk";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { agentBrowserStore, steelBrowserRegistry } from "@/db/agent-browsers";
import { sessionCookieSnapshotStore } from "@/db/browser-session-cookies";
import { restoreSteelSessionCookies, saveSteelSessionCookies } from "./steel-session-cookie-lifecycle";
import { createSteelBrowserProvider, steelLiveViewUrl, steelCdpUrl, STEEL_REQUEST_TIMEOUT_MS, STEEL_CLOSE_MARGIN_MS, type SteelBrowserSession } from "./steel-browser";
import { BROWSER_HEIGHT, BROWSER_IDLE_SECONDS, BROWSER_WIDTH, BrowserRuntimeError, browserActionSchema, browserProviderSchema, type BrowserAction, type BrowserActionResult, type BrowserProvider, type BrowserSession, type BrowserStatus } from "./browser-types";
import type { BrowserLease, BrowserRecord, BrowserRecordPatch, BrowserStore } from "./browser-store";
import { browserLoginImplementationFingerprint, createBrowserLoginManager, captureBrowserCaptchaImage, fillBrowserLoginForm, inspectBrowserLoginForm, revealBrowserLoginModal, sanitizeBrowserPageObservation, type BrowserLoginCredentials, type BrowserLoginForm } from "./browser-login";
import type { BrowserLoginPage } from "./browser-login-types";
import { browserLoginRedactor } from "./browser-login";
import { publicBrowserLinkUrl, publicBrowserNavigationUrl } from "./browser-navigation";
import { assertBrowserTaskContext, runOutsideBrowserTaskContext } from "./browser-task-context";
import type { ResolvedRoutineBrowserBinding } from "./routine-browser-binding";
import { verifyRoutineBrowserConfirmation } from "./routine-browser-verification";
import type { MonitorConfig } from "./website-monitor";
import { observeMonitorDocument } from "./website-monitor-page";
export { BrowserRuntimeError } from "./browser-types";

const MAX_SCREENSHOT_BYTES = 128 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type PageText = { url: string; title: string; text: string; links?: { url: string; label: string }[]; confirmationVerified?: boolean };
export type BrowserProviderInfo = { sessionId: string; profileId?: string; state: "running" | "stopped"; metadata: Record<string, unknown>; startedAt: Date; closeAt?: Date; viewerUrl?: string | null };
export type BrowserProviderHandle = {
  sessionId: string;
  profileId?: string;
  closeAt?: Date;
  viewer(): Promise<string | null>;
  screenshot(): Promise<Uint8Array>;
  read(signal?: AbortSignal, binding?: ResolvedRoutineBrowserBinding): Promise<PageText>;
  observeMonitor?(config: MonitorConfig, signal: AbortSignal): Promise<unknown>;
  action(action: Exclude<BrowserAction, { type: "screenshot" } | { type: "heartbeat" } | { type: "read_page" }>): Promise<void>;
  observeActivity?(callback: () => void): Promise<void>;
  observeClose?(callback: () => void): void;
  loginForm?(): Promise<BrowserLoginForm | null>;
  revealLogin?(signal?: AbortSignal): Promise<boolean>;
  loginCaptcha?(form: BrowserLoginForm): Promise<Uint8Array>;
  login?(form: BrowserLoginForm, credentials: BrowserLoginCredentials, signal?: AbortSignal): Promise<{ submitted: boolean; verificationRequired: boolean }>;
};
export type BrowserProviderAdapter = {
  configured(): boolean;
  configurationMessage: string;
  createProfile(ownerKey: string): Promise<string | null>;
  deleteProfile(profileId: string, ownerKey: string): Promise<void>;
  inspect(sessionId: string, signal?: AbortSignal): Promise<BrowserProviderInfo>;
  find(metadata: Record<string, string>, intent?: "close", signal?: AbortSignal): Promise<BrowserProviderInfo[]>;
  create(profileId: string | null, metadata: Record<string, string>): Promise<BrowserProviderHandle>;
  connect(sessionId: string): Promise<BrowserProviderHandle>;
  close(sessionId: string, ownerKey?: string, signal?: AbortSignal): Promise<void | { profileSaved: boolean }>;
  recordActivity?(sessionId: string, at: Date): Promise<void>;
};
type RuntimeOptions = {
  store: BrowserStore;
  clearSteelLogins?: (email: string, agentId: string) => Promise<void>;
  providers: Record<BrowserProvider, BrowserProviderAdapter>;
  now?: () => Date;
  compress?: (image: Uint8Array) => Promise<Buffer>;
  resolveHost?: (hostname: string) => Promise<string[]>;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  unschedule?: (timer: ReturnType<typeof setTimeout>) => void;
};

export function browserOwnerKey(email: string, agentId: string): string {
  return createHash("sha256").update(`${email.trim().toLowerCase()}\0${agentId}`).digest("hex");
}
function checkInput(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
  if (!email.trim() || !UUID.test(agentId) || !browserProviderSchema.safeParse(provider).success) throw new BrowserRuntimeError("This agent browser is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
  if (signal?.aborted) throw new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
  assertBrowserTaskContext(email, agentId, provider);
}
function safeError(error: unknown): BrowserRuntimeError {
  if (error instanceof BrowserRuntimeError) return error;
  if (error instanceof Error && error.message === "BROWSER_AGENT_NOT_FOUND") return new BrowserRuntimeError("This agent is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
  if (error instanceof Error && error.message === "BROWSER_LEASE_LOST") return new BrowserRuntimeError("Browser work changed in another request. Refresh before continuing.", 409, "BROWSER_BUSY");
  const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
  if (status === 401 || status === 403) return new BrowserRuntimeError("The browser provider rejected the server configuration. Check its API key.", 503, "BROWSER_AUTH_FAILED");
  if (status === 402) return new BrowserRuntimeError("The browser provider rejected the request because of insufficient credits. Add credits or choose local Playwright.", 402, "BROWSER_CREDITS_REQUIRED");
  if (status === 429) return new BrowserRuntimeError("The browser provider temporarily limited requests. Wait a minute, then retry. Close an unused cloud browser if its active-session limit was reached.", 429, "BROWSER_LIMIT_REACHED");
  if (status === 404) return new BrowserRuntimeError("This browser session no longer exists. Reopen the browser to reuse its saved profile.", 410, "BROWSER_EXPIRED");
  return new BrowserRuntimeError("The browser request could not be confirmed. Check its status before repeating an action.", 503, "BROWSER_PROVIDER_ERROR");
}
export function isPublicBrowserAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(ip) === 6) {
    if (ip.startsWith("::ffff:")) return isPublicBrowserAddress(ip.slice(7));
    return !["::", "::1"].includes(ip) && !/^f[cd]|^fe[89ab]|^ff/.test(ip);
  }
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split(".").map(Number);
  return a !== 0 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 198 && (b === 18 || b === 19)) && a < 224;
}
export async function validateBrowserUrl(value: string, resolveHost = async (host: string) => (await lookup(host, { all: true })).map(item => item.address)): Promise<string> {
  let url: URL;
  try { url = new URL(value); } catch { throw new BrowserRuntimeError("Enter a complete public website URL.", 400, "BROWSER_INVALID_URL"); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.port && !["80", "443"].includes(url.port)) || host === "localhost" || (!host.includes(".") && !isIP(host)) || /\.(localhost|local|internal|test|invalid)$/.test(host)) throw new BrowserRuntimeError("Use a public HTTP or HTTPS website without credentials or custom ports.", 400, "BROWSER_INVALID_URL");
  let addresses: string[];
  try { addresses = isIP(host) ? [host] : await resolveHost(host); } catch { throw new BrowserRuntimeError("This website could not be resolved. Check its URL.", 400, "BROWSER_INVALID_URL"); }
  if (!addresses.length || addresses.some(address => !isPublicBrowserAddress(address))) throw new BrowserRuntimeError("Private and local network addresses are unavailable in the agent browser.", 400, "BROWSER_PRIVATE_URL");
  return url.href;
}
export async function compressBrowserScreenshot(image: Uint8Array): Promise<Buffer> {
  if (!image.byteLength || image.byteLength > 8 * 1024 * 1024) throw new BrowserRuntimeError("The browser screenshot is unavailable.", 502, "BROWSER_SCREENSHOT_INVALID");
  for (const width of [1280, 1000, 800, 640]) {
    for (const quality of [78, 55, 35]) {
      const jpeg = await sharp(image, { limitInputPixels: 16_000_000 }).resize({ width, height: 800, fit: "inside", withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
      if (jpeg.byteLength <= MAX_SCREENSHOT_BYTES) return jpeg;
    }
  }
  throw new BrowserRuntimeError("The screenshot could not fit the preview limit.", 502, "BROWSER_SCREENSHOT_INVALID");
}

export function createBrowserRuntime(options: RuntimeOptions) {
  const { store, providers } = options;
  const now = options.now ?? (() => new Date());
  const compress = options.compress ?? compressBrowserScreenshot;
  const schedule = options.schedule ?? setTimeout;
  const unschedule = options.unschedule ?? clearTimeout;
  const handles = new Map<string, BrowserProviderHandle>();
  const viewers = new Map<string, string | null>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const closeDeadlines = new Map<string, Date>();
  const pendingClosures = new Set<string>();
  const key = (email: string, agentId: string, provider: BrowserProvider) => `${browserOwnerKey(email, agentId)}:${provider}`;
  const metadata = (email: string, agentId: string, creation?: string) => ({ app: "aevlo-browser", owner: browserOwnerKey(email, agentId), userEmail: email.trim().toLowerCase(), agentId, ...(creation ? { creation } : {}) });
  const own = (info: BrowserProviderInfo, email: string, agentId: string) => {
    const expected = metadata(email, agentId);
    if (info.metadata.app !== expected.app || info.metadata.owner !== expected.owner) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
  };
  const session = (record: BrowserRecord | null, provider: BrowserProvider, status: BrowserStatus, message: string, viewerUrl?: string | null): BrowserSession => {
    const terminal = status === "stopped" || status === "expired";
    const closedSessionId = terminal ? record?.sessionId ?? record?.closedSessionId : null;
    return {
      provider, status, sessionId: terminal ? null : record?.sessionId ?? null,
      viewerUrl: status === "running" ? viewerUrl === undefined ? viewers.get(key(record!.userEmail, record!.agentId, provider)) ?? null : viewerUrl : null,
      startedAt: record?.startedAt?.toISOString() ?? null, lastActivityAt: record?.lastActivityAt?.toISOString() ?? null,
      ...(closedSessionId ? { closedSessionId, closeReason: record?.sessionId ? "unknown" as const : record?.closeReason ?? "unknown" as const } : {}),
      idleTimeoutSeconds: BROWSER_IDLE_SECONDS, message,
      capabilities: ["browser", "screenshot", "mouse", "keyboard", "saved_login", ...(provider === "playwright" ? ["local_window"] : ["live_view"])],
    };
  };
  const closedMessage = (record: BrowserRecord | null) => record?.closeReason === "inactivity"
    ? `The browser closed after ${BROWSER_IDLE_SECONDS / 60} minutes without activity. Reopen it to continue with its saved login profile.`
    : record?.closeReason === "timeout"
      ? "The browser closed at its fixed session deadline. Reopen it to continue with its saved login profile."
      : "The browser is closed. Reopen it to reuse its saved login profile.";
  const forget = (email: string, agentId: string, provider: BrowserProvider, expectedSessionId?: string) => {
    const id = key(email, agentId, provider);
    const handle = handles.get(id);
    if (expectedSessionId && handle && handle.sessionId !== expectedSessionId) return;
    handles.delete(id); viewers.delete(id); closeDeadlines.delete(id);
    const timer = timers.get(id); if (timer) unschedule(timer); timers.delete(id);
  };
  async function withLease<T>(email: string, agentId: string, provider: BrowserProvider, signal: AbortSignal | undefined, run: (lease: BrowserLease, save: (patch: BrowserRecordPatch) => Promise<BrowserRecord>) => Promise<T>): Promise<T> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) throw new BrowserRuntimeError(providers[provider].configurationMessage, 503, "BROWSER_NOT_CONFIGURED");
    let lease: BrowserLease | null = null;
    let renewal: ReturnType<typeof setTimeout> | undefined;
    let renewalWork: Promise<void> | undefined;
    let leaseFailure: unknown;
    let ended = false;
    try {
      lease = await store.acquire(email, agentId, provider);
      if (!lease) throw new BrowserRuntimeError("Another request is using this browser. Try again shortly.", 409, "BROWSER_BUSY");
      const renew = () => {
        if (!store.renew || ended) return;
        renewal = schedule(() => {
          renewalWork = store.renew(email, agentId, provider, lease!.leaseId).then(() => { if (!ended) renew(); }).catch(error => { leaseFailure = error; });
        }, 60_000);
        renewal.unref?.();
      };
      renew();
      checkInput(email, agentId, provider, signal);
      const result = await run(lease, async patch => {
        checkInput(email, agentId, provider, signal);
        if (renewalWork) await renewalWork;
        if (leaseFailure) throw new Error("BROWSER_LEASE_LOST");
        const record = await store.save(email, agentId, provider, lease!.leaseId, patch); lease!.record = record;
        if (patch.lastActivityAt && record.sessionId) await providers[provider].recordActivity?.(record.sessionId, patch.lastActivityAt);
        return record;
      });
      if (leaseFailure) throw new Error("BROWSER_LEASE_LOST");
      checkInput(email, agentId, provider, signal);
      return result;
    } catch (error) { throw safeError(error); }
    finally { ended = true; if (renewal) unschedule(renewal); if (renewalWork) await renewalWork; if (lease) await store.release(email, agentId, provider, lease.leaseId); }
  }
  async function closeOwnedSession(email: string, agentId: string, provider: BrowserProvider, sessionId: string, signal?: AbortSignal) {
    let info: BrowserProviderInfo;
    try { info = await providers[provider].inspect(sessionId, signal); }
    catch (error) {
      const failure = safeError(error);
      if (failure.code !== "BROWSER_EXPIRED" && !(provider === "steel" && ["BROWSER_CLOSE_PENDING", "BROWSER_LIMIT_REACHED"].includes(failure.code))) throw error;
      // Explicit Close can release a paid session even when listing is throttled.
      // The durable adapter still proves ownership before sending its DELETE.
      if (provider === "steel") {
        const result = await providers[provider].close(sessionId, browserOwnerKey(email, agentId), signal);
        return { profileSaved: result?.profileSaved !== false, wasRunning: false };
      }
      return { profileSaved: false, wasRunning: false };
    }
    own(info, email, agentId);
    if (info.state === "running" || provider === "steel") {
      const wasRunning = info.state === "running";
      const result = await providers[provider].close(sessionId, browserOwnerKey(email, agentId), signal);
      return { profileSaved: result?.profileSaved !== false, wasRunning };
    }
    return { profileSaved: false, wasRunning: false };
  }
  function arm(email: string, agentId: string, provider: BrowserProvider, activityAt: Date) {
    const id = key(email, agentId, provider);
    const previous = timers.get(id); if (previous) unschedule(previous);
    const absoluteDeadline = closeDeadlines.get(id)?.getTime() ?? Infinity;
    const delay = Math.max(1, Math.min(activityAt.getTime() + BROWSER_IDLE_SECONDS * 1000, absoluteDeadline) - now().getTime());
    const timer = schedule(() => runOutsideBrowserTaskContext(() => {
      timers.delete(id);
      void withLease(email, agentId, provider, undefined, async (lease, save) => {
        const record = lease.record;
        if (!record.sessionId || record.status !== "running") { forget(email, agentId, provider); return; }
        const last = record.lastActivityAt ?? record.startedAt ?? new Date(0);
        if (now().getTime() - last.getTime() < BROWSER_IDLE_SECONDS * 1000 && now().getTime() < (closeDeadlines.get(id)?.getTime() ?? Infinity)) { arm(email, agentId, provider, last); return; }
        const closed = await closeOwnedSession(email, agentId, provider, record.sessionId);
        const idleDeadline = last.getTime() + BROWSER_IDLE_SECONDS * 1000;
        const closeReason = !closed.wasRunning ? "unknown" : idleDeadline <= (closeDeadlines.get(id)?.getTime() ?? Infinity) ? "inactivity" : "timeout";
        await save({ sessionId: null, status: "stopped", creationKey: null, closedSessionId: record.sessionId, closeReason }); forget(email, agentId, provider);
      }).catch(() => {
        // A short operation may own the fence at the deadline. Retry the close,
        // retaining its original deadline rather than counting polling as activity.
        const retry = schedule(() => arm(email, agentId, provider, new Date(0)), 5000);
        retry.unref?.(); timers.set(id, retry);
      });
    }), delay);
    timer.unref?.(); timers.set(id, timer);
  }
  async function attach(handle: BrowserProviderHandle, email: string, agentId: string, provider: BrowserProvider) {
    const id = key(email, agentId, provider); handles.set(id, handle); viewers.set(id, await handle.viewer());
    // A local window can be closed directly while the workspace is minimized
    // or gone. A Steel transport disconnect alone does not mean its session ended.
    if (provider === "playwright" && store.observeClosed) handle.observeClose?.(() => runOutsideBrowserTaskContext(() => {
      if (handles.get(id) !== handle) return;
      void observedClosed({ userEmail: email, agentId, provider, sessionId: handle.sessionId })
        .catch(() => console.warn("[browser-summary] Could not save the closed session."));
    }));
    let lastManualActivity = 0;
    await handle.observeActivity?.(() => runOutsideBrowserTaskContext(() => {
      const time = now().getTime(); if (time - lastManualActivity < 2000) return; lastManualActivity = time;
      void withLease(email, agentId, provider, undefined, async (lease, save) => {
        if (lease.record.sessionId !== handle.sessionId || lease.record.status !== "running") return;
        const record = await save({ lastActivityAt: now() }); arm(email, agentId, provider, record.lastActivityAt!);
      }).catch(() => { /* The task's own dispatched action records activity while its fence is held. */ });
    }));
  }
  // A user can close the native Playwright window or the provider can end the
  // session while a task is still writing its last receipt. Do not compete for
  // that task's action lease. The store rechecks the occurrence on every retry.
  async function observedClosed(record: Pick<BrowserRecord, "userEmail" | "agentId" | "provider" | "sessionId" | "closedSessionId">) {
    const { userEmail, agentId, provider, sessionId } = record;
    if (!sessionId) return;
    forget(userEmail, agentId, provider, sessionId);
    const id = `${key(userEmail, agentId, provider)}:${sessionId}`;
    if (!store.observeClosed || record.closedSessionId === sessionId || pendingClosures.has(id)) return;
    pendingClosures.add(id);
    const persist = async () => {
      try {
        if (await store.observeClosed!(userEmail, agentId, provider, sessionId)) {
          pendingClosures.delete(id);
          return;
        }
        const retry = schedule(() => runOutsideBrowserTaskContext(() => {
          void persist().catch(() => console.warn("[browser-summary] Could not save the closed session."));
        }), 1500);
        retry.unref?.();
      } catch (error) { pendingClosures.delete(id); throw error; }
    };
    await persist();
  }
  async function getBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<BrowserSession> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) return session(null, provider, "not_configured", providers[provider].configurationMessage);
    let record: BrowserRecord | null = null;
    try {
      record = await store.read(email, agentId, provider);
      if (!record?.sessionId) return session(record, provider, record?.creationKey ? "starting" : "stopped", record?.creationKey ? "An earlier browser creation is being recovered. Reopen to check it." : record?.closedSessionId ? closedMessage(record) : "Open this agent's browser to continue with its saved website logins.");
      const info = await providers[provider].inspect(record.sessionId, signal); own(info, email, agentId);
      checkInput(email, agentId, provider, signal);
      const current = await store.read(email, agentId, provider);
      checkInput(email, agentId, provider, signal);
      // A close or replacement may settle while the provider read is pending.
      // Read its current durable status without claiming the worker's action lease.
      if (current?.sessionId !== record.sessionId) return getBrowserSession(email, agentId, provider, signal);
      record = current;
      if (info.state === "stopped" && info.sessionId === record.sessionId) await observedClosed(record);
      return session(record, provider, info.state, info.state === "running" ? (provider === "playwright" ? `The browser window is open on the computer running this app. It closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes.` : `Your cloud browser is running. It closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes or at its fixed session deadline. Routine cleanup can close it earlier, except during a secure sign-in handoff.`) : "The browser is closed. Reopen it to reuse its saved login profile.", info.viewerUrl);
    } catch (error) {
      const failure = safeError(error);
      if (provider === "steel" && failure.code === "BROWSER_CLOSE_PENDING") {
        // Retain an owner-scoped identity so a freshly loaded panel can retry
        // Close without reconnecting or exposing the quarantined live viewer.
        checkInput(email, agentId, provider, signal);
        return session(await store.read(email, agentId, provider), provider, "error", failure.message);
      }
      if (failure.code === "BROWSER_EXPIRED") {
        const current = await store.read(email, agentId, provider);
        checkInput(email, agentId, provider, signal);
        if (current?.sessionId !== record?.sessionId) return getBrowserSession(email, agentId, provider, signal);
        if (record?.sessionId) await observedClosed(record);
        return session(current, provider, "stopped", failure.message);
      }
      throw failure;
    }
  }
  async function ready(email: string, agentId: string, provider: BrowserProvider, lease: BrowserLease, save: (patch: BrowserRecordPatch) => Promise<BrowserRecord>, signal?: AbortSignal, reconnect = false, expectedSessionId?: string) {
    const adapter = providers[provider]; let record = lease.record; let handle: BrowserProviderHandle | undefined;
    if (expectedSessionId && record.sessionId !== expectedSessionId)
      throw new BrowserRuntimeError("The browser session changed. Check the current page first.", 409, "BROWSER_SESSION_CHANGED");
    if (record.sessionId) {
      let info: BrowserProviderInfo;
      try { info = await adapter.inspect(record.sessionId); }
      catch (error) { if (safeError(error).code !== "BROWSER_EXPIRED") throw error; info = { sessionId: record.sessionId, state: "stopped", metadata: metadata(email, agentId), startedAt: record.startedAt ?? now() }; }
      own(info, email, agentId);
      if (info.closeAt) closeDeadlines.set(key(email, agentId, provider), info.closeAt);
      if (info.state === "running") {
        const cached = handles.get(key(email, agentId, provider));
        handle = !reconnect && cached?.sessionId === record.sessionId ? cached : await adapter.connect(record.sessionId);
      }
      else { if (provider === "steel") await closeOwnedSession(email, agentId, provider, record.sessionId); forget(email, agentId, provider); record = await save({ sessionId: null, creationKey: null, status: "stopped", closedSessionId: record.sessionId, closeReason: "unknown" }); }
    }
    if (expectedSessionId && handle?.sessionId !== expectedSessionId)
      throw new BrowserRuntimeError("The selected browser session ended.", 409, "BROWSER_SESSION_CHANGED");
    if (!handle) {
      if (!record.profileId) record = await save({ profileId: await adapter.createProfile(browserOwnerKey(email, agentId)) });
      if (record.creationKey) {
        const found = await adapter.find(metadata(email, agentId, record.creationKey));
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier browser creation could not be confirmed. Refresh later before starting another session.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId);
        if (found[0].closeAt) closeDeadlines.set(key(email, agentId, provider), found[0].closeAt);
        record = await save({ sessionId: found[0].sessionId, ...(found[0].profileId ? { profileId: found[0].profileId } : {}), status: found[0].state, startedAt: found[0].startedAt });
        if (found[0].state !== "running") { record = await save({ sessionId: null, creationKey: null, status: "stopped", closedSessionId: found[0].sessionId, closeReason: "unknown" }); }
        else handle = await adapter.connect(found[0].sessionId);
      }
      if (!handle) {
        record = await save({ creationKey: randomUUID(), status: "starting" }); checkInput(email, agentId, provider, signal);
        try { handle = await adapter.create(record.profileId, metadata(email, agentId, record.creationKey!)); }
        catch (error) {
          const failure = safeError(error);
          if (["BROWSER_AUTH_FAILED", "BROWSER_CREDITS_REQUIRED", "BROWSER_LIMIT_REACHED", "BROWSER_LOCAL_UNAVAILABLE", "BROWSER_CREATE_REJECTED"].includes(failure.code)) await save({ creationKey: null, status: "stopped" });
          throw error;
        }
        // Save the provider identity before connecting the viewer or dispatching
        // an action, so a network failure can recover the same billable session.
        record = await save({ sessionId: handle.sessionId, ...(handle.profileId ? { profileId: handle.profileId } : {}), startedAt: now(), lastActivityAt: now(), status: "running", closedSessionId: null, closeReason: null });
        if (handle.closeAt) closeDeadlines.set(key(email, agentId, provider), handle.closeAt);
        arm(email, agentId, provider, record.lastActivityAt!);
      }
    }
    checkInput(email, agentId, provider, signal);
    await attach(handle, email, agentId, provider);
    record = await save({ status: "running", creationKey: null, ...(handle.profileId ? { profileId: handle.profileId } : {}), lastActivityAt: now(), closedSessionId: null, closeReason: null }); arm(email, agentId, provider, record.lastActivityAt!);
    return record;
  }
  async function startBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal, expectedSessionId?: string) {
    return withLease(email, agentId, provider, signal, async (lease, save) => session(await ready(email, agentId, provider, lease, save, signal, false, expectedSessionId), provider, "running", provider === "playwright" ? "The browser is open in a separate window on the app server computer. Website logins are saved for this agent." : "Your cloud browser is ready. Website logins are saved for this agent."));
  }
  async function reconnectBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    if (provider === "steel") {
      // The worker may own browser actions in another process. Its live player
      // only needs an owned provider snapshot, never CDP or an execution lease.
      const browser = await getBrowserSession(email, agentId, provider, signal);
      if (browser.status === "not_configured") throw new BrowserRuntimeError(browser.message, 503, "BROWSER_NOT_CONFIGURED");
      if (browser.status === "error") throw new BrowserRuntimeError(browser.message, 409, "BROWSER_CLOSE_PENDING");
      if (!browser.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      if (browser.status !== "running") throw new BrowserRuntimeError(browser.message, 410, "BROWSER_EXPIRED");
      if (!browser.viewerUrl) throw new BrowserRuntimeError("The Steel live view is unavailable. Refresh its status before trying again.", 502, "BROWSER_VIEWER_INVALID");
      return { ...browser, message: "The cloud live view is ready. The agent can continue using this browser." };
    }
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (!lease.record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      return session(await ready(email, agentId, provider, lease, save, signal, true), provider, "running", "The browser connection is ready with this agent's saved profile.");
    });
  }
  async function closeBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal, expectedSessionId?: string) {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (expectedSessionId && lease.record.sessionId !== expectedSessionId)
        throw new BrowserRuntimeError("The browser session changed. Refresh before closing it.", 409, "BROWSER_SESSION_CHANGED");
      if (lease.record.creationKey && !lease.record.sessionId) {
        const found = await providers[provider].find(metadata(email, agentId, lease.record.creationKey), "close", signal);
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier creation is unconfirmed. Refresh before closing or replacing it.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId); await save({ sessionId: found[0].sessionId, ...(found[0].profileId ? { profileId: found[0].profileId } : {}) });
      }
      const hadSession = Boolean(lease.record.sessionId);
      const closedSessionId = lease.record.sessionId;
      const profileSaved = hadSession ? (await closeOwnedSession(email, agentId, provider, lease.record.sessionId!, signal)).profileSaved : false;
      const record = await save({ sessionId: null, creationKey: null, status: "stopped", ...(closedSessionId ? { closedSessionId, closeReason: "closed" } : {}) }); forget(email, agentId, provider);
      return session(record, provider, "stopped", !hadSession ? "The browser is already closed. Its saved login profile has been kept."
        : provider === "steel" && !profileSaved ? "The browser is closed. Steel did not confirm saving its latest login changes." : "The browser is closed and its login profile is saved.");
    });
  }
  async function resetBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal, expectedSessionId?: string | null) {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      // A reset confirmed from an idle panel must not recover and close a new
      // browser that started before this request acquired the lease.
      const { sessionId, creationKey, status } = lease.record;
      if (expectedSessionId !== undefined && (sessionId !== expectedSessionId ||
          expectedSessionId === null && (creationKey || status === "starting" || status === "running")))
        throw new BrowserRuntimeError("The browser session changed. Refresh before resetting its profile.", 409, "BROWSER_SESSION_CHANGED");
      if (lease.record.creationKey && !lease.record.sessionId) {
        const found = await providers[provider].find(metadata(email, agentId, lease.record.creationKey), "close", signal);
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier creation is unconfirmed. Refresh before replacing it.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId); await save({ sessionId: found[0].sessionId, ...(found[0].profileId ? { profileId: found[0].profileId } : {}) });
      }
      const closedSessionId = lease.record.sessionId;
      if (closedSessionId) await closeOwnedSession(email, agentId, provider, closedSessionId, signal);
      if (provider === "steel") await options.clearSteelLogins?.(email, agentId);
      if (lease.record.profileId) await providers[provider].deleteProfile(lease.record.profileId, browserOwnerKey(email, agentId));
      const record = await save({ profileId: null, sessionId: null, creationKey: null, status: "stopped", startedAt: null, lastActivityAt: null, ...(closedSessionId ? { closedSessionId, closeReason: "closed" } : {}) });
      forget(email, agentId, provider);
      return session(record, provider, "stopped", "The saved browser profile was reset. Reopen the browser and sign in again.");
    });
  }
  async function performBrowserAction(email: string, agentId: string, provider: BrowserProvider, input: BrowserAction, signal?: AbortSignal, binding?: ResolvedRoutineBrowserBinding, expectedSessionId?: string): Promise<BrowserActionResult & { confirmationVerified?: boolean }> {
    const parsed = browserActionSchema.safeParse(input);
    if (!parsed.success) throw new BrowserRuntimeError("This browser action is invalid.", 400, "BROWSER_INVALID_ACTION");
    const action = parsed.data;
    if (action.type === "open_url") action.url = await validateBrowserUrl(action.url, options.resolveHost);
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (expectedSessionId && lease.record.sessionId !== expectedSessionId)
        throw new BrowserRuntimeError("The browser session changed. Refresh before opening the page.", 409, "BROWSER_SESSION_CHANGED");
      if (!lease.record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      const info = await providers[provider].inspect(lease.record.sessionId, signal); own(info, email, agentId);
      if (info.state !== "running") throw new BrowserRuntimeError("The browser is closed. Reopen it before continuing.", 409, "BROWSER_STOPPED");
      const handle = handles.get(key(email, agentId, provider));
      if (!handle || info.sessionId !== lease.record.sessionId || handle.sessionId !== lease.record.sessionId) throw new BrowserRuntimeError("Reconnect this browser before continuing.", 409, "BROWSER_RECONNECT_REQUIRED");
      let image: BrowserActionResult["image"]; let text: PageText | undefined;
      checkInput(email, agentId, provider, signal);
      if (action.type === "screenshot") {
        const jpeg = await compress(await handle.screenshot()); const size = await sharp(jpeg).metadata();
        if (jpeg.length > MAX_SCREENSHOT_BYTES || !size.width || !size.height || size.width > 1600 || size.height > 1600) throw new BrowserRuntimeError("The screenshot exceeds its preview bounds.", 502, "BROWSER_SCREENSHOT_INVALID");
        image = { mimeType: "image/jpeg", data: jpeg.toString("base64"), width: size.width, height: size.height };
      } else if (action.type === "read_page") text = await handle.read(signal, binding);
      else if (action.type !== "heartbeat") await handle.action(action);
      checkInput(email, agentId, provider, signal);
      const record = await save({ lastActivityAt: now() }); arm(email, agentId, provider, record.lastActivityAt!);
      return { type: action.type, message: action.type === "heartbeat" ? "Browser activity saved." : "Browser action completed.", ...(action.type === "open_url" ? { url: action.url } : {}), ...(image ? { image } : {}), ...(text ?? {}), session: session(record, provider, "running", "Your browser is running.") };
    });
  }
  async function verifyBrowserConfirmation(email: string, agentId: string, provider: BrowserProvider,
    binding: ResolvedRoutineBrowserBinding, signal?: AbortSignal): Promise<{ verified: boolean; url: string }> {
    const result = await performBrowserAction(email, agentId, provider, { type: "read_page" }, signal, binding);
    // Exact URL comparison happens inside the adapter before query redaction.
    // Providers that cannot verify their own atomic snapshot fail closed.
    return { verified: result.confirmationVerified === true, url: publicBrowserNavigationUrl(result.url) };
  }
  async function captureBrowserPreview(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<Buffer | null> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) return null;
    try {
      const record = await store.read(email, agentId, provider);
      if (!record?.sessionId || record.status !== "running") return null;
      const info = await providers[provider].inspect(record.sessionId, signal); own(info, email, agentId);
      const id = key(email, agentId, provider), handle = handles.get(id);
      if (info.state !== "running" || info.sessionId !== record.sessionId || handle?.sessionId !== record.sessionId) return null;
      checkInput(email, agentId, provider, signal);
      const jpeg = await compress(await handle.screenshot());
      checkInput(email, agentId, provider, signal);
      const current = await store.read(email, agentId, provider);
      checkInput(email, agentId, provider, signal);
      return current?.sessionId === record.sessionId && current.status === "running" && handles.get(id) === handle ? jpeg : null;
    } catch (error) { if (safeError(error).code === "BROWSER_EXPIRED") return null; throw safeError(error); }
  }
  async function observeCurrentBrowserPage(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<BrowserLoginPage | null> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) return null;
    try {
      const record = await store.read(email, agentId, provider);
      if (!record?.sessionId || record.status !== "running") return null;
      const info = await providers[provider].inspect(record.sessionId, signal); own(info, email, agentId);
      const handleKey = key(email, agentId, provider), handle = handles.get(handleKey);
      if (info.state !== "running" || info.sessionId !== record.sessionId || !handle || handle.sessionId !== record.sessionId) return null;
      checkInput(email, agentId, provider, signal);
      // Atomic DOM observation only: no connection, navigation, activity update,
      // operation lease or timer renewal, even while another task owns actions.
      const page = await handle.read(signal);
      const observedAt = now().toISOString();
      checkInput(email, agentId, provider, signal);
      const current = await store.read(email, agentId, provider);
      if (!current || current.sessionId !== record.sessionId || current.status !== "running" || handles.get(handleKey) !== handle) return null;
      const currentInfo = await providers[provider].inspect(record.sessionId, signal); own(currentInfo, email, agentId);
      checkInput(email, agentId, provider, signal);
      if (currentInfo.state !== "running" || currentInfo.sessionId !== record.sessionId) return null;
      return sanitizeBrowserPageObservation({ ...page, observedAt });
    } catch (error) {
      checkInput(email, agentId, provider, signal);
      if (["BROWSER_EXPIRED", "BROWSER_STOPPED"].includes(safeError(error).code)) return null;
      throw safeError(error);
    }
  }
  async function revealBrowserLoginForm(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<boolean> {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      const record = lease.record;
      if (!record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
      if (info.state !== "running") throw new BrowserRuntimeError("The browser is closed.", 409, "BROWSER_STOPPED");
      const handle = handles.get(key(email, agentId, provider));
      if (!handle?.revealLogin) return false;
      checkInput(email, agentId, provider, signal);
      const opened = await handle.revealLogin(signal);
      checkInput(email, agentId, provider, signal);
      if (opened) { const updated = await save({ lastActivityAt: now() }); arm(email, agentId, provider, updated.lastActivityAt!); }
      return opened;
    });
  }
  const login = createBrowserLoginManager(async (email, agentId, provider, signal, run) => withLease(email, agentId, provider, signal, async (lease, save) => {
    const record = lease.record;
    if (!record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
    const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
    if (info.state !== "running") throw new BrowserRuntimeError("The browser is closed. Reopen it before signing in.", 409, "BROWSER_STOPPED");
    const handle = handles.get(key(email, agentId, provider));
    if (!handle?.loginForm || !handle.login) throw new BrowserRuntimeError("Reconnect this browser before signing in.", 409, "BROWSER_RECONNECT_REQUIRED");
    const result = await run({ session: session(record, provider, "running", "Your browser is running."), readForm: () => handle.loginForm!(),
      // Redact submitted values in the login manager before applying text bounds.
      readPage: async () => ({ ...await handle.read(signal), observedAt: now().toISOString() }),
      captureCaptcha: handle.loginCaptcha ? (form) => handle.loginCaptcha!(form) : undefined, submit: (form, values) => handle.login!(form, values, signal) });
    checkInput(email, agentId, provider, signal);
    const updated = await save({ lastActivityAt: now() }); arm(email, agentId, provider, updated.lastActivityAt!);
    return result;
  }), () => now().getTime());
  async function observeMonitorPage(email: string, agentId: string, config: MonitorConfig, expectedSessionId: string, signal: AbortSignal): Promise<unknown> {
    return withLease(email, agentId, config.provider, signal, async (lease, save) => {
      checkInput(email, agentId, config.provider, signal);
      if (lease.record.sessionId !== expectedSessionId) throw new BrowserRuntimeError("The observation session was replaced.", 409, "MONITOR_SESSION_REPLACED");
      const info = await providers[config.provider].inspect(expectedSessionId, signal); own(info, email, agentId);
      const handle = handles.get(key(email, agentId, config.provider));
      if (info.state !== "running" || info.sessionId !== expectedSessionId || handle?.sessionId !== expectedSessionId || !handle.observeMonitor)
        throw new BrowserRuntimeError("The selected provider cannot collect this monitor.", 409, "MONITOR_BROWSER_UNAVAILABLE");
      const snapshot = await handle.observeMonitor(config, signal);
      checkInput(email, agentId, config.provider, signal);
      await save({ lastActivityAt: now() });
      return snapshot;
    });
  }
  return { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, verifyBrowserConfirmation, observeMonitorPage, captureBrowserPreview, observeCurrentBrowserPage, revealBrowserLoginForm, prepareBrowserLogin: login.prepare, submitBrowserLogin: login.submit, captureBrowserLoginCaptcha: login.captureCaptcha };
}

const KEY_MAP: Record<string, string> = { Return: "Enter", BackSpace: "Backspace", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Page_Up: "PageUp", Page_Down: "PageDown", "ctrl+a": "Control+A", "ctrl+c": "Control+C", "ctrl+v": "Control+V", "ctrl+l": "Control+L", "ctrl+t": "Control+T", "ctrl+w": "Control+W" };
type Connected = { context: BrowserContext; browser?: Browser; profileId?: string; metadata: Record<string, string>; startedAt: Date; activity?: () => void; activityInstalled?: boolean; closeListener?: () => void;
  redactLogin?: (value: string) => string };
// Runtime versions can change while local Chromium still owns its profile.
// Reconnect to those same contexts after a module reload instead of launching
// a second browser against an already locked profile.
const connectionState = globalThis as typeof globalThis & { aevloBrowserConnections?: Map<string, Connected> };
const connected = connectionState.aevloBrowserConnections ?? new Map<string, Connected>();
connectionState.aevloBrowserConnections = connected;
async function currentPage(entry: Connected, allowCreate = true): Promise<Page> {
  const pages = entry.context.pages().filter(page => !page.isClosed());
  const page = pages.at(-1);
  if (page) return page;
  if (!allowCreate) throw new BrowserRuntimeError("The browser has no open page to read.", 409, "BROWSER_STOPPED");
  return await entry.context.newPage();
}
function checkPageReadSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
}
async function boundedPageRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  checkPageReadSignal(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED"));
    signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => reject(new BrowserRuntimeError("The page read did not complete in time. Check the current page before continuing.", 503, "BROWSER_PROVIDER_ERROR")), 10_000);
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => { checkPageReadSignal(signal); return read(); }), interrupted]);
    checkPageReadSignal(signal);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}
function retryablePageRead(error: unknown, page: Page | undefined, entry: Connected): boolean {
  if (!(error instanceof Error)) return false;
  try {
    if (entry.browser?.isConnected() === false || entry.context.browser()?.isConnected() === false) return false;
    if (!entry.context.pages().some(current => !current.isClosed())) return false;
    if (/Execution context was destroyed|Cannot find context with specified id|Cannot find execution context|Execution context is not available/i.test(error.message)) return true;
    // A closed target is recoverable only when that page really closed and
    // another page already exists. Never recreate or navigate as read recovery.
    return !!page?.isClosed() && /Target page, context or browser has been closed|Target closed|Page closed/i.test(error.message);
  } catch { return false; }
}
async function waitForPageReadRetry(delay: number, signal?: AbortSignal) {
  checkPageReadSignal(signal);
  await new Promise<void>((resolve, reject) => {
    const finish = () => { signal?.removeEventListener("abort", cancel); resolve(); };
    const timer = setTimeout(finish, delay);
    const cancel = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); reject(new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED")); };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}
async function installNetworkPolicy(context: BrowserContext) {
  await context.route("**/*", async route => {
    const value = route.request().url();
    try { await validateBrowserUrl(value); await route.continue(); } catch { await route.abort("blockedbyclient"); }
  });
  await context.routeWebSocket("**/*", async socket => {
    try { const url = new URL(socket.url()); url.protocol = url.protocol === "wss:" ? "https:" : "http:"; await validateBrowserUrl(url.href); socket.connectToServer(); }
    catch { socket.close(); }
  });
}
function adaptConnected(sessionId: string, viewer: () => Promise<string | null>): BrowserProviderHandle {
  const entry = connected.get(sessionId)!;
  return {
    sessionId, viewer,
    observeMonitor: (config, signal) => observeMonitorDocument(entry.context, config, signal, validateBrowserUrl),
    async screenshot() {
      const page = await currentPage(entry);
      // Input masks cannot hide credentials echoed into ordinary page text.
      if (entry.redactLogin) {
        const visible = await page.locator("body").innerText({ timeout: 5000 });
        if (entry.redactLogin(visible) !== visible) throw new BrowserRuntimeError("Use the live browser to review this private page.", 409, "BROWSER_PRIVATE_PAGE");
      }
      // Values entered through the secure handoff stay out of model-facing screenshots.
      return await page.screenshot({ type: "jpeg", quality: 78, timeout: 15_000, mask: [page.locator('input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, [contenteditable="true"], [id*="captcha" i], [class*="captcha" i], img[alt*="captcha" i], img[src*="captcha" i], iframe[src*="captcha" i]')] });
    },
    async read(signal, binding) {
      for (let attempt = 0; ; attempt++) {
        checkPageReadSignal(signal);
        let page: Page | undefined;
        try {
          page = await currentPage(entry, false);
          const snapshot = await boundedPageRead(() => page!.locator("body").evaluate(body => {
            // One synchronous evaluation keeps all evidence in the same document
            // even when a login redirect arrives immediately after this read.
            const document = body.ownerDocument;
            const url = document.URL;
            const links: { url: string; label: string; modalTrigger: boolean }[] = []; const seen = new Set<string>();
            for (const anchor of document.querySelectorAll("a[href]")) {
              const rect = anchor.getBoundingClientRect(); if (!rect.width || !rect.height || getComputedStyle(anchor).visibility === "hidden") continue;
              const modalTrigger = [anchor.getAttribute("data-toggle"), anchor.getAttribute("data-bs-toggle")].some(value => value?.toLowerCase() === "modal");
              if (modalTrigger) continue;
              try {
                let destination = new URL((anchor as HTMLAnchorElement).href, url);
                if (/(^|\.)google\.[a-z.]+$/i.test(destination.hostname) && destination.pathname === "/url") { const target = destination.searchParams.get("q") || destination.searchParams.get("url"); if (target) destination = new URL(target); }
                if (!["http:", "https:"].includes(destination.protocol) || destination.username || destination.password || destination.port && !["80", "443"].includes(destination.port)) continue;
                if (seen.has(destination.href) || destination.href.length > 2048) continue;
                seen.add(destination.href); links.push({ url: destination.href, label: (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160), modalTrigger });
                if (links.length >= 80) break;
              } catch { /* Ignore non-web and malformed anchor URLs. */ }
            }
            return { url, title: document.title.slice(0, 500), text: (body as HTMLElement).innerText.slice(0, 16_000), links };
          }, undefined, { timeout: 10_000, signal }), signal);
          const redact = entry.redactLogin ?? ((value: string) => value);
          const seen = new Set<string>();
          const links = snapshot.links.map(link => ({ url: publicBrowserLinkUrl(link.url, snapshot.url, link.modalTrigger), label: link.label })).filter(link => {
            if (!link.url || seen.has(link.url) || redact(link.url) !== link.url) return false;
            link.label = redact(link.label);
            seen.add(link.url); return true;
          });
          const url = publicBrowserNavigationUrl(snapshot.url);
          return { url: redact(url) === url ? url : "", title: redact(snapshot.title), text: redact(snapshot.text), links,
            ...(binding ? { confirmationVerified: verifyRoutineBrowserConfirmation(binding, snapshot) } : {}) };
        } catch (error) {
          checkPageReadSignal(signal);
          if (attempt >= 2 || !retryablePageRead(error, page, entry)) throw error;
          await waitForPageReadRetry(120 * (attempt + 1), signal);
        }
      }
    },
    loginForm: async () => inspectBrowserLoginForm(await currentPage(entry)),
    revealLogin: async signal => revealBrowserLoginModal(await currentPage(entry), signal),
    loginCaptcha: async form => captureBrowserCaptchaImage(await currentPage(entry), form),
    login: async (form, values, signal) => {
      // Filter subsequent planner reads for the lifetime of this context.
      const previous = entry.redactLogin;
      const redact = browserLoginRedactor([values.username, values.password, values.captcha ?? ""]);
      entry.redactLogin = previous ? value => redact(previous(value)) : redact;
      return fillBrowserLoginForm(await currentPage(entry), form, values, signal);
    },
    async action(action) {
      const page = await currentPage(entry);
      switch (action.type) {
        case "open_url": await page.goto(action.url, { waitUntil: "domcontentloaded", timeout: 25_000 }); break;
        case "click": await page.mouse.click(action.x, action.y); break;
        case "type_text": await page.keyboard.insertText(action.text); break;
        case "press_key":
          if (action.key === "ctrl+t") { await entry.context.newPage(); break; }
          if (action.key === "ctrl+w") {
            // Closing Steel's last page can end the paid session immediately,
            // before verification or managed profile-saving cleanup can run.
            if (entry.context.pages().filter(candidate => !candidate.isClosed()).length <= 1)
              throw new BrowserRuntimeError("The current page has been kept open. Use Stop browser to close the browser session and save its login profile.", 409, "BROWSER_LAST_TAB_REQUIRED");
            await page.close(); break;
          }
          if (action.key === "F5") { await page.reload({ waitUntil: "domcontentloaded", timeout: 25_000 }); break; }
          await page.keyboard.press(KEY_MAP[action.key] ?? action.key); break;
        case "scroll": await page.mouse.wheel(0, (action.direction === "down" ? 1 : -1) * action.amount * 300); break;
      }
    },
    observeClose(callback) {
      if (entry.closeListener) entry.context.off("close", entry.closeListener);
      entry.closeListener = callback;
      if (entry.context.isClosed()) callback();
      else entry.context.once("close", callback);
    },
    async observeActivity(callback) {
      entry.activity = callback;
      if (entry.activityInstalled) return;
      entry.activityInstalled = true;
      // The activity binding lives in an isolated Chromium world. Website
      // scripts cannot call it to pretend that an idle browser has user input.
      const observe = `(() => { if (globalThis.__aevloInputObserved) return; globalThis.__aevloInputObserved = true; const watch = event => { if (event.isTrusted) globalThis.__aevloBrowserInput("input"); }; for (const event of ["pointerdown", "keydown", "wheel", "beforeinput"]) window.addEventListener(event, watch, { capture: true, passive: true }); })()`;
      const install = async (page: Page) => {
        const cdp = await entry.context.newCDPSession(page);
        await cdp.send("Runtime.addBinding", { name: "__aevloBrowserInput", executionContextName: "aevlo-browser-activity" });
        cdp.on("Runtime.bindingCalled", event => { if (event.name === "__aevloBrowserInput" && event.payload === "input") entry.activity?.(); });
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: observe, worldName: "aevlo-browser-activity" });
        const frames = await cdp.send("Page.getFrameTree");
        const world = await cdp.send("Page.createIsolatedWorld", { frameId: frames.frameTree.frame.id, worldName: "aevlo-browser-activity", grantUniveralAccess: false });
        await cdp.send("Runtime.evaluate", { expression: observe, contextId: world.executionContextId });
      };
      entry.context.on("page", page => { void install(page).catch(() => {}); });
      await Promise.all(entry.context.pages().map(page => install(page).catch(() => {})));
    },
  };
}

// Saved website profiles are runtime data, never deployment inputs.
function profileRoot(): string { return resolve(/* turbopackIgnore: true */ process.env.BROWSER_PROFILE_DIRECTORY?.trim() || resolve(process.cwd(), ".local-browser-profiles")); }
function localProfilePath(profileId: string, ownerKey: string): string {
  if (!/^[a-f0-9]{64}-[a-f0-9-]{36}$/.test(profileId) || !profileId.startsWith(`${ownerKey}-`)) throw new BrowserRuntimeError("This browser profile does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
  const root = profileRoot(); const destination = resolve(root, profileId); const rel = relative(root, destination);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new BrowserRuntimeError("The local profile path is invalid.", 403, "BROWSER_PROFILE_INVALID");
  return destination;
}
export const localPlaywrightProvider: BrowserProviderAdapter = {
  configured: () => process.env.BROWSER_LOCAL_ENABLED === "1" && !process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME,
  configurationMessage: "Local browser needs the app running on your PC with BROWSER_LOCAL_ENABLED=1. A cloud deployment cannot open a browser on your Windows PC.",
  async createProfile(ownerKey) {
    const id = `${ownerKey}-${randomUUID()}`; await mkdir(localProfilePath(id, ownerKey), { recursive: true }); return id;
  },
  async deleteProfile(profileId, ownerKey) {
    const destination = localProfilePath(profileId, ownerKey); const root = await realpath(/* turbopackIgnore: true */ profileRoot());
    const stat = await lstat(destination).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new BrowserRuntimeError("A linked profile cannot be reset automatically.", 409, "BROWSER_PROFILE_INVALID");
    const actual = await realpath(/* turbopackIgnore: true */ destination); const rel = relative(root, actual);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new BrowserRuntimeError("The profile is outside its configured directory.", 409, "BROWSER_PROFILE_INVALID");
    await rm(actual, { recursive: true, force: true });
  },
  async inspect(sessionId) {
    const entry = connected.get(sessionId);
    if (!entry) throw new BrowserRuntimeError("The local browser is closed. Reopen it to reuse its saved profile.", 410, "BROWSER_EXPIRED");
    return { sessionId, state: "running", metadata: entry.metadata, startedAt: entry.startedAt };
  },
  async find(metadata) {
    return [...connected.entries()].filter(([, entry]) => Object.entries(metadata).every(([key, value]) => entry.metadata[key] === value)).map(([sessionId, entry]) => ({ sessionId, state: "running" as const, metadata: entry.metadata, startedAt: entry.startedAt }));
  },
  async create(profileId, metadata) {
    if (!profileId) throw new BrowserRuntimeError("The local browser profile is unavailable. Reset it before reopening.", 409, "BROWSER_PROFILE_INVALID");
    const path = localProfilePath(profileId, metadata.owner); let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(path, {
        headless: false, viewport: { width: BROWSER_WIDTH, height: BROWSER_HEIGHT }, acceptDownloads: false,
        serviceWorkers: "block", timeout: 30_000, args: [`--window-size=${BROWSER_WIDTH},${BROWSER_HEIGHT}`],
      });
    } catch {
      throw new BrowserRuntimeError("The local browser could not start. Install its browser with npm run browser:install and keep this app running on your PC.", 503, "BROWSER_LOCAL_UNAVAILABLE");
    }
    const sessionId = `local-${randomUUID()}`;
    connected.set(sessionId, { context, metadata, startedAt: new Date() });
    context.on("close", () => connected.delete(sessionId));
    await installNetworkPolicy(context); await currentPage(connected.get(sessionId)!);
    return adaptConnected(sessionId, async () => null);
  },
  async connect(sessionId) { await this.inspect(sessionId); return adaptConnected(sessionId, async () => null); },
  async close(sessionId) { const entry = connected.get(sessionId); if (entry) await entry.context.close(); connected.delete(sessionId); },
};

// Do not retry an ambiguous browser creation: recover its durable identity instead.
const steel = () => new Steel({ steelAPIKey: process.env.STEEL_API_KEY?.trim(), maxRetries: 0, timeout: STEEL_REQUEST_TIMEOUT_MS });
async function connectSteel(item: SteelBrowserSession, metadata: Record<string, string>): Promise<BrowserProviderHandle> {
  let entry = connected.get(item.id);
  if (!entry || !entry.browser?.isConnected()) {
    const browser = await chromium.connectOverCDP(item.websocketUrl, { timeout: STEEL_REQUEST_TIMEOUT_MS });
    const context = browser.contexts()[0];
    if (!context) { await browser.close(); throw new BrowserRuntimeError("The Steel browser context is unavailable.", 502, "BROWSER_PROVIDER_ERROR"); }
    entry = { browser, context, metadata, profileId: item.profileId ?? undefined, startedAt: new Date(item.createdAt) };
    connected.set(item.id, entry);
    try {
      await restoreSteelSessionCookies(context, sessionCookieSnapshotStore, metadata.owner, item.profileId ?? undefined);
      await installNetworkPolicy(context); await currentPage(entry);
    }
    catch (error) { connected.delete(item.id); await browser.close().catch(() => {}); throw error; }
    browser.on("disconnected", () => { if (connected.get(item.id)?.browser === browser) connected.delete(item.id); });
  }
  return { ...adaptConnected(item.id, async () => steelLiveViewUrl(item.debugUrl)), ...(item.profileId ? { profileId: item.profileId } : {}) };
}
export const cloudSteelProvider = createSteelBrowserProvider({
  registry: steelBrowserRegistry,
  client: steel,
  configured: () => Boolean(process.env.STEEL_API_KEY?.trim()),
  connect: connectSteel,
  async prepareRelease(sessionId, signal, record) {
    if (signal?.aborted) return;
    let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined, finished = false;
    const permitted = () => !finished && !signal?.aborted;
    // Cookie capture and page flushing share the existing preparation limit.
    // A cleanup worker can attach to the exact owned browser after a restart,
    // without restoring an older snapshot into that live session.
    try {
      await Promise.race([
        (async () => {
          let entry = connected.get(sessionId), temporary: Browser | undefined;
          try {
            if (!entry?.browser?.isConnected()) {
              if (!record || record.sessionId !== sessionId || !record.profileId || !permitted()) return;
              const item = await steel().sessions.retrieve(sessionId, { timeout: 8000, maxRetries: 0, ...(signal ? { signal } : {}) });
              if (!permitted() || item.id !== sessionId || item.status !== "live" || item.profileId !== record.profileId ||
                item.metadata?.app !== "aevlo-browser" || item.metadata?.owner !== record.ownerKey || item.metadata?.creation !== record.creationKey) return;
              temporary = await chromium.connectOverCDP(steelCdpUrl(item.websocketUrl, sessionId), { timeout: 8000 });
              if (!permitted()) return;
              const context = temporary.contexts()[0]; if (!context) return;
              entry = { browser: temporary, context, profileId: record.profileId, metadata: { owner: record.ownerKey }, startedAt: record.createdAt };
            }
            if (record && (entry.metadata?.owner !== record.ownerKey || entry.profileId !== record.profileId)) return;
            await saveSteelSessionCookies(entry.context, sessionCookieSnapshotStore, entry.metadata?.owner, entry.profileId, permitted);
            if (permitted()) await Promise.allSettled(entry.context.pages().map(page => page.close({ runBeforeUnload: false })));
          } finally { if (temporary) await temporary.close().catch(() => {}); }
        })(),
        new Promise<void>(resolve => {
          abort = () => { finished = true; resolve(); };
          timer = setTimeout(abort, 10_000); timer.unref?.();
          signal?.addEventListener("abort", abort, { once: true });
          if (signal?.aborted) abort();
        }),
      ]);
    } finally { finished = true; if (timer) clearTimeout(timer); if (abort) signal?.removeEventListener("abort", abort); }
  },
  disconnect: async sessionId => { const entry = connected.get(sessionId); if (entry?.browser) await entry.browser.close().catch(() => {}); connected.delete(sessionId); },
  async withCleanupLease(row, run) {
    let lease: BrowserLease | null = null;
    try {
      try { lease = await agentBrowserStore.acquire(row.userEmail, row.agentId, "steel"); }
      catch (error) { if (!(error instanceof Error && error.message === "BROWSER_AGENT_NOT_FOUND")) throw error; }
      if (!lease) {
        // An absent agent has no active worker; its registry intentionally survives deletion.
        try { await agentBrowserStore.read(row.userEmail, row.agentId, "steel"); return false; }
        catch (error) { if (!(error instanceof Error && error.message === "BROWSER_AGENT_NOT_FOUND")) throw error; }
      }
      if (!row.orphaned && lease?.record.sessionId === row.sessionId && lease.record.status === "running") {
        const last = lease.record.lastActivityAt ?? lease.record.startedAt ?? row.createdAt;
        if (Date.now() - last.getTime() < BROWSER_IDLE_SECONDS * 1000 && row.state !== "closing" && (!row.expiresAt || row.expiresAt.getTime() - STEEL_CLOSE_MARGIN_MS > Date.now())) return false;
      }
      const cleanupAt = Date.now();
      const idleDeadline = (lease?.record.lastActivityAt ?? lease?.record.startedAt ?? row.createdAt).getTime() + BROWSER_IDLE_SECONDS * 1000;
      const absoluteDeadline = row.expiresAt ? row.expiresAt.getTime() - STEEL_CLOSE_MARGIN_MS : Infinity;
      const closeReason = row.state === "running" && lease?.record.status === "running" && !row.orphaned && Math.min(idleDeadline, absoluteDeadline) <= cleanupAt
        ? idleDeadline <= absoluteDeadline ? "inactivity" : "timeout" : "unknown";
      await run();
      if (lease?.record.sessionId === row.sessionId) await agentBrowserStore.save(row.userEmail, row.agentId, "steel", lease.leaseId, { sessionId: null, creationKey: null, status: "stopped", closedSessionId: row.sessionId, closeReason });
      return true;
    } finally { if (lease) await agentBrowserStore.release(row.userEmail, row.agentId, "steel", lease.leaseId); }
  },
});
const deleteSteelProfile = cloudSteelProvider.deleteProfile.bind(cloudSteelProvider);
cloudSteelProvider.deleteProfile = async (profileId, ownerKey) => {
  await deleteSteelProfile(profileId, ownerKey);
  // Failed snapshot deletion fails Reset visibly; reopening cannot silently
  // reuse an old login after a reset that was reported as successful.
  await sessionCookieSnapshotStore.delete(ownerKey, profileId);
};
export async function reconcileSteelBrowserSessions(limit = 2) { return cloudSteelProvider.reconcile(limit); }

export function browserProviderConfigured(provider: BrowserProvider): boolean {
  return browserProviderSchema.safeParse(provider).success && (provider === "playwright" ? localPlaywrightProvider : cloudSteelProvider).configured();
}

// A shared instance survives development hot reloads and prevents multiple
// process-local browser managers from fighting over a persistent local profile.
type Runtime = ReturnType<typeof createBrowserRuntime>;
// Next dev retains global state across module updates. A runtime created before
// credential handoff was added must never supply undefined login exports.
// Bump this for runtime behavior or changes to imported login dependencies;
// the login fingerprint covers that module's own functions and policies.
const RUNTIME_VERSION = 30;
const loginImplementation = [browserLoginImplementationFingerprint, createBrowserLoginManager, inspectBrowserLoginForm, revealBrowserLoginModal, captureBrowserCaptchaImage, fillBrowserLoginForm] as const;
const processRuntime = globalThis as typeof globalThis & {
  aevloBrowserRuntime?: Runtime;
  aevloBrowserRuntimeVersion?: number;
  aevloBrowserLoginImplementation?: typeof loginImplementation;
};
const cachedRuntime = processRuntime.aevloBrowserRuntime;
// Next evaluates the same login module in separate route bundles, producing new
// function objects. Compare their code as well as their identity so a CAPTCHA
// request does not replace the manager that holds its pending challenge. Changed
// login functions or private policies still rebuild handles and reconnect with
// the current detector.
const previousLoginImplementation = processRuntime.aevloBrowserLoginImplementation;
const sameLoginImplementation = previousLoginImplementation?.length === loginImplementation.length &&
  previousLoginImplementation.every((implementation, index) => {
    const current = loginImplementation[index];
    return implementation === current || typeof implementation === "function" && typeof current === "function" &&
      Function.prototype.toString.call(implementation) === Function.prototype.toString.call(current);
  });
const browserRuntime = cachedRuntime && processRuntime.aevloBrowserRuntimeVersion === RUNTIME_VERSION &&
  sameLoginImplementation &&
  typeof cachedRuntime.prepareBrowserLogin === "function" && typeof cachedRuntime.submitBrowserLogin === "function" && typeof cachedRuntime.captureBrowserLoginCaptcha === "function" && typeof cachedRuntime.verifyBrowserConfirmation === "function"
  ? cachedRuntime : createBrowserRuntime({ store: agentBrowserStore, providers: { playwright: localPlaywrightProvider, steel: cloudSteelProvider },
    clearSteelLogins: async (email, agentId) => (await import("@/db/private-logins")).forgetAgentSteelLogins(email, agentId) });
processRuntime.aevloBrowserRuntime = browserRuntime;
processRuntime.aevloBrowserRuntimeVersion = RUNTIME_VERSION;
processRuntime.aevloBrowserLoginImplementation = loginImplementation;
export const { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, verifyBrowserConfirmation, observeMonitorPage, captureBrowserPreview, observeCurrentBrowserPage, revealBrowserLoginForm, prepareBrowserLogin, submitBrowserLogin, captureBrowserLoginCaptcha } = browserRuntime;
