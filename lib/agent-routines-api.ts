import type { Session } from "next-auth";
import type { ToolCatalogItem } from "./tool-catalog";
import type { AgentToolReadiness } from "./agent-tool-readiness";
import { RoutineError, readRoutineBody, routineAgentId, routineSummary, sameRoutineFields, sameRoutineSchedule,
  validateCreateRoutineInput, validateUpdateRoutineInput, validateDeleteRoutineInput,
  type CreateRoutineInput, type UpdateRoutineInput, type DeleteRoutineInput, type RoutineRecordSummary, type RoutineSchedule } from "./agent-routines-validation";

type RoutineAgent = { agentId: string; tools: string[]; composioSessionId: string | null };
type Dependencies = {
  getSession: () => Promise<Session | null>;
  getAgent: (email: string, agentId: string) => Promise<RoutineAgent | null>;
  catalog: () => Promise<ToolCatalogItem[]>;
  readiness: (agent: RoutineAgent, email: string, catalog: ToolCatalogItem[], signal: AbortSignal) => Promise<AgentToolReadiness[]>;
  list: (email: string, agentId: string) => Promise<RoutineRecordSummary[]>;
  get: (email: string, agentId: string, routineId: string) => Promise<RoutineRecordSummary | null>;
  create: (input: CreateRoutineInput, email: string, nextRunAt: Date | null) => Promise<{ routine: RoutineRecordSummary; created: boolean }>;
  update: (input: UpdateRoutineInput, email: string, nextRunAt: Date | null | undefined) => Promise<RoutineRecordSummary>;
  delete: (input: DeleteRoutineInput, email: string) => Promise<{ routineId: string }>;
  nextRun: (schedule: RoutineSchedule, now: Date) => Date | null;
  now?: () => Date;
};
const headers = { "Cache-Control": "no-store" };
export function createAgentRoutinesHandlers(deps: Dependencies) {
  async function handle(request: Request, method: "GET" | "POST" | "PATCH" | "DELETE") {
    try {
      const email = (await deps.getSession())?.user?.email?.trim().toLowerCase();
      if (!email) return Response.json({ error: "Sign in to manage routines." }, { status: 401, headers });
      const body = method === "GET" ? { agentId: new URL(request.url).searchParams.get("agentId") } : await readRoutineBody(request);
      if (body && typeof body === "object" && "privateLogin" in body &&
          (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"))
        throw new RoutineError("Save private sign-in from your workspace.", 403, "INVALID_PRIVATE_LOGIN");
      const input = method === "POST" ? validateCreateRoutineInput(body) : method === "PATCH" ? validateUpdateRoutineInput(body)
        : method === "DELETE" ? validateDeleteRoutineInput(body) : { agentId: routineAgentId((body as { agentId: unknown }).agentId) };
      const agent = await deps.getAgent(email, input.agentId);
      if (!agent) throw new RoutineError("This agent is unavailable.", 404, "AGENT_NOT_FOUND");
      const catalog = await deps.catalog();
      if (method === "GET") return Response.json({ routines: (await deps.list(email, input.agentId)).map((record) => routineSummary(record, catalog)) }, { headers });
      const write = input as CreateRoutineInput | UpdateRoutineInput | DeleteRoutineInput;
      const current = await deps.get(email, write.agentId, write.routineId);
      if (method === "POST" && current) {
        if ((input as CreateRoutineInput).privateLogin) throw new RoutineError("This routine already exists. Review its saved sign-in before changing it.", 409, "ROUTINE_CONFLICT");
        if (!sameRoutineFields(current, input as CreateRoutineInput)) throw new RoutineError("This creation request already belongs to a different routine draft.", 409, "ROUTINE_CONFLICT");
        return Response.json({ routine: routineSummary(current, catalog), created: false }, { headers });
      }
      if (method !== "POST" && !current) throw new RoutineError("This routine is unavailable.", 404, "ROUTINE_NOT_FOUND");
      if (method === "PATCH" && current) {
        const desired = input as UpdateRoutineInput;
        if (desired.privateLogin === undefined && (desired.routine ? sameRoutineFields(current, desired.routine) : current.isActive === desired.isActive)) {
          // An earlier successful write may have lost its response. Returning
          // the persisted result does not repeat activation or alter scheduling.
          return Response.json({ routine: routineSummary(current, catalog) }, { headers });
        }
        if (desired.routine?.browser && current.hasPrivateLogin && desired.privateLogin === undefined &&
          (current.browser?.provider !== desired.routine.browser.provider || current.browser?.binding?.websiteUrl !== desired.routine.browser.binding?.websiteUrl))
          throw new RoutineError("Replace or remove the private sign-in when changing the website or browser.", 400, "INVALID_PRIVATE_LOGIN");
      }
      if (method === "DELETE") {
        const deleted = await deps.delete(input as DeleteRoutineInput, email);
        return Response.json({ deleted: true, routineId: deleted.routineId }, { headers });
      }
      const update = input as UpdateRoutineInput;
      const desired = method === "POST" ? input as CreateRoutineInput : update.routine ?? current!;
      const requiresTools = method === "POST" || Boolean(update.routine) || update.isActive === true;
      if (requiresTools && desired.tools.length) {
        const unavailable = desired.tools.filter((slug) => !catalog.some((tool) => tool.slug === slug && tool.isActive));
        if (unavailable.length) throw new RoutineError("One or more required integrations are unavailable. Update the routine’s tools.", 400, "ROUTINE_TOOLS_UNAVAILABLE");
        let readiness: AgentToolReadiness[];
        try { readiness = await deps.readiness(agent, email, catalog, AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])); }
        catch { throw new RoutineError("Connection status could not be checked. Refresh the tools before saving this routine.", 503, "ROUTINE_TOOLS_NOT_READY"); }
        if (desired.tools.some((slug) => {
          const matches = readiness.filter((state) => state.slug === slug);
          return !agent.tools.includes(slug) || matches.length !== 1 || !matches[0].enabled || matches[0].connection !== "ready";
        })) throw new RoutineError("Enable and connect the required tools before saving or activating this routine.", 409, "ROUTINE_TOOLS_NOT_READY");
        const latest = await deps.getAgent(email, input.agentId);
        if (!latest || JSON.stringify([...latest.tools].sort()) !== JSON.stringify([...agent.tools].sort())) {
          throw new RoutineError("The agent’s tool selection changed. Refresh before saving this routine.", 409, "ROUTINE_TOOLS_NOT_READY");
        }
      }
      if (request.signal.aborted) throw new RoutineError("The routine request was stopped. Reload to check its saved state.", 499);
      const scheduleChanged = method === "PATCH" && update.routine && !sameRoutineSchedule(current!.schedule, update.routine.schedule);
      // Content changes leave scheduling state untouched, including elapsed
      // one-time schedules. Only a new schedule or activation needs a future run.
      const preserveNextRun = method === "PATCH" && update.routine && !scheduleChanged;
      const nextRunAt = preserveNextRun ? undefined : method === "PATCH" && update.isActive === false ? null : deps.nextRun(desired.schedule, deps.now?.() ?? new Date());
      if ((method === "POST" || scheduleChanged || update.isActive === true) && !nextRunAt) throw new RoutineError("This schedule has no future run. Choose a future start date or time.", 400, "INVALID_ROUTINE_SCHEDULE");
      if (method === "POST") {
        const created = await deps.create(input as CreateRoutineInput, email, nextRunAt!);
        return Response.json({ routine: routineSummary(created.routine, catalog), created: created.created }, { status: created.created ? 201 : 200, headers });
      }
      const updated = await deps.update(update, email, nextRunAt);
      return Response.json({ routine: routineSummary(updated, catalog) }, { headers });
    } catch (error) {
      if (error instanceof RoutineError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
      return Response.json({ error: "The routine request could not be completed. Reload the routines to check their saved state.", code: "ROUTINE_REQUEST_FAILED" }, { status: 503, headers });
    }
  }
  return { GET: (request: Request) => handle(request, "GET"), POST: (request: Request) => handle(request, "POST"),
    PATCH: (request: Request) => handle(request, "PATCH"), DELETE: (request: Request) => handle(request, "DELETE") };
}
