import type { Session } from "next-auth";
import { RoutineError, readRoutineBody, routineAgentId } from "./agent-routines-validation";
import { routineHistoryCursor, validateManualRoutineRun, type ManualRoutineRunInput, type RoutineRunStatus, type RoutineHistoryCursor } from "./routine-run-validation";

type Dependencies = {
  getSession: () => Promise<Session | null>;
  getAgent: (email: string, agentId: string) => Promise<unknown>;
  enqueue: (input: ManualRoutineRunInput, email: string) => Promise<{ runId: string; status: RoutineRunStatus }>;
  publish: (runId: string) => Promise<unknown>;
  list: (email: string, agentId: string) => Promise<unknown[]>;
  listPage?: (email: string, agentId: string, options: { before?: RoutineHistoryCursor; limit: number }) => Promise<{ runs: unknown[]; nextCursor: string | null }>;
};
const headers = { "Cache-Control": "no-store" };
export function createRoutineRunsHandlers(deps: Dependencies) {
  const handle = async (request: Request, method: "GET" | "POST") => {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to view or run routines." }, { status: 401, headers });
      const input = method === "POST" ? validateManualRoutineRun(await readRoutineBody(request)) : { agentId: routineAgentId(new URL(request.url).searchParams.get("agentId")) };
      if (!await deps.getAgent(email, input.agentId)) throw new RoutineError("This agent is unavailable.", 404, "AGENT_NOT_FOUND");
      if (method === "GET") {
        const params = new URL(request.url).searchParams;
        const cursorValue = params.get("before");
        const before = cursorValue === null ? undefined : routineHistoryCursor(cursorValue);
        const limitValue = params.get("limit");
        const limit = limitValue === null ? 20 : Number(limitValue);
        if (before === null || !Number.isInteger(limit) || limit < 1 || limit > 50)
          throw new RoutineError("Reload routine history to continue.", 400, "ROUTINE_HISTORY_INVALID_PAGE");
        return Response.json(deps.listPage ? await deps.listPage(email, input.agentId, { before, limit }) : { runs: await deps.list(email, input.agentId) }, { headers });
      }
      if (request.signal.aborted) throw new RoutineError("The run request was stopped. Refresh to check its status.", 499);
      const run = await deps.enqueue(input as ManualRoutineRunInput, email);
      // The database receipt is the outbox. A publish failure stays accepted;
      // the cron re-publishes its stable event ID rather than creating a run.
      if (run.status === "queued") {
        try { await deps.publish(run.runId); } catch { /* Durable cron recovery. */ }
      }
      return Response.json({ run }, { status: run.status === "queued" || run.status === "running" ? 202 : 200, headers });
    } catch (error) {
      if (error instanceof RoutineError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
      return Response.json({ error: "The run request could not be confirmed. Refresh its status before trying again.", code: "ROUTINE_RUN_UNCONFIRMED" }, { status: 503, headers });
    }
  };
  return { GET: (request: Request) => handle(request, "GET"), POST: (request: Request) => handle(request, "POST") };
}
