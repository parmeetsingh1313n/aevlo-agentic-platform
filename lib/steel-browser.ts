import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import type Steel from "steel-sdk";
import type { Session } from "steel-sdk/resources/sessions/sessions";
import type { ProfileGetResponse } from "steel-sdk/resources/profiles";
import { BROWSER_HEIGHT, BROWSER_IDLE_SECONDS, BROWSER_WIDTH, BrowserRuntimeError } from "./browser-types";
import type { BrowserProviderAdapter, BrowserProviderHandle, BrowserProviderInfo } from "./browser-runtime";
import type { SteelBrowserRecord, SteelBrowserCleanupRecord, SteelBrowserRegistry } from "./browser-store";

// Steel launch plans currently cap browser sessions at fifteen minutes.
export const STEEL_BROWSER_TIMEOUT_MS = 900_000;
export const STEEL_REQUEST_TIMEOUT_MS = 20_000;
export const STEEL_CLOSE_MARGIN_MS = 180_000;
export const STEEL_INACTIVITY_TIMEOUT_MS = 1_080_000;
const STATUS_CACHE_MS = 30_000;
const STATUS_RETRY_MS = 60_000;
const UNKNOWN_CREATE_WINDOW_MS = STEEL_BROWSER_TIMEOUT_MS + STEEL_REQUEST_TIMEOUT_MS + 60_000;
const PROFILE_SAVE_TIMEOUT_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URL_TOKEN = /^[a-zA-Z0-9._~-]+$/;
const REQUEST = { timeout: STEEL_REQUEST_TIMEOUT_MS, maxRetries: 0 };

export type SteelBrowserSession = Pick<Session, "id" | "status" | "createdAt" | "timeout" | "profileId" | "websocketUrl" | "debugUrl" | "metadata" | "releaseReason">;

export function steelLiveViewUrl(value: string | undefined, sessionId?: string): string {
  const invalid = () => new BrowserRuntimeError("The Steel live view is unavailable.", 502, "BROWSER_VIEWER_INVALID");
  let url: URL;
  try { url = new URL(value ?? ""); } catch { throw invalid(); }
  const parts = url.pathname.split("/");
  if (url.protocol !== "https:" || url.hostname !== "api.steel.dev" || url.port || url.username || url.password || url.hash || url.search || parts.length !== 6 || parts[1] !== "v1" || parts[2] !== "sessions" || !UUID.test(parts[3]) || parts[4] !== "player" || !URL_TOKEN.test(parts[5]) || sessionId && parts[3] !== sessionId) throw invalid();
  return url.href;
}

export function steelCdpUrl(value: string | undefined, sessionId?: string): string {
  const invalid = () => new BrowserRuntimeError("The Steel browser connection is unavailable.", 502, "BROWSER_PROVIDER_ERROR");
  let url: URL;
  try { url = new URL(value ?? ""); } catch { throw invalid(); }
  const ids = url.searchParams.getAll("sessionId"), tokens = url.searchParams.getAll("token");
  if (url.protocol !== "wss:" || url.hostname !== "connect.steel.dev" || url.port || url.username || url.password || url.pathname !== "/" || url.hash || ids.length !== 1 || !UUID.test(ids[0]) || tokens.length !== 1 || !URL_TOKEN.test(tokens[0]) || [...url.searchParams.keys()].some(key => key !== "sessionId" && key !== "token") || sessionId && ids[0] !== sessionId) throw invalid();
  return url.href;
}

type Client = Pick<Steel, "sessions" | "profiles">;
type Options = {
  registry: SteelBrowserRegistry;
  client: () => Client;
  configured: () => boolean;
  connect: (item: SteelBrowserSession, metadata: Record<string, string>) => Promise<BrowserProviderHandle>;
  disconnect: (sessionId: string) => Promise<void>;
  prepareRelease?: (sessionId: string, signal?: AbortSignal, record?: Readonly<SteelBrowserRecord>) => Promise<void>;
  now?: () => Date;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  withCleanupLease?: (record: SteelBrowserCleanupRecord, run: () => Promise<void>) => Promise<boolean>;
};
export type SteelCleanupResult = { checked: number; closed: number; uncertain: number; failed: number };

export function createSteelBrowserProvider(options: Options): BrowserProviderAdapter & { reconcile(limit?: number): Promise<SteelCleanupResult>; recordActivity(sessionId: string, at: Date): Promise<void> } {
  const { registry } = options, now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((milliseconds, signal) => delay(milliseconds, undefined, { signal }));
  let generation = 0, retryAt = 0;
  const snapshots = new Map<string, { value: unknown; until: number }>();
  const pending = new Map<string, { generation: number; promise: Promise<unknown> }>();
  const ownedMetadata = (row: SteelBrowserRecord) => ({ app: "aevlo-browser", owner: row.ownerKey, creation: row.creationKey, userEmail: row.userEmail, agentId: row.agentId });
  const limited = () => new BrowserRuntimeError("Steel temporarily limited browser status checks. Wait a minute, then retry.", 429, "BROWSER_LIMIT_REACHED");
  const invalidate = () => { generation++; snapshots.clear(); pending.clear(); };
  const statusOf = (error: unknown) => error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
  const scoped = (row: SteelBrowserRecord | null, metadata?: Record<string, string>): SteelBrowserRecord => {
    if (!row || metadata && (row.ownerKey !== metadata.owner || row.userEmail !== metadata.userEmail || row.agentId !== metadata.agentId || row.creationKey !== metadata.creation)) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    return row;
  };
  const validOwner = (owner: string) => { if (!/^[a-f0-9]{64}$/.test(owner)) throw new BrowserRuntimeError("This browser owner is invalid.", 403, "BROWSER_OWNER_MISMATCH"); };
  const quarantineClosing = (row: SteelBrowserRecord) => { if (row.state === "closing") throw new BrowserRuntimeError("The browser close is pending. Retry Close before reopening or continuing browser work.", 409, "BROWSER_CLOSE_PENDING"); };
  const closeAt = (row: SteelBrowserRecord) => row.expiresAt ? new Date(row.expiresAt.getTime() - STEEL_CLOSE_MARGIN_MS) : undefined;
  const expired = () => new BrowserRuntimeError("This Steel session is closed. Reopen its saved profile.", 410, "BROWSER_EXPIRED");
  const cancelled = () => new BrowserRuntimeError("Browser work was stopped.", 499, "BROWSER_CANCELLED");
  const closePending = () => new BrowserRuntimeError("The browser close could not be confirmed before cleanup stopped. Retry Close to recover it.", 409, "BROWSER_CLOSE_PENDING");
  const checkCloseSignal = (signal?: AbortSignal) => { if (signal?.aborted) throw closePending(); };
  const request = (signal?: AbortSignal, deadline?: number) => ({ ...REQUEST, ...(signal ? { signal } : {}), ...(deadline === undefined ? {} : { timeout: Math.max(1, Math.min(STEEL_REQUEST_TIMEOUT_MS, deadline - now().getTime())) }) });
  const info = (row: SteelBrowserRecord, item?: SteelBrowserSession | null): BrowserProviderInfo => {
    const running = row.state === "running" && item?.status === "live" && (!row.expiresAt || row.expiresAt.getTime() > now().getTime());
    let viewerUrl: string | null = null;
    if (running) {
      try { viewerUrl = steelLiveViewUrl(item?.debugUrl, row.sessionId ?? undefined); }
      catch { /* Missing or invalid viewing data must not obstruct paid-session cleanup. */ }
    }
    return { sessionId: row.sessionId ?? "", profileId: row.profileId ?? undefined, state: running ? "running" : "stopped", metadata: ownedMetadata(row), startedAt: row.createdAt, closeAt: closeAt(row), viewerUrl };
  };
  const matches = (item: SteelBrowserSession, metadata: Record<string, string>) => Object.entries(metadata).every(([key, value]) => item.metadata?.[key] === value);
  const expiry = (row: SteelBrowserRecord, item: SteelBrowserSession) => new Date(row.createdAt.getTime() + Math.min(Number.isFinite(item.timeout) && item.timeout > 0 ? item.timeout : STEEL_BROWSER_TIMEOUT_MS, STEEL_BROWSER_TIMEOUT_MS));
  async function cached<T>(key: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw cancelled();
    const requestedAt = now().getTime();
    if (requestedAt < retryAt) throw limited();
    const snapshot = snapshots.get(key);
    if (snapshot && snapshot.until > requestedAt) return snapshot.value as T;
    // A caller's cleanup deadline must neither inherit an unrelated request's
    // lifetime nor abort a status check shared by other callers.
    const inflight = signal ? undefined : pending.get(key);
    if (inflight?.generation === generation) return inflight.promise as Promise<T>;
    const startedGeneration = generation;
    const promise = (async () => {
      const value = await run();
      if (signal?.aborted) throw cancelled();
      if (now().getTime() < retryAt) throw limited();
      if (startedGeneration !== generation) throw new BrowserRuntimeError("The browser status changed during this check. Refresh its status before continuing.", 409, "BROWSER_STATUS_CHANGED");
      snapshots.set(key, { value, until: requestedAt + STATUS_CACHE_MS });
      return value;
    })().catch(error => {
      if (signal?.aborted) throw cancelled();
      if (statusOf(error) === 429) { snapshots.clear(); retryAt = Math.max(retryAt, now().getTime() + STATUS_RETRY_MS); throw limited(); }
      if (error instanceof BrowserRuntimeError) throw error;
      throw new BrowserRuntimeError("The Steel browser status could not be confirmed. Check its status before repeating work.", 503, "BROWSER_PROVIDER_ERROR");
    }).finally(() => { if (pending.get(key)?.promise === promise) pending.delete(key); });
    if (!signal) pending.set(key, { generation: startedGeneration, promise });
    return promise;
  }
  async function mutation<T>(run: () => Promise<T>): Promise<T> { invalidate(); try { return await run(); } finally { invalidate(); } }
  async function profileOwner(profileId: string, owner: string, metadata?: Record<string, string>) {
    validOwner(owner);
    const row = UUID.test(profileId) ? await registry.byProfile(profileId) : null;
    if (!row || row.ownerKey !== owner || metadata && (row.agentId !== metadata.agentId || row.userEmail !== metadata.userEmail)) throw new BrowserRuntimeError("This browser profile does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    return row;
  }
  async function retrieved(row: SteelBrowserRecord, sessionId: string, signal?: AbortSignal) {
    const item = await cached<SteelBrowserSession | null>(`session:${sessionId}`, async () => {
      try {
        const item = await options.client().sessions.retrieve(sessionId, request(signal));
        if (item.id !== sessionId || !["live", "released", "failed"].includes(item.status)) throw new BrowserRuntimeError("The Steel browser identity could not be confirmed.", 503, "BROWSER_PROVIDER_ERROR");
        return { ...item, metadata: { ...item.metadata } };
      } catch (error) { if (statusOf(error) === 404) return null; throw error; }
    }, signal);
    const current = scoped(await registry.bySession(sessionId), ownedMetadata(row)); quarantineClosing(current);
    if (item && (!matches(item, ownedMetadata(current)) || item.profileId && item.profileId !== current.profileId)) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    return { current, item };
  }
  async function savedProfile(row: SteelBrowserRecord, signal?: AbortSignal): Promise<boolean> {
    if (!row.profileId || !row.sessionId) return false;
    const deadline = now().getTime() + PROFILE_SAVE_TIMEOUT_MS;
    // A fixed attempt bound also protects against a stalled local clock. Only
    // READY saved by this exact writer proves that its latest changes survived.
    for (let attempt = 0; attempt <= PROFILE_SAVE_TIMEOUT_MS / 2000; attempt++) {
      try {
        if (signal?.aborted) return false;
        const profile: ProfileGetResponse = await options.client().profiles.get(row.profileId, request(signal, deadline));
        if (signal?.aborted) return false;
        if (profile.id !== row.profileId) return false;
        if (profile.status === "READY" && profile.sourceSessionId === row.sessionId) return true;
        if (["FAILED", "DELETING", "DELETED"].includes(profile.status)) return false;
        if (now().getTime() >= deadline || attempt === PROFILE_SAVE_TIMEOUT_MS / 2000) break;
        await sleep(Math.min(2000, Math.max(1, deadline - now().getTime())), signal);
      } catch { return false; }
    }
    return false;
  }
  async function waitUntilReleased(row: SteelBrowserRecord, signal?: AbortSignal): Promise<SteelBrowserSession | null> {
    const deadline = now().getTime() + PROFILE_SAVE_TIMEOUT_MS;
    for (let attempt = 0; attempt <= PROFILE_SAVE_TIMEOUT_MS / 2000; attempt++) {
      try {
        checkCloseSignal(signal);
        const item = await options.client().sessions.retrieve(row.sessionId!, request(signal, deadline));
        if (item.id !== row.sessionId || !matches(item, ownedMetadata(row))) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
        if (["released", "failed"].includes(item.status)) return item;
        checkCloseSignal(signal);
        if (now().getTime() >= deadline || attempt === PROFILE_SAVE_TIMEOUT_MS / 2000) break;
        await sleep(Math.min(2000, Math.max(1, deadline - now().getTime())), signal);
      } catch (error) {
        if (statusOf(error) === 404) return null;
        if (signal?.aborted) throw closePending();
        if (error instanceof BrowserRuntimeError) throw error;
        throw new BrowserRuntimeError("Steel accepted the close, but its completion could not be confirmed. Retry Close to recover it.", 409, "BROWSER_CLOSE_PENDING");
      }
    }
    throw new BrowserRuntimeError("Steel is still closing this browser. Retry Close before reopening its saved profile.", 409, "BROWSER_CLOSE_PENDING");
  }
  async function close(sessionId: string, ownerKey?: string, signal?: AbortSignal) {
    const row = scoped(await registry.bySession(sessionId));
    if (ownerKey && row.ownerKey !== ownerKey) throw new BrowserRuntimeError("This browser does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
    if (signal?.aborted) throw cancelled();
    return mutation(async () => {
      if (row.state === "closed") { await options.disconnect(sessionId); return { profileSaved: false }; }
      await registry.update(row.creationKey, { state: "closing", updatedAt: now() });
      checkCloseSignal(signal);
      // Close already-connected pages so their storage reaches the user data
      // directory before Steel saves it. Cleanup must still release on failure.
      try { await options.prepareRelease?.(sessionId, signal, row); } catch { /* Release still owns paid cleanup. */ }
      checkCloseSignal(signal);
      let released = false;
      try {
        const response = await options.client().sessions.release(sessionId, request(signal));
        if (!response.success) throw new BrowserRuntimeError("Steel could not confirm the browser close. Cleanup will retry it.", 503, "BROWSER_PROVIDER_ERROR");
        released = true;
      } catch (error) {
        if (statusOf(error) !== 404) {
          if (signal?.aborted) throw closePending();
          if (error instanceof BrowserRuntimeError) throw error;
          throw new BrowserRuntimeError("Steel could not confirm the browser close. Retry Close to recover it.", 503, "BROWSER_PROVIDER_ERROR");
        }
      }
      // Release accepts a close asynchronously. Keep the durable quarantine
      // until retrieval confirms that the exact browser reached a terminal state.
      const terminal = released ? await waitUntilReleased(row, signal) : null;
      await registry.update(row.creationKey, { state: "closed", updatedAt: now() });
      await options.disconnect(sessionId);
      // Flushing the final page can let Chromium close normally before the API
      // release is recorded. Steel calls that browser_closed, not a crash. Both
      // graceful endings still require a READY profile from this exact writer.
      const graceful = terminal?.releaseReason === "user_requested" || terminal?.releaseReason === "browser_closed";
      return { profileSaved: terminal?.status === "released" && graceful && await savedProfile(row, signal) };
    });
  }
  async function guard(row: SteelBrowserRecord) {
    const current = scoped(await registry.bySession(row.sessionId!), ownedMetadata(row)); quarantineClosing(current);
    if (current.state !== "running" || current.expiresAt && current.expiresAt.getTime() <= now().getTime()) throw expired();
    return current;
  }
  function ownedHandle(handle: BrowserProviderHandle, registered: SteelBrowserRecord): BrowserProviderHandle {
    const row = { ...registered };
    const invoke = async <T>(run: () => Promise<T>) => { await guard(row); return run(); };
    return { sessionId: row.sessionId!, profileId: row.profileId ?? undefined, closeAt: closeAt(row), viewer: () => invoke(async () => steelLiveViewUrl((await handle.viewer()) ?? undefined, row.sessionId!)), screenshot: () => invoke(() => handle.screenshot()), read: (signal, binding) => invoke(() => handle.read(signal, binding)), observeMonitor: (config, signal) => invoke(() => { if (!handle.observeMonitor) throw new BrowserRuntimeError("The provider cannot collect this monitor.", 409, "MONITOR_BROWSER_UNAVAILABLE"); return handle.observeMonitor(config, signal); }), action: action => invoke(() => handle.action(action)), observeActivity: callback => invoke(async () => { await handle.observeActivity?.(callback); }), revealLogin: signal => invoke(async () => await handle.revealLogin?.(signal) ?? false), loginForm: () => invoke(() => handle.loginForm!()), loginCaptcha: form => invoke(() => handle.loginCaptcha!(form)), login: (form, values, signal) => invoke(() => handle.login!(form, values, signal)) };
  }
  async function connect(sessionId: string) {
    const row = scoped(await registry.bySession(sessionId)); quarantineClosing(row);
    if (row.state !== "running") throw expired();
    const { current, item } = await retrieved(row, sessionId);
    if (current.state !== "running" || item?.status !== "live") throw expired();
    try {
      steelCdpUrl(item.websocketUrl, sessionId); steelLiveViewUrl(item.debugUrl, sessionId);
      const handle = await options.connect(item, ownedMetadata(current));
      const attached = await guard(current);
      return ownedHandle(handle, attached);
    } catch (error) { await close(sessionId, row.ownerKey).catch(() => {}); throw error; }
  }
  function lazyHandle(row: SteelBrowserRecord): BrowserProviderHandle {
    let handle: Promise<BrowserProviderHandle> | undefined;
    const attached = () => handle ??= connect(row.sessionId!).catch(error => { handle = undefined; throw error; });
    return { sessionId: row.sessionId!, profileId: row.profileId ?? undefined, closeAt: closeAt(row), viewer: async () => (await attached()).viewer(), screenshot: async () => (await attached()).screenshot(), read: async (signal, binding) => (await attached()).read(signal, binding), observeMonitor: async (config, signal) => (await attached()).observeMonitor!(config, signal), action: async action => (await attached()).action(action), observeActivity: async callback => (await attached()).observeActivity?.(callback), revealLogin: async signal => (await attached()).revealLogin?.(signal) ?? false, loginForm: async () => (await attached()).loginForm!(), loginCaptcha: async form => (await attached()).loginCaptcha!(form), login: async (form, values, signal) => (await attached()).login!(form, values, signal) };
  }
  async function acknowledge(row: SteelBrowserRecord, item: SteelBrowserSession, signal?: AbortSignal) {
    const patch = { sessionId: item.id, profileId: item.profileId ?? row.profileId, state: "running" as const, expiresAt: expiry(row, item), updatedAt: now() };
    try { return await registry.update(row.creationKey, patch); }
    catch (error) {
      // A received identity is attributable even when its acknowledgement write
      // fails. Release only that exact session; never issue another create.
      let closed = false;
      try {
        if ((await options.client().sessions.release(item.id, request(signal))).success) {
          await waitUntilReleased({ ...row, sessionId: item.id, profileId: patch.profileId }, signal);
          closed = true;
        }
      }
      catch (releaseError) { closed = statusOf(releaseError) === 404; }
      await registry.update(row.creationKey, closed ? { profileId: patch.profileId, state: "closed", updatedAt: now() } : { ...patch, state: "closing" }).catch(() => {});
      throw error;
    }
  }
  const provider: BrowserProviderAdapter & { reconcile(limit?: number): Promise<SteelCleanupResult>; recordActivity(sessionId: string, at: Date): Promise<void> } = {
    configured: options.configured,
    configurationMessage: "Add STEEL_API_KEY to the server environment to enable the Steel cloud browser.",
    async createProfile(owner) { validOwner(owner); return null; },
    async deleteProfile(profileId, owner) {
      const row = await profileOwner(profileId, owner);
      if (!["closed", "rejected"].includes(row.state)) throw new BrowserRuntimeError("Close this browser before resetting its saved login profile.", 409, "BROWSER_BUSY");
      try {
        const response = await options.client().profiles.delete(profileId, REQUEST);
        if (response.id !== profileId || !["DELETING", "DELETED"].includes(response.status)) throw new BrowserRuntimeError("Steel could not confirm the saved profile reset.", 503, "BROWSER_PROVIDER_ERROR");
      } catch (error) {
        if (statusOf(error) === 404) return;
        if (error instanceof BrowserRuntimeError) throw error;
        throw new BrowserRuntimeError("Steel could not confirm the saved profile reset. Retry Reset before opening another profile.", 503, "BROWSER_PROVIDER_ERROR");
      }
    },
    async inspect(sessionId, signal) {
      if (signal?.aborted) throw cancelled();
      const row = scoped(await registry.bySession(sessionId)); quarantineClosing(row);
      if (row.state !== "running") return info(row);
      const { current, item } = await retrieved(row, sessionId, signal);
      return info(current, item);
    },
    async find(metadata, intent, signal) {
      if (signal?.aborted) throw cancelled();
      let row = await registry.byCreation(metadata.creation); if (!row) return [];
      scoped(row, metadata);
      if (row.sessionId) { if (intent === "close") return [info(row)]; return [await provider.inspect(row.sessionId, signal)]; }
      if (["rejected", "closed"].includes(row.state) || row.expiresAt && row.expiresAt.getTime() <= now().getTime()) {
        if (!["rejected", "closed"].includes(row.state)) row = await registry.update(row.creationKey, { state: "closed", updatedAt: now() });
        return [info(row)];
      }
      const expected = ownedMetadata(row);
      const sessions = await cached<SteelBrowserSession[]>(`creation:${row.creationKey}`, async () => {
        const response = await options.client().sessions.list({ metadata: expected, limit: 2 }, request(signal));
        if (!Array.isArray(response.sessions)) throw new BrowserRuntimeError("The Steel browser creation could not be recovered.", 503, "BROWSER_PROVIDER_ERROR");
        return response.sessions.map(item => ({ ...item, metadata: { ...item.metadata } }));
      }, signal);
      row = scoped(await registry.byCreation(metadata.creation), metadata);
      if (row.sessionId) return intent === "close" ? [info(row)] : [await provider.inspect(row.sessionId, signal)];
      const matchesOwned = sessions.filter(item => matches(item, expected));
      if (!matchesOwned.length) return [];
      if (matchesOwned.length !== 1 || !UUID.test(matchesOwned[0].id) || !["live", "released", "failed"].includes(matchesOwned[0].status)) throw new BrowserRuntimeError("The earlier Steel creation has conflicting identities. Wait for its lifetime to end before retrying.", 503, "BROWSER_CREATE_UNCERTAIN");
      const item = matchesOwned[0];
      if (!UUID.test(item.profileId ?? "") || row.profileId && row.profileId !== item.profileId) throw new BrowserRuntimeError("The earlier Steel profile identity could not be confirmed.", 503, "BROWSER_CREATE_UNCERTAIN");
      row = await acknowledge(row, item, signal);
      if (item.status !== "live") row = await registry.update(row.creationKey, { state: "closed", updatedAt: now() });
      invalidate();
      return [info(row, item)];
    },
    async create(profileId, metadata) {
      validOwner(metadata.owner);
      if (profileId) {
        const writer = await profileOwner(profileId, metadata.owner, metadata);
        if (!["closed", "rejected"].includes(writer.state)) throw new BrowserRuntimeError("This saved profile already has an active or pending browser. Reuse that browser or close it before reopening.", 409, "BROWSER_BUSY");
        let profile;
        try { profile = await options.client().profiles.get(profileId, REQUEST); }
        catch { throw new BrowserRuntimeError("This saved Steel profile is unavailable. Reset it to start with a fresh login.", 409, "BROWSER_PROFILE_UNAVAILABLE"); }
        if (profile.id !== profileId) throw new BrowserRuntimeError("This browser profile does not belong to this agent.", 403, "BROWSER_OWNER_MISMATCH");
        if (profile.status === "UPLOADING") throw new BrowserRuntimeError("Steel is still saving this login profile. Wait a few seconds, then reopen it.", 409, "BROWSER_PROFILE_NOT_READY");
        if (profile.status !== "READY") throw new BrowserRuntimeError("This saved Steel profile is unavailable. Reset it to start with a fresh login.", 409, "BROWSER_PROFILE_UNAVAILABLE");
      }
      if (await registry.byCreation(metadata.creation)) throw new BrowserRuntimeError("The earlier Steel creation must be recovered before starting another session.", 409, "BROWSER_CREATE_UNCERTAIN");
      return mutation(async () => {
        const createdAt = now();
        const row = await registry.begin({ creationKey: metadata.creation, userEmail: metadata.userEmail, agentId: metadata.agentId, ownerKey: metadata.owner, profileId, sessionId: null, state: "pending", createdAt, expiresAt: new Date(createdAt.getTime() + UNKNOWN_CREATE_WINDOW_MS), lastActivityAt: createdAt, updatedAt: createdAt });
        let response: SteelBrowserSession;
        try {
          response = await options.client().sessions.create({ timeout: STEEL_BROWSER_TIMEOUT_MS, inactivityTimeout: STEEL_INACTIVITY_TIMEOUT_MS, persistProfile: true, ...(profileId ? { profileId } : {}), dimensions: { width: BROWSER_WIDTH, height: BROWSER_HEIGHT }, useProxy: false, solveCaptcha: false, credentials: { enabled: false }, metadata: ownedMetadata(row) }, REQUEST);
        } catch (error) {
          const status = statusOf(error), rejected = [400, 401, 402, 403, 404, 409, 422, 429].includes(status);
          await registry.update(row.creationKey, { state: rejected ? "rejected" : "uncertain", updatedAt: now() });
          if (rejected) throw new BrowserRuntimeError(status === 402 ? "Steel has insufficient credits to start a browser. Check its balance before retrying." : status === 409 ? "Steel is still saving this profile. Wait a few seconds, then retry." : status === 429 ? "Steel reached a request or active-session limit. Close unused sessions or wait a minute, then retry." : "Steel rejected this browser request. Check its API key and server configuration before retrying.", [402, 409, 429].includes(status) ? status : 503, "BROWSER_CREATE_REJECTED");
          throw new BrowserRuntimeError("The Steel creation response was lost. Recover this attempt before starting another session.", 503, "BROWSER_CREATE_UNCERTAIN");
        }
        if (!UUID.test(response.id ?? "")) {
          await registry.update(row.creationKey, { state: "uncertain", updatedAt: now() });
          throw new BrowserRuntimeError("Steel did not confirm the browser identity. Recover this attempt before starting another session.", 503, "BROWSER_CREATE_UNCERTAIN");
        }
        const accepted = await acknowledge(row, response);
        if (!UUID.test(response.profileId ?? "") || profileId && response.profileId !== profileId || response.status !== "live" || !matches(response, ownedMetadata(row))) {
          await close(response.id, row.ownerKey).catch(() => {});
          throw new BrowserRuntimeError("Steel did not confirm a usable browser and saved profile. Its acknowledged session has been closed or queued for cleanup.", 503, "BROWSER_PROVIDER_ERROR");
        }
        return lazyHandle(accepted);
      });
    },
    connect,
    close,
    async recordActivity(sessionId, at) { const row = scoped(await registry.bySession(sessionId)); if (row.state === "running") await registry.update(row.creationKey, { lastActivityAt: at, updatedAt: now() }); },
    async reconcile(limit = 2) {
      const outcome: SteelCleanupResult = { checked: 0, closed: 0, uncertain: 0, failed: 0 };
      if (!options.configured()) return outcome;
      const batchSize = Number.isFinite(limit) ? Math.max(1, Math.min(2, Math.floor(limit))) : 2;
      const rows = (await registry.pendingCleanup(now(), batchSize)).slice(0, batchSize);
      for (const row of rows) {
        outcome.checked++;
        try {
          if (!row.sessionId) {
            if (row.expiresAt && row.expiresAt.getTime() <= now().getTime()) { await registry.update(row.creationKey, { state: "closed", updatedAt: now() }); outcome.closed++; }
            else { outcome.uncertain++; if (row.orphaned) await registry.update(row.creationKey, { updatedAt: now() }); }
            continue;
          }
          if (!row.orphaned && row.state !== "closing" && (!row.expiresAt || row.expiresAt.getTime() - STEEL_CLOSE_MARGIN_MS > now().getTime()) && now().getTime() - (row.lastActivityAt ?? row.createdAt).getTime() < BROWSER_IDLE_SECONDS * 1000) continue;
          const run = async () => { await close(row.sessionId!); outcome.closed++; };
          if (options.withCleanupLease) { if (!await options.withCleanupLease(row, run)) await registry.update(row.creationKey, { updatedAt: now() }); }
          else await run();
        } catch { outcome.failed++; await registry.update(row.creationKey, { updatedAt: now() }).catch(() => {}); }
      }
      return outcome;
    },
  };
  return provider;
}
