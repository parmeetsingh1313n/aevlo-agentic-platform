import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import sharp from "sharp";
import { Sandbox, AuthenticationError, RateLimitError, SandboxNotFoundError, ServiceBusyError } from "@e2b/desktop";
import { agentDesktopStore } from "@/db/agent-desktops";
import { DESKTOP_HEIGHT, DESKTOP_IDLE_SECONDS, DESKTOP_WIDTH, DesktopRuntimeError, desktopActionSchema, type DesktopAction, type DesktopActionResult, type DesktopSession, type DesktopStatus } from "./desktop-types";
import type { DesktopLease, DesktopRecord, DesktopRecordPatch, DesktopStore } from "./desktop-store";
export { DesktopRuntimeError } from "./desktop-types";

const MAX_SCREENSHOT_BYTES = 128 * 1024;
const capabilities = ["browser", "terminal", "files", "screenshot", "mouse", "keyboard"];
const privateNetworks = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10"];

export type DesktopProviderInfo = { sessionId: string; state: "running" | "paused"; metadata: Record<string, string>; startedAt: Date };
export type DesktopProviderHandle = {
  sessionId: string;
  setTimeout(timeoutMs: number): Promise<void>;
  viewer(): Promise<string>;
  screenshot(): Promise<Uint8Array>;
  action(action: Exclude<DesktopAction, { type: "screenshot" } | { type: "heartbeat" }>): Promise<void>;
};
export type DesktopProvider = {
  inspect(sessionId: string): Promise<DesktopProviderInfo>;
  find(metadata: Record<string, string>): Promise<DesktopProviderInfo[]>;
  create(metadata: Record<string, string>): Promise<DesktopProviderHandle>;
  connect(sessionId: string): Promise<DesktopProviderHandle>;
  pause(sessionId: string): Promise<void>;
  kill(sessionId: string): Promise<void>;
};
type RuntimeOptions = {
  store: DesktopStore;
  provider: DesktopProvider;
  configured?: () => boolean;
  now?: () => Date;
  compress?: (image: Uint8Array) => Promise<Buffer>;
  resolveHost?: (hostname: string) => Promise<string[]>;
};

export function desktopOwnerKey(email: string, agentId: string): string {
  return createHash("sha256").update(`${email.trim().toLowerCase()}\0${agentId}`).digest("hex");
}
function checkOwner(email: string, agentId: string) {
  if (!email.trim() || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(agentId)) throw new DesktopRuntimeError("This agent is unavailable.", 404, "DESKTOP_AGENT_NOT_FOUND");
}
function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new DesktopRuntimeError("Desktop work was stopped.", 499, "DESKTOP_CANCELLED");
}
function safeError(error: unknown): DesktopRuntimeError {
  if (error instanceof DesktopRuntimeError) return error;
  if (error instanceof SandboxNotFoundError) return new DesktopRuntimeError("This desktop no longer exists. Create a new desktop to continue.", 410, "DESKTOP_EXPIRED");
  if (error instanceof AuthenticationError) return new DesktopRuntimeError("E2B rejected the server key. Check E2B_API_KEY and restart the app.", 503, "DESKTOP_AUTH_FAILED");
  if (error instanceof RateLimitError) return new DesktopRuntimeError("E2B is limiting desktop requests. Try again shortly.", 429, "DESKTOP_RATE_LIMITED");
  if (error instanceof ServiceBusyError) return new DesktopRuntimeError("E2B has no desktop capacity right now. Try again shortly.", 503, "DESKTOP_CAPACITY");
  if (error instanceof Error && error.message === "DESKTOP_AGENT_NOT_FOUND") return new DesktopRuntimeError("This agent is unavailable.", 404, "DESKTOP_AGENT_NOT_FOUND");
  if (error instanceof Error && error.message === "DESKTOP_LEASE_LOST") return new DesktopRuntimeError("Desktop work changed in another request. Refresh before continuing.", 409, "DESKTOP_BUSY");
  return new DesktopRuntimeError("The cloud desktop request could not be confirmed. Refresh its status before retrying.", 503, "DESKTOP_PROVIDER_ERROR");
}

export function isPublicDesktopAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(ip) === 6) {
    if (ip.startsWith("::ffff:")) return isPublicDesktopAddress(ip.slice(7));
    return !["::", "::1"].includes(ip) && !/^f[cd]|^fe[89ab]|^ff/.test(ip);
  }
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split(".").map(Number);
  return a !== 0 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 198 && (b === 18 || b === 19)) && a < 224;
}
export async function validateDesktopUrl(value: string, resolveHost = async (host: string) => (await lookup(host, { all: true })).map((item) => item.address)): Promise<string> {
  let url: URL;
  try { url = new URL(value); } catch { throw new DesktopRuntimeError("Enter a complete public website URL.", 400, "DESKTOP_INVALID_URL"); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.port && !["80", "443"].includes(url.port)) || host === "localhost" || !host.includes(".") && !isIP(host) || /\.(localhost|local|internal|test|invalid)$/.test(host)) throw new DesktopRuntimeError("Use a public HTTP or HTTPS website without credentials or custom ports.", 400, "DESKTOP_INVALID_URL");
  let addresses: string[];
  try { addresses = isIP(host) ? [host] : await resolveHost(host); } catch { throw new DesktopRuntimeError("This website could not be resolved. Check the URL.", 400, "DESKTOP_INVALID_URL"); }
  if (!addresses.length || addresses.some((address) => !isPublicDesktopAddress(address))) throw new DesktopRuntimeError("Private and local network addresses are unavailable in the desktop.", 400, "DESKTOP_PRIVATE_URL");
  return url.href;
}
export async function compressDesktopScreenshot(image: Uint8Array): Promise<Buffer> {
  if (!image.byteLength || image.byteLength > 8 * 1024 * 1024) throw new DesktopRuntimeError("The desktop screenshot is unavailable.", 502, "DESKTOP_SCREENSHOT_INVALID");
  for (const width of [1280, 1000, 800, 640]) {
    for (const quality of [78, 55, 35]) {
      const jpeg = await sharp(image, { limitInputPixels: 16_000_000 }).resize({ width, height: 800, fit: "inside", withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
      if (jpeg.byteLength <= MAX_SCREENSHOT_BYTES) return jpeg;
    }
  }
  throw new DesktopRuntimeError("The desktop screenshot could not fit the preview limit.", 502, "DESKTOP_SCREENSHOT_INVALID");
}

export function createDesktopRuntime(options: RuntimeOptions) {
  const { store, provider } = options;
  const configured = options.configured ?? (() => Boolean(process.env.E2B_API_KEY?.trim()));
  const now = options.now ?? (() => new Date());
  const compress = options.compress ?? compressDesktopScreenshot;
  // Viewer capabilities live only in this server process. A restart requires an
  // explicit reconnect to rotate stream authentication; status reads never do it.
  const handles = new Map<string, DesktopProviderHandle>();
  const viewers = new Map<string, string>();
  const session = (record: DesktopRecord | null, status: DesktopStatus, message: string): DesktopSession => ({
    provider: "e2b", status, sessionId: record?.sessionId ?? null,
    viewerUrl: status === "running" && record?.sessionId ? viewers.get(record.sessionId) ?? null : null,
    startedAt: record?.startedAt?.toISOString() ?? null, lastActivityAt: record?.lastActivityAt?.toISOString() ?? null,
    idleTimeoutSeconds: DESKTOP_IDLE_SECONDS, message, capabilities: [...capabilities],
  });
  const metadata = (email: string, agentId: string, creationKey?: string) => ({ app: "aevlo-desktop", owner: desktopOwnerKey(email, agentId), ...(creationKey ? { creation: creationKey } : {}) });
  const own = (info: DesktopProviderInfo, email: string, agentId: string) => {
    const expected = metadata(email, agentId);
    if (info.metadata.app !== expected.app || info.metadata.owner !== expected.owner) throw new DesktopRuntimeError("This desktop does not belong to this agent.", 403, "DESKTOP_OWNER_MISMATCH");
  };
  async function inspect(record: DesktopRecord, email: string, agentId: string) {
    const info = await provider.inspect(record.sessionId!); own(info, email, agentId); return info;
  }
  async function withLease<T>(email: string, agentId: string, signal: AbortSignal | undefined, run: (lease: DesktopLease, save: (patch: DesktopRecordPatch) => Promise<DesktopRecord>) => Promise<T>): Promise<T> {
    checkOwner(email, agentId); checkSignal(signal);
    if (!configured()) throw new DesktopRuntimeError("Add E2B_API_KEY on the server to enable the cloud desktop. E2B offers one-time starter credits.", 503, "DESKTOP_NOT_CONFIGURED");
    let lease: DesktopLease | null = null;
    try {
      lease = await store.acquire(email, agentId);
      if (!lease) throw new DesktopRuntimeError("Another desktop request is in progress. Try again shortly.", 409, "DESKTOP_BUSY");
      checkSignal(signal);
      return await run(lease, async (patch) => { const record = await store.save(email, agentId, lease!.leaseId, patch); lease!.record = record; return record; });
    } catch (error) { throw safeError(error); }
    finally { if (lease) await store.release(email, agentId, lease.leaseId); }
  }
  async function getDesktopSession(email: string, agentId: string, signal?: AbortSignal): Promise<DesktopSession> {
    checkOwner(email, agentId); checkSignal(signal);
    if (!configured()) return session(null, "not_configured", "Connect E2B to create a cloud desktop using its one-time starter credits.");
    try {
      const record = await store.read(email, agentId);
      if (!record?.sessionId) return session(record, record?.status ?? "stopped", record?.creationKey ? "The earlier desktop creation is being recovered. Open the desktop to check it." : "Create a private desktop for this agent.");
      const info = await inspect(record, email, agentId); checkSignal(signal);
      if (info.state === "paused") { handles.delete(info.sessionId); viewers.delete(info.sessionId); }
      return session(record, info.state, info.state === "paused" ? "Your desktop is paused. Resume to continue where you left off." : "Your cloud desktop is running. It pauses after two minutes without activity.");
    } catch (error) {
      const failure = safeError(error);
      if (failure.code === "DESKTOP_EXPIRED") {
        const record = await store.read(email, agentId);
        return session(record, "expired", failure.message);
      }
      throw failure;
    }
  }
  async function ready(email: string, agentId: string, lease: DesktopLease, save: (patch: DesktopRecordPatch) => Promise<DesktopRecord>, signal?: AbortSignal, reconnect = false) {
    let record = lease.record;
    let handle: DesktopProviderHandle;
    if (record.sessionId) {
      const info = await inspect(record, email, agentId); checkSignal(signal);
      if (info.state === "paused" || reconnect) { handles.delete(info.sessionId); viewers.delete(info.sessionId); }
      handle = info.state === "running" ? handles.get(record.sessionId) ?? await provider.connect(record.sessionId) : await provider.connect(record.sessionId);
    } else {
      if (record.creationKey) {
        const matches = await provider.find(metadata(email, agentId, record.creationKey));
        if (matches.length !== 1) throw new DesktopRuntimeError("The previous creation could not be confirmed. Refresh later, or reset to recover before creating another desktop.", 409, "DESKTOP_CREATE_UNCERTAIN");
        own(matches[0], email, agentId);
        record = await save({ sessionId: matches[0].sessionId, startedAt: matches[0].startedAt, status: matches[0].state });
        checkSignal(signal); handle = await provider.connect(record.sessionId!);
      } else {
        const creationKey = randomUUID();
        record = await save({ creationKey, status: "starting" }); checkSignal(signal);
        try {
          handle = await provider.create(metadata(email, agentId, creationKey));
          record = await save({ sessionId: handle.sessionId, status: "running", startedAt: now() });
        } catch (error) {
          // These API refusals guarantee no VM was created. A network/timeout
          // failure has an unknown outcome and keeps its recovery identity.
          const code = safeError(error).code;
          await save(["DESKTOP_AUTH_FAILED", "DESKTOP_RATE_LIMITED", "DESKTOP_CAPACITY"].includes(code) ? { status: "stopped", creationKey: null } : { status: "error" });
          throw error;
        }
      }
    }
    handles.set(handle.sessionId, handle);
    checkSignal(signal);
    await handle.setTimeout(DESKTOP_IDLE_SECONDS * 1000);
    record = await save({ status: "running", lastActivityAt: now() });
    if (!viewers.has(handle.sessionId)) viewers.set(handle.sessionId, await handle.viewer());
    checkSignal(signal);
    return { record, handle };
  }
  async function startDesktopSession(email: string, agentId: string, signal?: AbortSignal) {
    return withLease(email, agentId, signal, async (lease, save) => {
      const { record } = await ready(email, agentId, lease, save, signal);
      return session(record, "running", "Your desktop is ready. Browser sessions and open applications survive pausing.");
    });
  }
  async function reconnectDesktopSession(email: string, agentId: string, signal?: AbortSignal) {
    return withLease(email, agentId, signal, async (lease, save) => {
      if (!lease.record.sessionId) throw new DesktopRuntimeError("Open a desktop for this agent first.", 409, "DESKTOP_NOT_STARTED");
      const { record } = await ready(email, agentId, lease, save, signal, true);
      return session(record, "running", "The viewer was reconnected to the same desktop. Your browser sessions and applications are preserved.");
    });
  }
  async function pauseDesktopSession(email: string, agentId: string, signal?: AbortSignal) {
    return withLease(email, agentId, signal, async (lease, save) => {
      if (!lease.record.sessionId) return session(lease.record, "stopped", "No desktop has been created yet.");
      const info = await inspect(lease.record, email, agentId); checkSignal(signal);
      if (info.state === "running") await provider.pause(info.sessionId);
      const confirmed = await inspect(lease.record, email, agentId);
      if (confirmed.state !== "paused") throw new DesktopRuntimeError("The desktop pause could not be confirmed. Refresh before continuing.");
      viewers.delete(info.sessionId); handles.delete(info.sessionId);
      const record = await save({ status: "paused" });
      return session(record, "paused", "Your desktop is paused with its browser sessions and applications preserved.");
    });
  }
  async function resetDesktopSession(email: string, agentId: string, signal?: AbortSignal) {
    return withLease(email, agentId, signal, async (lease, save) => {
      const record = lease.record;
      let identities: DesktopProviderInfo[] = [];
      if (record.sessionId) {
        try { identities = [await inspect(record, email, agentId)]; } catch (error) { if (safeError(error).code !== "DESKTOP_EXPIRED") throw error; }
      } else if (record.creationKey) {
        identities = await provider.find(metadata(email, agentId, record.creationKey));
        if (!identities.length) throw new DesktopRuntimeError("The earlier creation is still unconfirmed. Check E2B for this agent before creating another desktop.", 409, "DESKTOP_CREATE_UNCERTAIN");
      }
      for (const identity of identities) {
        own(identity, email, agentId); checkSignal(signal);
        await provider.kill(identity.sessionId); handles.delete(identity.sessionId); viewers.delete(identity.sessionId);
      }
      await save({ sessionId: null, creationKey: null, status: "stopped", startedAt: null, lastActivityAt: null });
      const { record: fresh } = await ready(email, agentId, lease, save, signal);
      return session(fresh, "running", "A fresh desktop is ready. The previous desktop and its saved files were removed.");
    });
  }
  async function closeDesktopSession(email: string, agentId: string, signal?: AbortSignal) {
    return withLease(email, agentId, signal, async (lease, save) => {
      const record = lease.record;
      let identities: DesktopProviderInfo[] = [];
      if (record.sessionId) {
        try { identities = [await inspect(record, email, agentId)]; }
        catch (error) { if (safeError(error).code !== "DESKTOP_EXPIRED") throw error; }
      } else if (record.creationKey) {
        identities = await provider.find(metadata(email, agentId, record.creationKey));
        if (!identities.length) throw new DesktopRuntimeError("The earlier desktop creation is unconfirmed. Check its status before deleting this agent.", 409, "DESKTOP_CREATE_UNCERTAIN");
      }
      for (const identity of identities) {
        own(identity, email, agentId); checkSignal(signal);
        await provider.kill(identity.sessionId); handles.delete(identity.sessionId); viewers.delete(identity.sessionId);
      }
      const closed = await save({ sessionId: null, creationKey: null, status: "stopped", startedAt: null, lastActivityAt: null });
      return session(closed, "stopped", "The desktop is closed.");
    });
  }
  async function performDesktopAction(email: string, agentId: string, input: DesktopAction, signal?: AbortSignal): Promise<DesktopActionResult> {
    const parsed = desktopActionSchema.safeParse(input);
    if (!parsed.success) throw new DesktopRuntimeError("This desktop action is invalid.", 400, "DESKTOP_INVALID_ACTION");
    const action = parsed.data;
    if (action.type === "open_url") action.url = await validateDesktopUrl(action.url, options.resolveHost);
    return withLease(email, agentId, signal, async (lease, save) => {
      if (!lease.record.sessionId) throw new DesktopRuntimeError("Open a desktop for this agent first.", 409, "DESKTOP_NOT_STARTED");
      const info = await inspect(lease.record, email, agentId); checkSignal(signal);
      if (info.state !== "running") throw new DesktopRuntimeError("The desktop is paused. Resume it to continue.", 409, "DESKTOP_PAUSED");
      const handle = handles.get(info.sessionId) ?? await provider.connect(info.sessionId); handles.set(info.sessionId, handle);
      checkSignal(signal);
      await handle.setTimeout(DESKTOP_IDLE_SECONDS * 1000);
      let image: DesktopActionResult["image"];
      if (action.type === "screenshot") {
        const jpeg = await compress(await handle.screenshot());
        const dimensions = await sharp(jpeg).metadata();
        if (!jpeg.byteLength || jpeg.byteLength > MAX_SCREENSHOT_BYTES || dimensions.format !== "jpeg" ||
          !dimensions.width || !dimensions.height || dimensions.width > DESKTOP_WIDTH || dimensions.height > DESKTOP_HEIGHT) {
          throw new DesktopRuntimeError("The desktop screenshot exceeds its preview bounds.", 502, "DESKTOP_SCREENSHOT_INVALID");
        }
        image = { mimeType: "image/jpeg", data: jpeg.toString("base64"), width: dimensions.width, height: dimensions.height };
      }
      else if (action.type !== "heartbeat") await handle.action(action);
      const record = await save({ status: "running", lastActivityAt: now() }); checkSignal(signal);
      return { type: action.type, message: action.type === "heartbeat" ? "Desktop activity saved." : "Desktop action completed.", ...(action.type === "open_url" ? { url: action.url } : {}), ...(image ? { image } : {}), session: session(record, "running", "Your cloud desktop is running.") };
    });
  }
  async function captureDesktopPreview(email: string, agentId: string, signal?: AbortSignal): Promise<Buffer | null> {
    checkOwner(email, agentId); checkSignal(signal);
    if (!configured()) return null;
    try {
      const record = await store.read(email, agentId);
      if (!record?.sessionId) return null;
      const info = await inspect(record, email, agentId);
      const handle = handles.get(record.sessionId);
      if (info.state !== "running" || !handle) return null;
      checkSignal(signal); const screenshot = await compress(await handle.screenshot()); checkSignal(signal); return screenshot;
    } catch (error) { if (safeError(error).code === "DESKTOP_EXPIRED") return null; throw safeError(error); }
  }
  return { getDesktopSession, startDesktopSession, reconnectDesktopSession, pauseDesktopSession, resetDesktopSession, closeDesktopSession, performDesktopAction, captureDesktopPreview };
}

const quoteShell = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
const providerOptions = () => ({ apiKey: process.env.E2B_API_KEY?.trim(), requestTimeoutMs: 20_000 });
const toInfo = (info: { sandboxId: string; state: "running" | "paused"; metadata: Record<string, string>; startedAt: Date }): DesktopProviderInfo => ({ sessionId: info.sandboxId, state: info.state, metadata: info.metadata, startedAt: info.startedAt });
function adaptSandbox(sandbox: Sandbox): DesktopProviderHandle {
  return {
    sessionId: sandbox.sandboxId,
    setTimeout: (timeout) => sandbox.setTimeout(timeout),
    async viewer() {
      // SDK instances cannot recover a previous stream's in-memory auth key.
      // Reconnect explicitly rotates the VNC stream while preserving desktop apps.
      await sandbox.stream.stop(); await sandbox.stream.start({ requireAuth: true });
      return sandbox.stream.getUrl({ authKey: sandbox.stream.getAuthKey(), resize: "scale" });
    },
    screenshot: () => sandbox.screenshot(),
    async action(action) {
      switch (action.type) {
        // SDK open() interpolates its argument without shell quoting. Use the
        // fixed Chrome launcher with one properly quoted, already-validated URL.
        case "open_url": await sandbox.launch("google-chrome", quoteShell(action.url)); break;
        case "click": await sandbox.leftClick(action.x, action.y); break;
        case "type_text": await sandbox.write(action.text, { chunkSize: 100, delayInMs: 0 }); break;
        case "press_key": await sandbox.press(action.key); break;
        case "scroll": await sandbox.scroll(action.direction, action.amount); break;
      }
    },
  };
}
const e2bProvider: DesktopProvider = {
  async inspect(id) { return toInfo(await Sandbox.getInfo(id, providerOptions())); },
  async find(metadata) {
    const paginator = Sandbox.list({ ...providerOptions(), query: { metadata, state: ["running", "paused"] }, limit: 100 });
    const found: DesktopProviderInfo[] = [];
    for (let page = 0; page < 3 && paginator.hasNext; page++) found.push(...(await paginator.nextItems()).map(toInfo));
    if (paginator.hasNext) throw new DesktopRuntimeError("Too many matching desktops need recovery. Check the E2B dashboard before continuing.", 409, "DESKTOP_CREATE_UNCERTAIN");
    return found;
  },
  async create(metadata) {
    return adaptSandbox(await Sandbox.create({ ...providerOptions(), resolution: [DESKTOP_WIDTH, DESKTOP_HEIGHT], timeoutMs: DESKTOP_IDLE_SECONDS * 1000, metadata, lifecycle: { onTimeout: "pause", autoResume: false }, network: { denyOut: privateNetworks } }));
  },
  async connect(id) { return adaptSandbox(await Sandbox.connect(id, providerOptions())); },
  async pause(id) { await Sandbox.pause(id, providerOptions()); },
  async kill(id) { await Sandbox.kill(id, providerOptions()); },
};
const desktopRuntime = createDesktopRuntime({ store: agentDesktopStore, provider: e2bProvider });
export const { getDesktopSession, startDesktopSession, reconnectDesktopSession, pauseDesktopSession, resetDesktopSession, closeDesktopSession, performDesktopAction, captureDesktopPreview } = desktopRuntime;
