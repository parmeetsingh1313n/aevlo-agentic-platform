import type { Session } from "next-auth";
import { isNativeError } from "node:util/types";
import { isAgentId, isAgentVersion } from "./agent-validation";
import { readRoutineBody, RoutineError } from "./agent-routines-validation";
import { parseMonitorConfig, type MonitorConfig, type MonitorSnapshot, type MonitorSummary } from "./website-monitor";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  getAgent: (email: string, agentId: string) => Promise<unknown>;
  list: (email: string, agentId: string) => Promise<MonitorSummary[]>;
  get: (email: string, agentId: string, monitorId: string) => Promise<MonitorSummary | null>;
  create: (email: string, agentId: string, config: MonitorConfig, conversion?: { routineId: string; expectedVersion: string }) => Promise<MonitorSummary>;
  update: (email: string, agentId: string, monitorId: string, expectedVersion: string, config: MonitorConfig) => Promise<MonitorSummary>;
  preview: (email: string, agentId: string, monitorId: string, expectedVersion: string, snapshots: MonitorSnapshot[]) => Promise<MonitorSummary>;
  active: (email: string, agentId: string, monitorId: string, expectedVersion: string, active: boolean) => Promise<MonitorSummary>;
  remove: (email: string, agentId: string, monitorId: string, expectedVersion: string) => Promise<unknown>;
  checks: (email: string, agentId: string, monitorId: string) => Promise<unknown[]>;
  enqueue: (email: string, agentId: string, monitorId: string, expectedVersion: string) => Promise<{ checkId: string; status: string }>;
  publish: (checkId: string) => Promise<unknown>;
  collect: (input: { userEmail: string; agentId: string; config: MonitorConfig; signal: AbortSignal; authorize?: () => Promise<boolean> }) => Promise<MonitorSnapshot>;
};
const headers = { "Cache-Control": "no-store" };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RoutineError("Send valid monitoring details.", 400, "MONITOR_INVALID_REQUEST");
  return value as Record<string, unknown>;
}
function only(input: Record<string, unknown>, names: string[]) {
  if (Object.keys(input).some(key => !names.includes(key))) throw new RoutineError("Send only the reviewed monitoring details.", 400, "MONITOR_INVALID_REQUEST");
}
function identity(value: unknown): string {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isAgentId(id)) throw new RoutineError("Choose a valid agent or monitor.", 400, "MONITOR_INVALID_REQUEST");
  return id;
}
function revision(value: unknown): string {
  if (!isAgentId(value)) throw new RoutineError("Reload the monitor before changing it.", 400, "MONITOR_INVALID_VERSION");
  return value;
}
function configuration(value: unknown): MonitorConfig {
  const config = parseMonitorConfig(value);
  if (!config) throw new RoutineError("Check the website, extraction fields, watch condition and monitoring schedule.", 400, "MONITOR_INVALID_CONFIG");
  return config;
}

/** All collection is server-owned and happens only after an explicit preview request. */
export function createWebsiteMonitorsHandlers(deps: Dependencies) {
  const handle = async (request: Request, method: "GET" | "POST" | "PATCH" | "DELETE"): Promise<Response> => {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to manage website monitoring." }, { status: 401, headers });
      const params = new URL(request.url).searchParams;
      const input = method === "GET" ? Object.fromEntries(params.entries()) : object(await readRoutineBody(request));
      const agentId = identity(input.agentId);
      if (method === "GET") only(input, ["agentId", "monitorId"]);
      else if (method === "POST") only(input, ["agentId", "config", "routineId", "expectedVersion"]);
      else if (method === "DELETE") only(input, ["agentId", "monitorId", "expectedVersion"]);
      else only(input, ["agentId", "monitorId", "expectedVersion", "action", "config"]);
      if (!await deps.getAgent(email, agentId)) throw new RoutineError("This agent is unavailable.", 404, "AGENT_NOT_FOUND");
      if (method === "GET" && input.monitorId === undefined) return Response.json({ monitors: await deps.list(email, agentId) }, { headers });
      if (method === "POST") {
        const config = configuration(input.config);
        const converting = input.routineId !== undefined;
        if (converting !== (input.expectedVersion !== undefined) || converting && !isAgentVersion(input.expectedVersion))
          throw new RoutineError("Reload the saved routine before converting it.", 400, "MONITOR_INVALID_VERSION");
        if (request.signal.aborted) throw new RoutineError("The monitor request was stopped. Reload to check its saved state.", 499);
        const monitor = await deps.create(email, agentId, config, converting ? { routineId: identity(input.routineId), expectedVersion: input.expectedVersion as string } : undefined);
        return Response.json({ monitor }, { status: 201, headers });
      }
      const monitorId = identity(input.monitorId);
      const expectedVersion = method === "GET" ? undefined : revision(input.expectedVersion);
      const monitor = await deps.get(email, agentId, monitorId);
      if (!monitor) throw new RoutineError("This monitor is unavailable.", 404, "MONITOR_NOT_FOUND");
      if (method === "GET") return Response.json({ checks: await deps.checks(email, agentId, monitorId) }, { headers });
      if (monitor.version !== expectedVersion) throw new RoutineError("This monitor changed. Reload it before continuing.", 409, "MONITOR_CONFLICT");
      if (request.signal.aborted) throw new RoutineError("The monitor request was stopped. Reload to check its saved state.", 499);
      if (method === "DELETE") {
        await deps.remove(email, agentId, monitorId, expectedVersion!);
        return Response.json({ deleted: true, monitorId }, { headers });
      }
      const action = input.action;
      if (!["edit", "preview", "activate", "pause", "check-now"].includes(String(action)) || (action === "edit") !== Object.hasOwn(input, "config"))
        throw new RoutineError("Choose a valid monitoring action.", 400, "MONITOR_INVALID_ACTION");
      if (action === "edit") return Response.json({ monitor: await deps.update(email, agentId, monitorId, expectedVersion!, configuration(input.config)) }, { headers });
      if (action === "activate" || action === "pause") return Response.json({ monitor: await deps.active(email, agentId, monitorId, expectedVersion!, action === "activate") }, { headers });
      if (action === "check-now") {
        const check = await deps.enqueue(email, agentId, monitorId, expectedVersion!);
        if (check.status === "queued") {
          try { await deps.publish(check.checkId); } catch { /* The durable scanner publishes the accepted receipt. */ }
        }
        return Response.json({ check }, { status: ["queued", "running"].includes(check.status) ? 202 : 200, headers });
      }
      const authorize = async () => {
        if (request.signal.aborted) return false;
        const latest = await deps.get(email, agentId, monitorId);
        return latest?.version === expectedVersion;
      };
      const snapshots: MonitorSnapshot[] = [];
      for (let read = 0; read < 2; read++) {
        if (!await authorize()) throw new RoutineError("This monitor changed during preview. Reload it before trying again.", 409, "MONITOR_CONFLICT");
        const signal = AbortSignal.any([
          request.signal,
          AbortSignal.timeout(Math.min(monitor.config.limits.timeoutSeconds, 450) * 1000),
        ]);
        snapshots.push(await deps.collect({ userEmail: email, agentId, config: monitor.config, signal, authorize }));
      }
      if (!await authorize()) throw new RoutineError("This monitor changed during preview. Reload it before trying again.", 409, "MONITOR_CONFLICT");
      return Response.json({ monitor: await deps.preview(email, agentId, monitorId, expectedVersion!, snapshots) }, { headers });
    } catch (error) {
      if (error instanceof RoutineError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
      if (isNativeError(error) && error.name === "MonitorError") {
        const storage = error as Error & { status?: number; code?: string };
        if ([400, 404, 409, 413, 499, 503].includes(storage.status ?? 0) && typeof storage.code === "string" &&
          /^(?:MONITOR_[A-Z_]{1,56}|AGENT_NOT_FOUND)$/.test(storage.code))
          return Response.json({ error: storage.message.slice(0, 1000), code: storage.code }, { status: storage.status, headers });
      }
      return Response.json({ error: "The monitoring request could not be completed. Reload to check the saved state or try the preview again.", code: "MONITOR_REQUEST_FAILED" }, { status: 503, headers });
    }
  };
  return { GET: (request: Request) => handle(request, "GET"), POST: (request: Request) => handle(request, "POST"),
    PATCH: (request: Request) => handle(request, "PATCH"), DELETE: (request: Request) => handle(request, "DELETE") };
}
