import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, routines, agentConfig } from "@/db";
import { RoutineError, sameRoutineFields, type CreateRoutineInput, type UpdateRoutineInput, type DeleteRoutineInput, type RoutineFields } from "@/lib/agent-routines-validation";
import { cancelPendingRoutineRunsForUser } from "@/db/routine-runs";

type RoutineDatabase = Pick<typeof db, "insert" | "select" | "update" | "delete" | "transaction">;
const version = sql<string>`${routines}.${sql.identifier("xmin")}::text`;
const selection = { routineId: routines.routineId, agentId: routines.agentId, name: routines.name, goal: routines.goal,
  instructions: routines.instructions, schedule: routines.schedule, tools: routines.tools, isActive: routines.isActive,
  nextRunAt: routines.nextRunAt, createdAt: routines.createdAt, version: version.as("version"), browser: routines.browser };
const ownerScope = (email: string, agentId: string) => and(eq(routines.userEmail, email.trim().toLowerCase()), eq(routines.agentId, agentId), eq(routines.mode, "routine"));
const notFound = () => new RoutineError("This routine is unavailable.", 404, "ROUTINE_NOT_FOUND");
const conflict = () => new RoutineError("This routine changed since it was loaded. Reload it before saving.", 409, "ROUTINE_CONFLICT");
const mutableFields = (input: RoutineFields) => ({ name: input.name, goal: input.goal, instructions: input.instructions, schedule: input.schedule, tools: input.tools, browser: input.browser ?? null });

export async function listRoutinesForUser(email: string, agentId: string, database: RoutineDatabase = db) {
  return database.select(selection).from(routines).where(ownerScope(email, agentId)).orderBy(desc(routines.createdAt), desc(routines.id));
}
export async function getRoutineForUser(email: string, agentId: string, routineId: string, database: RoutineDatabase = db) {
  const [record] = await database.select(selection).from(routines).where(and(ownerScope(email, agentId), eq(routines.routineId, routineId))).limit(1);
  return record ?? null;
}
export async function createRoutineForUser(input: CreateRoutineInput, email: string, nextRunAt: Date | null, database: RoutineDatabase = db) {
  const [ownedAgent] = await database.select({ agentId: agentConfig.agentId }).from(agentConfig)
    .where(and(eq(agentConfig.agentId, input.agentId), eq(agentConfig.userEmail, email.trim().toLowerCase()))).limit(1);
  if (!ownedAgent) throw new RoutineError("This agent is unavailable.", 404, "AGENT_NOT_FOUND");
  const [record] = await database.insert(routines).values({ ...mutableFields(input), agentId: input.agentId, routineId: input.routineId,
    userEmail: email.trim().toLowerCase(), isActive: false, nextRunAt })
    .onConflictDoNothing({ target: routines.routineId }).returning(selection);
  if (record) return { routine: record, created: true };
  const existing = await getRoutineForUser(email, input.agentId, input.routineId, database);
  if (existing && sameRoutineFields(existing, input)) return { routine: existing, created: false };
  throw conflict();
}
export async function updateRoutineForUser(input: UpdateRoutineInput, email: string, nextRunAt: Date | null | undefined, database: RoutineDatabase = db) {
  return database.transaction(async (transaction) => {
  const fields = { ...(input.routine ? { ...mutableFields(input.routine),
      // Saving browser instructions/provider/limits requires reviewed activation.
      // Keep the established active-edit behavior for integration-only routines.
      isActive: input.routine.browser ? false : sql<boolean>`case when ${routines.browser} is not null then false else ${routines.isActive} end`,
    } : { isActive: input.isActive }),
    ...(nextRunAt !== undefined ? { nextRunAt } : {}) };
  const [record] = await transaction.update(routines).set(fields)
    .where(and(ownerScope(email, input.agentId), eq(routines.routineId, input.routineId), eq(version, input.expectedVersion))).returning(selection);
  if (record) {
    if (input.routine || input.isActive === false) await cancelPendingRoutineRunsForUser(email, input.agentId, input.routineId,
      nextRunAt !== undefined, transaction);
    return record;
  }
  const existing = await getRoutineForUser(email, input.agentId, input.routineId, transaction);
  if (!existing) throw notFound();
  if (input.routine ? sameRoutineFields(existing, input.routine) : existing.isActive === input.isActive) return existing;
  throw conflict();
  });
}
export async function deleteRoutineForUser(input: DeleteRoutineInput, email: string, database: RoutineDatabase = db) {
  return database.transaction(async (transaction) => {
  const [record] = await transaction.delete(routines)
    .where(and(ownerScope(email, input.agentId), eq(routines.routineId, input.routineId), eq(version, input.expectedVersion))).returning({ routineId: routines.routineId });
  if (record) {
    await cancelPendingRoutineRunsForUser(email, input.agentId, input.routineId, true, transaction);
    return record;
  }
  if (!await getRoutineForUser(email, input.agentId, input.routineId, transaction)) throw notFound();
  throw conflict();
  });
}
