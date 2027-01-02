import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, routines, agentConfig } from "@/db";
import { RoutineError, sameRoutineFields, type CreateRoutineInput, type UpdateRoutineInput, type DeleteRoutineInput, type RoutineFields } from "@/lib/agent-routines-validation";
import { cancelPendingRoutineRunsForUser } from "@/db/routine-runs";
import { sealLogin } from "@/lib/private-login-vault";
import { rememberSteelLogin } from "./private-logins";

type RoutineDatabase = Pick<typeof db, "insert" | "select" | "update" | "delete" | "transaction">;
const version = sql<string>`${routines}.${sql.identifier("xmin")}::text`;
const selection = { routineId: routines.routineId, agentId: routines.agentId, name: routines.name, goal: routines.goal,
  hasPrivateLogin: sql<boolean>`${routines.loginCiphertext} is not null`.as("hasPrivateLogin"),
  instructions: routines.instructions, schedule: routines.schedule, tools: routines.tools, isActive: routines.isActive,
  nextRunAt: routines.nextRunAt, createdAt: routines.createdAt, version: version.as("version"), browser: routines.browser };
const ownerScope = (email: string, agentId: string) => and(eq(routines.userEmail, email.trim().toLowerCase()), eq(routines.agentId, agentId), eq(routines.mode, "routine"));
const notFound = () => new RoutineError("This routine is unavailable.", 404, "ROUTINE_NOT_FOUND");
const conflict = () => new RoutineError("This routine changed since it was loaded. Reload it before saving.", 409, "ROUTINE_CONFLICT");
const mutableFields = (input: RoutineFields) => ({ name: input.name, goal: input.goal, instructions: input.instructions, schedule: input.schedule, tools: input.tools, browser: input.browser ?? null });

function loginFields(input: CreateRoutineInput | UpdateRoutineInput, email: string, browser: RoutineFields["browser"]) {
  if (!browser || input.privateLogin === null) return { loginCiphertext: null };
  if (!input.privateLogin) return {};
  try {
    return { loginCiphertext: sealLogin({ email, agentId: input.agentId, routineId: input.routineId, provider: browser.provider }, input.privateLogin) };
  } catch {
    throw new RoutineError("Configure the server encryption key before saving sign-in details.", 503, "PRIVATE_LOGIN_UNAVAILABLE");
  }
}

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
  const insert = async (tx: Pick<RoutineDatabase, "insert">) => {
  const [record] = await tx.insert(routines).values({ ...mutableFields(input), ...loginFields(input, email, input.browser), agentId: input.agentId, routineId: input.routineId,
    userEmail: email.trim().toLowerCase(), isActive: false, nextRunAt })
    .onConflictDoNothing({ target: routines.routineId }).returning(selection);
  if (record && input.privateLogin?.rememberLogin) await rememberSteelLogin(email, input.agentId, input.privateLogin, tx);
  return record;
  };
  const record = input.privateLogin?.rememberLogin ? await database.transaction(insert) : await insert(database);
  if (record) return { routine: record, created: true };
  if (input.privateLogin) throw conflict();
  const existing = await getRoutineForUser(email, input.agentId, input.routineId, database);
  if (existing && sameRoutineFields(existing, input)) return { routine: existing, created: false };
  throw conflict();
}
export async function updateRoutineForUser(input: UpdateRoutineInput, email: string, nextRunAt: Date | null | undefined, database: RoutineDatabase = db) {
  return database.transaction(async (transaction) => {
  const fields = { ...(input.routine ? { ...mutableFields(input.routine),
      ...loginFields(input, email, input.routine.browser),
      // Saving browser instructions/provider/limits requires reviewed activation.
      // Keep the established active-edit behavior for integration-only routines.
      isActive: input.routine.browser ? false : sql<boolean>`case when ${routines.browser} is not null then false else ${routines.isActive} end`,
    } : { isActive: input.isActive }),
    ...(nextRunAt !== undefined ? { nextRunAt } : {}) };
  const [record] = await transaction.update(routines).set(fields)
    .where(and(ownerScope(email, input.agentId), eq(routines.routineId, input.routineId), eq(version, input.expectedVersion))).returning(selection);
  if (record) {
    if (input.privateLogin?.rememberLogin) await rememberSteelLogin(email, input.agentId, input.privateLogin, transaction);
    if (input.routine || input.isActive === false) await cancelPendingRoutineRunsForUser(email, input.agentId, input.routineId,
      nextRunAt !== undefined, transaction);
    return record;
  }
  const existing = await getRoutineForUser(email, input.agentId, input.routineId, transaction);
  if (!existing) throw notFound();
  if (input.privateLogin !== undefined) throw conflict();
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
