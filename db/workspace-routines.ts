import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { agentConfig, db, routines } from "@/db";

/** Routine summaries across the signed-in owner's agents, without execution details. */
export async function listWorkspaceRoutinesForUser(email: string, database: Pick<typeof db, "select"> = db) {
  return database.select({
    routineId: routines.routineId,
    agentId: routines.agentId,
    name: routines.name,
    goal: routines.goal,
    schedule: routines.schedule,
    isActive: routines.isActive,
    nextRunAt: routines.nextRunAt,
    browser: routines.browser,
    tools: routines.tools,
    agentName: agentConfig.name,
    agentImage: agentConfig.agentImage,
  }).from(routines)
    .innerJoin(agentConfig, and(
      eq(routines.agentId, agentConfig.agentId),
      eq(routines.userEmail, agentConfig.userEmail),
    ))
    .where(eq(routines.userEmail, email.trim().toLowerCase()))
    .orderBy(
      sql`case when ${routines.isActive} and ${routines.nextRunAt} is not null then 0 when ${routines.isActive} then 1 else 2 end`,
      sql`${routines.nextRunAt} asc nulls last`,
      desc(routines.createdAt),
      desc(routines.id),
    );
}
