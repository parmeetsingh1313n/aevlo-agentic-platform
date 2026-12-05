import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { mkdir, rm, lstat, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import sharp from "sharp";
import Browserbase from "@browserbasehq/sdk";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { agentBrowserStore } from "@/db/agent-browsers";
import { BROWSER_HEIGHT, BROWSER_IDLE_SECONDS, BROWSER_WIDTH, BrowserRuntimeError, browserActionSchema, browserProviderSchema, type BrowserAction, type BrowserActionResult, type BrowserProvider, type BrowserSession, type BrowserStatus } from "./browser-types";
import type { BrowserLease, BrowserRecord, BrowserRecordPatch, BrowserStore } from "./browser-store";
import { createBrowserLoginManager, captureBrowserCaptchaImage, fillBrowserLoginForm, inspectBrowserLoginForm, type BrowserLoginCredentials, type BrowserLoginForm } from "./browser-login";
import { publicBrowserNavigationUrl } from "./browser-navigation";
export { BrowserRuntimeError } from "./browser-types";

const MAX_SCREENSHOT_BYTES = 128 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type PageText = { url: string; title: string; text: string; links?: { url: string; label: string }[] };
export type BrowserProviderInfo = { sessionId: string; state: "running" | "stopped"; metadata: Record<string, unknown>; startedAt: Date };
export type BrowserProviderHandle = {
  sessionId: string;
  viewer(): Promise<string | null>;
  screenshot(): Promise<Uint8Array>;
  read(): Promise<PageText>;
  action(action: Exclude<BrowserAction, { type: "screenshot" } | { type: "heartbeat" } | { type: "read_page" }>): Promise<void>;
  observeActivity?(callback: () => void): Promise<void>;
  loginForm?(): Promise<BrowserLoginForm | null>;
  loginCaptcha?(form: BrowserLoginForm): Promise<Uint8Array>;
  login?(form: BrowserLoginForm, credentials: BrowserLoginCredentials, signal?: AbortSignal): Promise<{ submitted: boolean; verificationRequired: boolean }>;
};
export type BrowserProviderAdapter = {
  configured(): boolean;
  configurationMessage: string;
  createProfile(ownerKey: string): Promise<string>;
  deleteProfile(profileId: string, ownerKey: string): Promise<void>;
  inspect(sessionId: string): Promise<BrowserProviderInfo>;
  find(metadata: Record<string, string>): Promise<BrowserProviderInfo[]>;
  create(profileId: string, metadata: Record<string, string>): Promise<BrowserProviderHandle>;
  connect(sessionId: string): Promise<BrowserProviderHandle>;
  close(sessionId: string): Promise<void>;
};
type RuntimeOptions = {
  store: BrowserStore;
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
}
function safeError(error: unknown): BrowserRuntimeError {
  if (error instanceof BrowserRuntimeError) return error;
  if (error instanceof Error && error.message === "BROWSER_AGENT_NOT_FOUND") return new BrowserRuntimeError("This agent is unavailable.", 404, "BROWSER_AGENT_NOT_FOUND");
  if (error instanceof Error && error.message === "BROWSER_LEASE_LOST") return new BrowserRuntimeError("Browser work changed in another request. Refresh before continuing.", 409, "BROWSER_BUSY");
  const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
  if (status === 401 || status === 403) return new BrowserRuntimeError("Browserbase rejected the server configuration. Check its API key and project settings.", 503, "BROWSER_AUTH_FAILED");
  if (status === 429) return new BrowserRuntimeError("Browserbase has reached a usage or request limit. Check your dashboard before trying again.", 429, "BROWSER_LIMIT_REACHED");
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
  const key = (email: string, agentId: string, provider: BrowserProvider) => `${browserOwnerKey(email, agentId)}:${provider}`;
  const metadata = (email: string, agentId: string, creation?: string) => ({ app: "aevlo-browser", owner: browserOwnerKey(email, agentId), ...(creation ? { creation } : {}) });
  const own = (info: BrowserProviderInfo, email: string, agentId: string) => {
    const expected = metadata(email, agentId);
    if (info.metadata.app !== expected.app || info.metadata.owner !== expected.owner) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
  };
  const session = (record: BrowserRecord | null, provider: BrowserProvider, status: BrowserStatus, message: string): BrowserSession => ({
    provider, status, sessionId: record?.sessionId ?? null,
    viewerUrl: status === "running" ? viewers.get(key(record!.userEmail, record!.agentId, provider)) ?? null : null,
    startedAt: record?.startedAt?.toISOString() ?? null, lastActivityAt: record?.lastActivityAt?.toISOString() ?? null,
    idleTimeoutSeconds: BROWSER_IDLE_SECONDS, message,
    capabilities: ["browser", "screenshot", "mouse", "keyboard", "saved_login", ...(provider === "playwright" ? ["local_window"] : ["live_view"])],
  });
  const forget = (email: string, agentId: string, provider: BrowserProvider) => {
    const id = key(email, agentId, provider); handles.delete(id); viewers.delete(id);
    const timer = timers.get(id); if (timer) unschedule(timer); timers.delete(id);
  };
  async function withLease<T>(email: string, agentId: string, provider: BrowserProvider, signal: AbortSignal | undefined, run: (lease: BrowserLease, save: (patch: BrowserRecordPatch) => Promise<BrowserRecord>) => Promise<T>): Promise<T> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) throw new BrowserRuntimeError(providers[provider].configurationMessage, 503, "BROWSER_NOT_CONFIGURED");
    let lease: BrowserLease | null = null;
    try {
      lease = await store.acquire(email, agentId, provider);
      if (!lease) throw new BrowserRuntimeError("Another request is using this browser. Try again shortly.", 409, "BROWSER_BUSY");
      checkInput(email, agentId, provider, signal);
      return await run(lease, async patch => {
        const record = await store.save(email, agentId, provider, lease!.leaseId, patch); lease!.record = record; return record;
      });
    } catch (error) { throw safeError(error); }
    finally { if (lease) await store.release(email, agentId, provider, lease.leaseId); }
  }
  function arm(email: string, agentId: string, provider: BrowserProvider, activityAt: Date) {
    const id = key(email, agentId, provider);
    const previous = timers.get(id); if (previous) unschedule(previous);
    const delay = Math.max(1, BROWSER_IDLE_SECONDS * 1000 - (now().getTime() - activityAt.getTime()));
    const timer = schedule(() => {
      timers.delete(id);
      void withLease(email, agentId, provider, undefined, async (lease, save) => {
        const record = lease.record;
        if (!record.sessionId || record.status !== "running") { forget(email, agentId, provider); return; }
        const last = record.lastActivityAt ?? record.startedAt ?? new Date(0);
        if (now().getTime() - last.getTime() < BROWSER_IDLE_SECONDS * 1000) { arm(email, agentId, provider, last); return; }
        const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
        if (info.state === "running") await providers[provider].close(record.sessionId);
        await save({ sessionId: null, status: "stopped", creationKey: null }); forget(email, agentId, provider);
      }).catch(() => {
        // A short operation may own the fence at the deadline. Retry the close,
        // retaining its original deadline rather than counting polling as activity.
        const retry = schedule(() => arm(email, agentId, provider, new Date(0)), 5000);
        retry.unref?.(); timers.set(id, retry);
      });
    }, delay);
    timer.unref?.(); timers.set(id, timer);
  }
  async function attach(handle: BrowserProviderHandle, email: string, agentId: string, provider: BrowserProvider) {
    const id = key(email, agentId, provider); handles.set(id, handle); viewers.set(id, await handle.viewer());
    let lastManualActivity = 0;
    await handle.observeActivity?.(() => {
      const time = now().getTime(); if (time - lastManualActivity < 2000) return; lastManualActivity = time;
      void withLease(email, agentId, provider, undefined, async (lease, save) => {
        if (lease.record.sessionId !== handle.sessionId || lease.record.status !== "running") return;
        const record = await save({ lastActivityAt: now() }); arm(email, agentId, provider, record.lastActivityAt!);
      }).catch(() => { /* The task's own dispatched action records activity while its fence is held. */ });
    });
  }
  async function getBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<BrowserSession> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) return session(null, provider, "not_configured", providers[provider].configurationMessage);
    try {
      const record = await store.read(email, agentId, provider);
      if (!record?.sessionId) return session(record, provider, record?.creationKey ? "starting" : "stopped", record?.creationKey ? "An earlier browser creation is being recovered. Reopen to check it." : "Open this agent's browser to continue with its saved website logins.");
      const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
      checkInput(email, agentId, provider, signal);
      if (info.state === "stopped") forget(email, agentId, provider);
      return session(record, provider, info.state, info.state === "running" ? (provider === "playwright" ? `The browser window is open on the computer running this app. It closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes.` : `Your cloud browser is running. It closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes.`) : "The browser is closed. Reopen it to reuse its saved login profile.");
    } catch (error) {
      const failure = safeError(error);
      if (failure.code === "BROWSER_EXPIRED") { forget(email, agentId, provider); return session(await store.read(email, agentId, provider), provider, "stopped", failure.message); }
      throw failure;
    }
  }
  async function ready(email: string, agentId: string, provider: BrowserProvider, lease: BrowserLease, save: (patch: BrowserRecordPatch) => Promise<BrowserRecord>, signal?: AbortSignal, reconnect = false) {
    const adapter = providers[provider]; let record = lease.record; let handle: BrowserProviderHandle | undefined;
    if (record.sessionId) {
      let info: BrowserProviderInfo;
      try { info = await adapter.inspect(record.sessionId); }
      catch (error) { if (safeError(error).code !== "BROWSER_EXPIRED") throw error; info = { sessionId: record.sessionId, state: "stopped", metadata: metadata(email, agentId), startedAt: record.startedAt ?? now() }; }
      own(info, email, agentId);
      if (info.state === "running") handle = reconnect ? await adapter.connect(record.sessionId) : handles.get(key(email, agentId, provider)) ?? await adapter.connect(record.sessionId);
      else { forget(email, agentId, provider); record = await save({ sessionId: null, creationKey: null, status: "stopped" }); }
    }
    if (!handle) {
      if (!record.profileId) record = await save({ profileId: await adapter.createProfile(browserOwnerKey(email, agentId)) });
      if (record.creationKey) {
        const found = await adapter.find(metadata(email, agentId, record.creationKey));
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier browser creation could not be confirmed. Refresh later before starting another session.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId);
        record = await save({ sessionId: found[0].sessionId, status: found[0].state, startedAt: found[0].startedAt });
        if (found[0].state !== "running") { record = await save({ sessionId: null, creationKey: null, status: "stopped" }); }
        else handle = await adapter.connect(found[0].sessionId);
      }
      if (!handle) {
        record = await save({ creationKey: randomUUID(), status: "starting" }); checkInput(email, agentId, provider, signal);
        try { handle = await adapter.create(record.profileId!, metadata(email, agentId, record.creationKey!)); }
        catch (error) {
          const failure = safeError(error);
          if (["BROWSER_AUTH_FAILED", "BROWSER_LIMIT_REACHED", "BROWSER_LOCAL_UNAVAILABLE"].includes(failure.code)) await save({ creationKey: null, status: "stopped" });
          throw error;
        }
        // Save the provider identity before connecting the viewer or dispatching
        // an action, so a network failure can recover the same billable session.
        record = await save({ sessionId: handle.sessionId, startedAt: now(), lastActivityAt: now(), status: "running" });
        arm(email, agentId, provider, record.lastActivityAt!);
      }
    }
    checkInput(email, agentId, provider, signal);
    await attach(handle, email, agentId, provider);
    record = await save({ status: "running", creationKey: null, lastActivityAt: now() }); arm(email, agentId, provider, record.lastActivityAt!);
    return record;
  }
  async function startBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    return withLease(email, agentId, provider, signal, async (lease, save) => session(await ready(email, agentId, provider, lease, save, signal), provider, "running", provider === "playwright" ? "The browser is open in a separate window on the app server computer. Website logins are saved for this agent." : "Your cloud browser is ready. Website logins are saved for this agent."));
  }
  async function reconnectBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (!lease.record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      return session(await ready(email, agentId, provider, lease, save, signal, true), provider, "running", "The browser connection is ready with this agent's saved profile.");
    });
  }
  async function closeBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (lease.record.creationKey && !lease.record.sessionId) {
        const found = await providers[provider].find(metadata(email, agentId, lease.record.creationKey));
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier creation is unconfirmed. Refresh before closing or replacing it.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId); await save({ sessionId: found[0].sessionId });
      }
      if (lease.record.sessionId) {
        try { const info = await providers[provider].inspect(lease.record.sessionId); own(info, email, agentId); if (info.state === "running") await providers[provider].close(info.sessionId); }
        catch (error) { if (safeError(error).code !== "BROWSER_EXPIRED") throw error; }
      }
      const record = await save({ sessionId: null, creationKey: null, status: "stopped" }); forget(email, agentId, provider);
      return session(record, provider, "stopped", "The browser is closed and its login profile is saved.");
    });
  }
  async function resetBrowserSession(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) {
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (lease.record.creationKey && !lease.record.sessionId) {
        const found = await providers[provider].find(metadata(email, agentId, lease.record.creationKey));
        if (found.length !== 1) throw new BrowserRuntimeError("The earlier creation is unconfirmed. Refresh before replacing it.", 409, "BROWSER_CREATE_UNCERTAIN");
        own(found[0], email, agentId); await save({ sessionId: found[0].sessionId });
      }
      if (lease.record.sessionId) {
        try { const info = await providers[provider].inspect(lease.record.sessionId); own(info, email, agentId); if (info.state === "running") await providers[provider].close(info.sessionId); }
        catch (error) { if (safeError(error).code !== "BROWSER_EXPIRED") throw error; }
      }
      if (lease.record.profileId) await providers[provider].deleteProfile(lease.record.profileId, browserOwnerKey(email, agentId));
      const record = await save({ profileId: null, sessionId: null, creationKey: null, status: "stopped", startedAt: null, lastActivityAt: null });
      forget(email, agentId, provider);
      return session(record, provider, "stopped", "The saved browser profile was reset. Reopen the browser and sign in again.");
    });
  }
  async function performBrowserAction(email: string, agentId: string, provider: BrowserProvider, input: BrowserAction, signal?: AbortSignal): Promise<BrowserActionResult> {
    const parsed = browserActionSchema.safeParse(input);
    if (!parsed.success) throw new BrowserRuntimeError("This browser action is invalid.", 400, "BROWSER_INVALID_ACTION");
    const action = parsed.data;
    if (action.type === "open_url") action.url = await validateBrowserUrl(action.url, options.resolveHost);
    return withLease(email, agentId, provider, signal, async (lease, save) => {
      if (!lease.record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
      const info = await providers[provider].inspect(lease.record.sessionId); own(info, email, agentId);
      if (info.state !== "running") throw new BrowserRuntimeError("The browser is closed. Reopen it before continuing.", 409, "BROWSER_STOPPED");
      const handle = handles.get(key(email, agentId, provider));
      if (!handle) throw new BrowserRuntimeError("Reconnect this browser before continuing.", 409, "BROWSER_RECONNECT_REQUIRED");
      let image: BrowserActionResult["image"]; let text: PageText | undefined;
      checkInput(email, agentId, provider, signal);
      if (action.type === "screenshot") {
        const jpeg = await compress(await handle.screenshot()); const size = await sharp(jpeg).metadata();
        if (jpeg.length > MAX_SCREENSHOT_BYTES || !size.width || !size.height || size.width > 1600 || size.height > 1600) throw new BrowserRuntimeError("The screenshot exceeds its preview bounds.", 502, "BROWSER_SCREENSHOT_INVALID");
        image = { mimeType: "image/jpeg", data: jpeg.toString("base64"), width: size.width, height: size.height };
      } else if (action.type === "read_page") text = await handle.read();
      else if (action.type !== "heartbeat") await handle.action(action);
      checkInput(email, agentId, provider, signal);
      const record = await save({ lastActivityAt: now() }); arm(email, agentId, provider, record.lastActivityAt!);
      return { type: action.type, message: action.type === "heartbeat" ? "Browser activity saved." : "Browser action completed.", ...(action.type === "open_url" ? { url: action.url } : {}), ...(image ? { image } : {}), ...(text ?? {}), session: session(record, provider, "running", "Your browser is running.") };
    });
  }
  async function captureBrowserPreview(email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal): Promise<Buffer | null> {
    checkInput(email, agentId, provider, signal);
    if (!providers[provider].configured()) return null;
    try {
      const record = await store.read(email, agentId, provider); if (!record?.sessionId) return null;
      const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
      const handle = handles.get(key(email, agentId, provider)); if (info.state !== "running" || !handle) return null;
      checkInput(email, agentId, provider, signal); const jpeg = await compress(await handle.screenshot()); checkInput(email, agentId, provider, signal); return jpeg;
    } catch (error) { if (safeError(error).code === "BROWSER_EXPIRED") return null; throw safeError(error); }
  }
  const login = createBrowserLoginManager(async (email, agentId, provider, signal, run) => withLease(email, agentId, provider, signal, async (lease, save) => {
    const record = lease.record;
    if (!record.sessionId) throw new BrowserRuntimeError("Open this agent's browser first.", 409, "BROWSER_NOT_STARTED");
    const info = await providers[provider].inspect(record.sessionId); own(info, email, agentId);
    if (info.state !== "running") throw new BrowserRuntimeError("The browser is closed. Reopen it before signing in.", 409, "BROWSER_STOPPED");
    const handle = handles.get(key(email, agentId, provider));
    if (!handle?.loginForm || !handle.login) throw new BrowserRuntimeError("Reconnect this browser before signing in.", 409, "BROWSER_RECONNECT_REQUIRED");
    const result = await run({ session: session(record, provider, "running", "Your browser is running."), readForm: () => handle.loginForm!(), captureCaptcha: handle.loginCaptcha ? (form) => handle.loginCaptcha!(form) : undefined, submit: (form, values) => handle.login!(form, values, signal) });
    checkInput(email, agentId, provider, signal);
    const updated = await save({ lastActivityAt: now() }); arm(email, agentId, provider, updated.lastActivityAt!);
    return result;
  }), () => now().getTime());
  return { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, captureBrowserPreview, prepareBrowserLogin: login.prepare, submitBrowserLogin: login.submit, captureBrowserLoginCaptcha: login.captureCaptcha };
}

const KEY_MAP: Record<string, string> = { Return: "Enter", BackSpace: "Backspace", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Page_Up: "PageUp", Page_Down: "PageDown", "ctrl+a": "Control+A", "ctrl+c": "Control+C", "ctrl+v": "Control+V", "ctrl+l": "Control+L", "ctrl+t": "Control+T", "ctrl+w": "Control+W" };
type Connected = { context: BrowserContext; browser?: Browser; metadata: Record<string, string>; startedAt: Date; activity?: () => void; activityInstalled?: boolean };
// Runtime versions can change while local Chromium still owns its profile.
// Reconnect to those same contexts after a module reload instead of launching
// a second browser against an already locked profile.
const connectionState = globalThis as typeof globalThis & { aevloBrowserConnections?: Map<string, Connected> };
const connected = connectionState.aevloBrowserConnections ?? new Map<string, Connected>();
connectionState.aevloBrowserConnections = connected;
async function currentPage(entry: Connected): Promise<Page> {
  const pages = entry.context.pages().filter(page => !page.isClosed()); return pages.at(-1) ?? await entry.context.newPage();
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
    async screenshot() {
      const page = await currentPage(entry);
      // Values entered through the secure handoff stay out of model-facing screenshots.
      return await page.screenshot({ type: "jpeg", quality: 78, timeout: 15_000, mask: [page.locator('input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, [contenteditable="true"], [id*="captcha" i], [class*="captcha" i], img[alt*="captcha" i], img[src*="captcha" i], iframe[src*="captcha" i]')] });
    },
    async read() {
      const page = await currentPage(entry);
      const links = await page.locator("a[href]").evaluateAll(anchors => {
        const results: { url: string; label: string }[] = []; const seen = new Set<string>();
        for (const anchor of anchors) {
          const rect = anchor.getBoundingClientRect(); if (!rect.width || !rect.height || getComputedStyle(anchor).visibility === "hidden") continue;
          try {
            let url = new URL((anchor as HTMLAnchorElement).href, location.href);
            if (/(^|\.)google\.[a-z.]+$/i.test(url.hostname) && url.pathname === "/url") { const destination = url.searchParams.get("q") || url.searchParams.get("url"); if (destination) url = new URL(destination); }
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port && !["80", "443"].includes(url.port)) continue;
            if (seen.has(url.href) || url.href.length > 2048) continue;
            seen.add(url.href); results.push({ url: url.href, label: (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160) });
            if (results.length >= 80) break;
          } catch { /* Ignore non-web and malformed anchor URLs. */ }
        }
        return results;
      });
      const seen = new Set<string>();
      const publicLinks = links.map(link => ({ ...link, url: publicBrowserNavigationUrl(link.url) })).filter(link => {
        if (!link.url || seen.has(link.url)) return false;
        seen.add(link.url); return true;
      });
      return { url: publicBrowserNavigationUrl(page.url()), title: (await page.title()).slice(0, 500), text: (await page.locator("body").innerText({ timeout: 10_000 })).slice(0, 16_000), links: publicLinks };
    },
    loginForm: async () => inspectBrowserLoginForm(await currentPage(entry)),
    loginCaptcha: async form => captureBrowserCaptchaImage(await currentPage(entry), form),
    login: async (form, values, signal) => fillBrowserLoginForm(await currentPage(entry), form, values, signal),
    async action(action) {
      const page = await currentPage(entry);
      switch (action.type) {
        case "open_url": await page.goto(action.url, { waitUntil: "domcontentloaded", timeout: 25_000 }); break;
        case "click": await page.mouse.click(action.x, action.y); break;
        case "type_text": await page.keyboard.insertText(action.text); break;
        case "press_key":
          if (action.key === "ctrl+t") { await entry.context.newPage(); break; }
          if (action.key === "ctrl+w") { await page.close(); break; }
          if (action.key === "F5") { await page.reload({ waitUntil: "domcontentloaded", timeout: 25_000 }); break; }
          await page.keyboard.press(KEY_MAP[action.key] ?? action.key); break;
        case "scroll": await page.mouse.wheel(0, (action.direction === "down" ? 1 : -1) * action.amount * 300); break;
      }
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

const browserbase = () => new Browserbase({ apiKey: process.env.BROWSERBASE_API_KEY?.trim(), maxRetries: 0, timeout: 20_000 });
const project = () => process.env.BROWSERBASE_PROJECT_ID?.trim() || undefined;
const cloudInfo = (item: { id: string; status: string; userMetadata?: Record<string, unknown>; startedAt: string; createdAt: string }): BrowserProviderInfo => ({ sessionId: item.id, state: ["RUNNING", "PENDING"].includes(item.status) ? "running" : "stopped", metadata: item.userMetadata ?? {}, startedAt: new Date(item.startedAt || item.createdAt) });
async function connectCloud(sessionId: string): Promise<BrowserProviderHandle> {
  const client = browserbase(); const info = await client.sessions.retrieve(sessionId);
  if (!info.connectUrl || !["RUNNING", "PENDING"].includes(info.status)) throw new BrowserRuntimeError("The cloud browser is closed. Reopen to reuse its saved profile.", 410, "BROWSER_EXPIRED");
  let entry = connected.get(sessionId);
  if (!entry || !entry.browser?.isConnected()) {
    const browser = await chromium.connectOverCDP(info.connectUrl, { timeout: 20_000 });
    const context = browser.contexts()[0];
    if (!context) { await browser.close(); throw new BrowserRuntimeError("The cloud browser context is unavailable.", 502, "BROWSER_PROVIDER_ERROR"); }
    entry = { browser, context, metadata: Object.fromEntries(Object.entries(info.userMetadata ?? {}).filter((pair): pair is [string, string] => typeof pair[1] === "string")), startedAt: new Date(info.startedAt || info.createdAt) };
    connected.set(sessionId, entry); await installNetworkPolicy(context); await currentPage(entry);
    browser.on("disconnected", () => { if (connected.get(sessionId)?.browser === browser) connected.delete(sessionId); });
  }
  return adaptConnected(sessionId, async () => {
    const live = await client.sessions.debug(sessionId, { expiresIn: 1800 });
    const url = new URL(live.debuggerFullscreenUrl);
    if (url.protocol !== "https:" || !/(^|\.)browserbase\.com$/i.test(url.hostname)) throw new BrowserRuntimeError("The cloud viewer address is unavailable.", 502, "BROWSER_VIEWER_INVALID");
    return url.href;
  });
}
export const cloudBrowserbaseProvider: BrowserProviderAdapter = {
  configured: () => Boolean(process.env.BROWSERBASE_API_KEY?.trim() && process.env.BROWSERBASE_PROJECT_ID?.trim()),
  configurationMessage: "Add BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID to the server environment to enable the cloud browser.",
  async createProfile(ownerKey) { return (await browserbase().contexts.create({ projectId: project(), name: `aevlo-${ownerKey}-${randomUUID()}` })).id; },
  async deleteProfile(profileId, ownerKey) {
    const context = await browserbase().contexts.retrieve(profileId);
    if (!context.name?.startsWith(`aevlo-${ownerKey}-`)) throw new BrowserRuntimeError("This saved cloud profile does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    await browserbase().contexts.delete(profileId);
  },
  async inspect(sessionId) { return cloudInfo(await browserbase().sessions.retrieve(sessionId)); },
  async find(metadata) {
    const sessions = await browserbase().sessions.list();
    return sessions.filter(item => Object.entries(metadata).every(([key, value]) => item.userMetadata?.[key] === value)).map(cloudInfo);
  },
  async create(profileId, metadata) {
    const client = browserbase(); const context = await client.contexts.retrieve(profileId);
    if (!context.name?.startsWith(`aevlo-${metadata.owner}-`)) throw new BrowserRuntimeError("This saved cloud profile does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    const info = await client.sessions.create({
      projectId: project(), api_timeout: 1800, keepAlive: false, proxies: false, userMetadata: metadata,
      browserSettings: { context: { id: profileId, persist: true }, viewport: { width: BROWSER_WIDTH, height: BROWSER_HEIGHT }, solveCaptchas: process.env.BROWSERBASE_SOLVE_CAPTCHAS === "1", logSession: false, recordSession: false },
    });
    // Connecting is deferred until the runtime persists the billable identity.
    return { sessionId: info.id, viewer: async () => (await connectCloud(info.id)).viewer(), screenshot: async () => (await connectCloud(info.id)).screenshot(), read: async () => (await connectCloud(info.id)).read(), action: async action => (await connectCloud(info.id)).action(action), observeActivity: async callback => (await connectCloud(info.id)).observeActivity?.(callback), loginForm: async () => (await connectCloud(info.id)).loginForm!(), loginCaptcha: async form => (await connectCloud(info.id)).loginCaptcha!(form), login: async (form, values, signal) => (await connectCloud(info.id)).login!(form, values, signal) };
  },
  connect: connectCloud,
  async close(sessionId) {
    const client = browserbase(); await client.sessions.update(sessionId, { projectId: project(), status: "REQUEST_RELEASE" });
    const entry = connected.get(sessionId); if (entry?.browser) await entry.browser.close().catch(() => {}); connected.delete(sessionId);
  },
};

export function browserProviderConfigured(provider: BrowserProvider): boolean {
  return browserProviderSchema.safeParse(provider).success && (provider === "playwright" ? localPlaywrightProvider : cloudBrowserbaseProvider).configured();
}

// A shared instance survives development hot reloads and prevents multiple
// process-local browser managers from fighting over a persistent local profile.
type Runtime = ReturnType<typeof createBrowserRuntime>;
// Next dev retains global state across module updates. A runtime created before
// credential handoff was added must never supply undefined login exports.
const RUNTIME_VERSION = 3;
const loginImplementation = [createBrowserLoginManager, inspectBrowserLoginForm, captureBrowserCaptchaImage, fillBrowserLoginForm] as const;
const processRuntime = globalThis as typeof globalThis & {
  aevloBrowserRuntime?: Runtime;
  aevloBrowserRuntimeVersion?: number;
  aevloBrowserLoginImplementation?: typeof loginImplementation;
};
const cachedRuntime = processRuntime.aevloBrowserRuntime;
// Provider handles retain their imported login functions. Rebuild after a login
// module update, then reconnect the existing contexts with the current detector.
const sameLoginImplementation = processRuntime.aevloBrowserLoginImplementation?.every((implementation, index) => implementation === loginImplementation[index]);
const browserRuntime = cachedRuntime && processRuntime.aevloBrowserRuntimeVersion === RUNTIME_VERSION &&
  sameLoginImplementation &&
  typeof cachedRuntime.prepareBrowserLogin === "function" && typeof cachedRuntime.submitBrowserLogin === "function" && typeof cachedRuntime.captureBrowserLoginCaptcha === "function"
  ? cachedRuntime : createBrowserRuntime({ store: agentBrowserStore, providers: { playwright: localPlaywrightProvider, browserbase: cloudBrowserbaseProvider } });
processRuntime.aevloBrowserRuntime = browserRuntime;
processRuntime.aevloBrowserRuntimeVersion = RUNTIME_VERSION;
processRuntime.aevloBrowserLoginImplementation = loginImplementation;
export const { getBrowserSession, startBrowserSession, reconnectBrowserSession, closeBrowserSession, resetBrowserSession, performBrowserAction, captureBrowserPreview, prepareBrowserLogin, submitBrowserLogin, captureBrowserLoginCaptcha } = browserRuntime;
