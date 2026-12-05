import type { Session } from "next-auth";
import { isAgentId } from "./agent-validation";
import { DesktopRuntimeError, type DesktopSession } from "./desktop-types";

type DesktopOperation = (ownerEmail: string, agentId: string, signal?: AbortSignal) => Promise<DesktopSession>;
export type DesktopApiDependencies = {
  getSession: () => Promise<Session | null>;
  getAgent: (ownerEmail: string, agentId: string) => Promise<{ agentId: string } | null>;
  inspect: DesktopOperation;
  start: DesktopOperation;
  reconnect: DesktopOperation;
  pause: DesktopOperation;
  reset: DesktopOperation;
  heartbeat: DesktopOperation;
  capturePreview: (ownerEmail: string, agentId: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
};

const MAX_BODY_BYTES = 4096;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };
class DesktopRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}
function invalid(message = "Send valid desktop details."): never {
  throw new DesktopRequestError(message, 400, "INVALID_DESKTOP_REQUEST");
}
function agentId(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isAgentId(normalized)) invalid("Choose a valid agent.");
  return normalized;
}
function requestBody(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !allowed.includes(key))) invalid();
  return body;
}
function queryAgent(request: Request, preview = false): string {
  const query = new URL(request.url).searchParams;
  const allowed = preview ? ["agentId", "frame"] : ["agentId"];
  if (Array.from(query.keys()).some((key) => !allowed.includes(key)) || query.getAll("agentId").length !== 1) invalid();
  if (preview && query.has("frame") && (query.getAll("frame").length !== 1 || !/^\d{1,20}$/.test(query.get("frame") ?? ""))) invalid();
  return agentId(query.get("agentId"));
}
function verifyOrigin(request: Request) {
  // Cookie authentication needs a CSRF boundary even for JSON writes. Do not
  // accept forwarded or client-provided hosts as an alternate trusted origin.
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    throw new DesktopRequestError("Open this desktop from your Aevlo workspace.", 403, "DESKTOP_ORIGIN_REJECTED");
  }
}
async function readBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new DesktopRequestError("Send desktop details as JSON.", 415, "INVALID_DESKTOP_CONTENT_TYPE");
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) invalid();
  if (Number(declared) > MAX_BODY_BYTES) throw new DesktopRequestError("Desktop details are too large.", 413, "DESKTOP_REQUEST_TOO_LARGE");
  if (!request.body) invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new DesktopRequestError("Desktop details are too large.", 413, "DESKTOP_REQUEST_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof DesktopRequestError) throw error;
    if (request.signal.aborted) throw new DesktopRequestError("The desktop request was stopped.", 499, "DESKTOP_REQUEST_STOPPED");
    invalid();
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { invalid(); }
}
function failure(error: unknown): Response {
  if (error instanceof DesktopRequestError || error instanceof DesktopRuntimeError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
  }
  // Provider responses can contain stream tokens, secrets and signed URLs.
  // Only deliberate runtime errors cross this public boundary.
  return Response.json({ error: "The desktop could not be reached. Try reconnecting from your workspace.", code: "DESKTOP_REQUEST_FAILED" }, { status: 503, headers });
}

export function createDesktopHandlers(deps: DesktopApiDependencies) {
  async function owner(): Promise<string> {
    const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
    if (!email) throw new DesktopRequestError("Sign in to use your agent’s desktop.", 401, "DESKTOP_AUTH_REQUIRED");
    return email;
  }
  async function verifyAgent(email: string, id: string) {
    const agent = await deps.getAgent(email, id);
    if (!agent || agent.agentId !== id) throw new DesktopRequestError("This agent is unavailable.", 404, "DESKTOP_AGENT_NOT_FOUND");
  }
  async function handle(request: Request, method: "GET" | "POST" | "PATCH" | "DELETE") {
    try {
      const email = await owner();
      if (method !== "GET") verifyOrigin(request);
      const body = method === "GET" ? { agentId: queryAgent(request) }
        : requestBody(await readBody(request), method === "PATCH" ? ["agentId", "action"] : method === "DELETE" ? ["agentId", "confirmReset"] : ["agentId"]);
      const id = agentId(body.agentId);
      if (method === "PATCH" && (typeof body.action !== "string" || !["pause", "heartbeat", "reconnect"].includes(body.action))) invalid("Choose a valid desktop action.");
      if (method === "DELETE" && body.confirmReset !== true) invalid("Confirm the reset before deleting this desktop’s saved browser state.");
      await verifyAgent(email, id);
      if (request.signal.aborted) throw new DesktopRequestError("The desktop request was stopped.", 499, "DESKTOP_REQUEST_STOPPED");
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55_000)]);
      const operation = method === "GET" ? deps.inspect : method === "POST" ? deps.start : method === "DELETE" ? deps.reset
        : body.action === "pause" ? deps.pause : body.action === "heartbeat" ? deps.heartbeat : deps.reconnect;
      const desktop = await operation(email, id, signal);
      return Response.json({ desktop }, { headers });
    } catch (error) { return failure(error); }
  }
  return {
    GET: (request: Request) => handle(request, "GET"),
    POST: (request: Request) => handle(request, "POST"),
    PATCH: (request: Request) => handle(request, "PATCH"),
    DELETE: (request: Request) => handle(request, "DELETE"),
    async PREVIEW(request: Request) {
      try {
        const email = await owner();
        const id = queryAgent(request, true);
        await verifyAgent(email, id);
        if (request.signal.aborted) throw new DesktopRequestError("The desktop request was stopped.", 499, "DESKTOP_REQUEST_STOPPED");
        const preview = await deps.capturePreview(email, id, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
        if (!preview) return new Response(null, { status: 204, headers });
        return new Response(new Uint8Array(preview), { headers: { ...headers, "Content-Type": "image/jpeg" } });
      } catch (error) { return failure(error); }
    },
  };
}
