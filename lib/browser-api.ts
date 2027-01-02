import type { Session } from "next-auth";
import type { BrowserSessionSummary } from "./browser-session-summary";
import { isAgentId } from "./agent-validation";
import { privateLoginOrigin } from "./private-login";
import { browserProviderSchema, browserTargetSchema, BrowserRuntimeError, type BrowserProvider, type BrowserSession, type BrowserActionResult } from "./browser-types";

type Operation<Expected extends string | null = string> = (email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal, expectedSessionId?: Expected) => Promise<BrowserSession>;
export type BrowserApiDependencies = {
  loginSites?: (email: string, agentId: string) => Promise<string[]>;
  forgetLogin?: (email: string, agentId: string, origin: string) => Promise<void>;
  summaries: (email: string, agentId: string) => Promise<BrowserSessionSummary[]>;
  getSession: () => Promise<Session | null>;
  getAgent: (email: string, agentId: string) => Promise<{ agentId: string } | null>;
  inspect: Operation; start: Operation; reconnect: Operation; close: Operation; reset: Operation<string | null>; heartbeat: Operation;
  preview: (email: string, agentId: string, provider: BrowserProvider, signal?: AbortSignal) => Promise<Uint8Array | null>;
  navigate: (email: string, agentId: string, provider: BrowserProvider, url: string, signal?: AbortSignal, expectedSessionId?: string) => Promise<BrowserActionResult>;
};
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };
class BrowserRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const invalid = (): never => { throw new BrowserRequestError("Send valid browser details."); };
function checkedIdentity(input: Record<string, unknown>) {
  const agentId = typeof input.agentId === "string" ? input.agentId.trim().toLowerCase() : "";
  const provider = browserProviderSchema.safeParse(input.provider);
  if (!isAgentId(agentId) || !provider.success) return invalid();
  return { agentId, provider: provider.data };
}
function query(request: Request, preview = false) {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !["agentId", "provider", ...(preview ? ["frame"] : [])].includes(key)) || params.getAll("agentId").length !== 1 || params.getAll("provider").length !== 1 ||
    preview && params.has("frame") && (params.getAll("frame").length !== 1 || !/^\d{1,20}$/.test(params.get("frame") ?? ""))) invalid();
  return checkedIdentity({ agentId: params.get("agentId"), provider: params.get("provider") });
}
async function body(request: Request, allowed: string[]) {
  if (request.headers.get("origin") !== new URL(request.url).origin) throw new BrowserRequestError("Open this browser from your Aevlo workspace.", 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") throw new BrowserRequestError("Send browser details as JSON.", 415);
  const length = request.headers.get("content-length");
  if (length !== null && !/^\d+$/.test(length)) invalid();
  if (Number(length) > 4096) throw new BrowserRequestError("Browser details are too large.", 413);
  if (!request.body) return invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) { await reader.cancel(); throw new BrowserRequestError("Browser details are too large.", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const data = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)); } catch { return invalid(); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).some(key => !allowed.includes(key))) return invalid();
  return parsed as Record<string, unknown>;
}
function failure(error: unknown) {
  if (error instanceof BrowserRequestError || error instanceof BrowserRuntimeError) return Response.json({ error: error.message }, { status: error.status, headers });
  return Response.json({ error: "The browser request could not be confirmed. Refresh its status before repeating an action." }, { status: 503, headers });
}
export function createBrowserHandlers(deps: BrowserApiDependencies) {
  async function owner() {
    const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
    if (!email) throw new BrowserRequestError("Sign in to use your agent's browser.", 401);
    return email;
  }
  async function verify(email: string, id: string, request: Request) {
    const agent = await deps.getAgent(email, id);
    if (!agent || agent.agentId !== id) throw new BrowserRequestError("This agent is unavailable.", 404);
    if (request.signal.aborted) throw new BrowserRequestError("The browser request was stopped.", 499);
  }
  async function handle(request: Request, method: "GET" | "POST" | "PATCH") {
    try {
      const email = await owner();
      const input: Record<string, unknown> = method === "GET" ? query(request) : await body(request, method === "PATCH" ? ["agentId", "provider", "action", "confirmReset", "expectedSessionId"] : ["agentId", "provider"]);
      const { agentId, provider } = checkedIdentity(input);
      const action = input.action;
      if (method === "PATCH" && (typeof action !== "string" || !["reconnect", "close", "reset", "heartbeat"].includes(action) || action === "reset" && input.confirmReset !== true || action !== "reset" && input.confirmReset !== undefined)) invalid();
      const expected = browserTargetSchema.shape.sessionId.nullish().safeParse(input.expectedSessionId);
      if (!expected.success || expected.data !== undefined && action !== "reset" && (action !== "close" || expected.data === null)) return invalid();
      await verify(email, agentId, request);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55_000)]);
      const op = method === "GET" ? deps.inspect : method === "POST" ? deps.start : action === "close" ? deps.close : action === "heartbeat" ? deps.heartbeat : deps.reconnect;
      const browser = action === "reset"
        ? await deps.reset(email, agentId, provider, signal, expected.data)
        : await op(email, agentId, provider, signal, expected.data ?? undefined);
      return Response.json({ browser }, { headers });
    } catch (error) { return failure(error); }
  }
  return {
    GET: (request: Request) => handle(request, "GET"), POST: (request: Request) => handle(request, "POST"), PATCH: (request: Request) => handle(request, "PATCH"),
    async LOGINS(request: Request) {
      try {
        const email = await owner();
        const params = new URL(request.url).searchParams;
        const deleting = request.method === "DELETE";
        const input: Record<string, unknown> = deleting ? await body(request, ["agentId", "origin"]) : { agentId: params.get("agentId") };
        const { agentId } = checkedIdentity({ ...input, provider: "steel" });
        await verify(email, agentId, request);
        if (deleting) {
          if (!deps.forgetLogin || typeof input.origin !== "string" || privateLoginOrigin(input.origin) !== input.origin) return invalid();
          await deps.forgetLogin(email, agentId, input.origin);
          return Response.json({ forgotten: true }, { headers });
        }
        if (!deps.loginSites || request.method !== "GET" || params.size !== 1) return invalid();
        return Response.json({ origins: await deps.loginSites(email, agentId) }, { headers });
      } catch (error) { return failure(error); }
    },
    async SUMMARIES(request: Request) {
      try {
        const email = await owner();
        const params = new URL(request.url).searchParams;
        const agentId = params.get("agentId")?.trim().toLowerCase();
        if (params.size !== 1 || !isAgentId(agentId)) return invalid();
        await verify(email, agentId, request);
        return Response.json({ summaries: await deps.summaries(email, agentId) }, { headers });
      } catch (error) { return failure(error); }
    },
    async PREVIEW(request: Request) {
      try {
        const email = await owner(); const { agentId, provider } = query(request, true); await verify(email, agentId, request);
        const image = await deps.preview(email, agentId, provider, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
        if (!image) return new Response(null, { status: 204, headers });
        if (image.byteLength > 128 * 1024) throw new BrowserRequestError("The browser preview is too large.", 502);
        return new Response(new Uint8Array(image), { headers: { ...headers, "Content-Type": "image/jpeg" } });
      } catch (error) { return failure(error); }
    },
    async ACTION(request: Request) {
      try {
        const email = await owner(); const input = await body(request, ["agentId", "provider", "action", "expectedSessionId"]);
        const { agentId, provider } = checkedIdentity(input);
        const target = browserTargetSchema.shape.sessionId.optional().safeParse(input.expectedSessionId);
        if (!target.success) return invalid();
        const action = input.action as Record<string, unknown> | null;
        if (!action || Array.isArray(action) || Object.keys(action).some(key => !["type", "url"].includes(key)) || action.type !== "open_url" || typeof action.url !== "string" || action.url.length > 2048) return invalid();
        await verify(email, agentId, request);
        const result = await deps.navigate(email, agentId, provider, action.url, AbortSignal.any([request.signal, AbortSignal.timeout(35_000)]), target.data);
        return Response.json({ result }, { headers });
      } catch (error) { return failure(error); }
    },
  };
}
