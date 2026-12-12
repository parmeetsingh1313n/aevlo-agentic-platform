import { createServer, IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { workerReadiness, type WorkerReadinessReport } from "./readiness";

type Options = {
  jobsEnabled?: boolean;
  readiness?: WorkerReadinessReport;
  inngestHandler?: RequestListener;
  bodyLimitBytes?: number;
  bodyTimeoutMs?: number;
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  onShutdown?: () => Promise<void>;
  reportError?: (error: unknown) => void;
};

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(response: ServerResponse, status: number, body: Record<string, unknown>, close = false) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(close ? { connection: "close" } : {}) });
  response.end(JSON.stringify(body));
}

/** Validate and cap bytes before the SDK's otherwise unbounded Node reader. */
function readBody(request: IncomingMessage, limit: number, timeout: number): Promise<Buffer> {
  const length = request.headers["content-length"];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) {
    request.resume();
    return Promise.reject(new RequestError(413, "Request body exceeds the worker limit."));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0;
    const cleanup = () => {
      clearTimeout(timer); request.off("data", data); request.off("end", end); request.off("error", error); request.off("aborted", aborted);
    };
    const fail = (reason: Error) => { cleanup(); request.resume(); reject(reason); };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) fail(new RequestError(413, "Request body exceeds the worker limit."));
      else chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks)); };
    const error = () => fail(new RequestError(400, "Request body could not be read."));
    const aborted = () => fail(new RequestError(400, "Request body was interrupted."));
    const timer = setTimeout(() => fail(new RequestError(408, "Request body timed out.")), timeout);
    request.on("data", data); request.once("end", end); request.once("error", error); request.once("aborted", aborted);
  });
}

/** Replay the original bytes and headers so SDK signature verification is intact. */
function replayRequest(request: IncomingMessage, body: Buffer): IncomingMessage {
  const replay = new IncomingMessage(request.socket);
  replay.method = request.method; replay.url = request.url;
  replay.headers = request.headers; replay.rawHeaders = request.rawHeaders;
  replay.httpVersion = request.httpVersion;
  // The original body is fully read. Otherwise IncomingMessage's auto-destroy
  // treats this replay as aborted and closes the real response socket.
  replay.complete = true;
  replay.push(body); replay.push(null);
  return replay;
}

export function createWorkerServer(options: Options = {}) {
  const {
    jobsEnabled = false, inngestHandler, bodyLimitBytes = 2 * 1024 * 1024,
    bodyTimeoutMs = 30_000, requestTimeoutMs = 1_200_000, shutdownTimeoutMs = 1_200_000,
    onShutdown = async () => {}, reportError = () => console.error("The worker request failed."),
  } = options;
  if (jobsEnabled && !inngestHandler) throw new Error("Enabled worker jobs require an Inngest handler.");
  const readinessEnvironment = { AEVLO_WORKER_JOBS_ENABLED: jobsEnabled ? "1" : "0" };
  const readiness = jobsEnabled && options.readiness ? options.readiness : workerReadiness(readinessEnvironment);
  const sockets = new Set<Socket>(); const activeHandlers = new Set<Promise<void>>();
  let closing = false; let shutdownPromise: Promise<void> | undefined;
  const server = createServer((request, response) => {
    // Requests active at shutdown become idle later; close those connections
    // after their response completes instead of waiting for the force deadline.
    response.once("finish", () => { if (closing) server.closeIdleConnections(); });
    const handle = async () => {
      let pathname: string;
      try { pathname = new URL(request.url || "/", "http://worker.invalid").pathname; }
      catch { json(response, 400, { error: "Invalid request URL." }, true); return; }
      if (pathname === "/ready") {
        if (!["GET", "HEAD"].includes(request.method || "")) { response.setHeader("allow", "GET, HEAD"); json(response, 405, { error: "Method not allowed." }, closing); return; }
        const report = closing ? workerReadiness(readinessEnvironment, { shuttingDown: true }) : readiness;
        json(response, report.status === "ready" && jobsEnabled ? 200 : 503, report, closing); return;
      }
      if (closing) { json(response, 503, { error: "Worker is shutting down." }, true); return; }
      if (pathname === "/health") {
        if (!["GET", "HEAD"].includes(request.method || "")) { response.setHeader("allow", "GET, HEAD"); json(response, 405, { error: "Method not allowed." }); return; }
        json(response, 200, { status: "ok", service: "aevlo-worker", jobsEnabled }); return;
      }
      if (pathname !== "/api/inngest") { json(response, 404, { error: "Not found." }); return; }
      if (!jobsEnabled) { json(response, 503, { error: "Worker jobs are disabled." }, true); return; }
      if (!["GET", "POST", "PUT"].includes(request.method || "")) { response.setHeader("allow", "GET, POST, PUT"); json(response, 405, { error: "Method not allowed." }, true); return; }
      const deadline = setTimeout(() => json(response, 504, { error: "Worker request timed out." }, true), requestTimeoutMs);
      const clear = () => clearTimeout(deadline);
      response.once("finish", clear); response.once("close", clear);
      try {
        const body = await readBody(request, bodyLimitBytes, bodyTimeoutMs);
        if (!response.destroyed && !response.writableEnded) await inngestHandler!(replayRequest(request, body), response);
      } catch (error) {
        if (error instanceof RequestError) json(response, error.status, { error: error.message }, true);
        else { reportError(error); json(response, 500, { error: "Worker request failed." }, true); }
      }
    };
    // HTTP completion/disconnection does not mean claimed work has stopped.
    const work = handle().catch((error) => { reportError(error); json(response, 500, { error: "Worker request failed." }, true); });
    activeHandlers.add(work);
    void work.then(() => activeHandlers.delete(work), () => activeHandlers.delete(work));
  });
  server.requestTimeout = bodyTimeoutMs;
  server.headersTimeout = Math.min(30_000, bodyTimeoutMs);
  server.keepAliveTimeout = 5_000;
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  server.on("clientError", (_error, socket) => { if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); });

  function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    closing = true;
    shutdownPromise = new Promise<void>((resolve) => {
      let expired = false;
      const timer = setTimeout(() => { expired = true; for (const socket of sockets) socket.destroy(); resolve(); }, shutdownTimeoutMs);
      const drained = new Promise<void>((done) => {
        if (!server.listening) { done(); return; }
        server.close(() => done()); server.closeIdleConnections();
      });
      void Promise.all([drained, ...activeHandlers]).then(() => {
        if (!expired) return onShutdown();
      }).then(() => { clearTimeout(timer); resolve(); }, (error) => { reportError(error); clearTimeout(timer); resolve(); });
    });
    return shutdownPromise;
  }
  return { server, shutdown };
}
