import { getServerSession } from "next-auth";
import { Suspense } from "react";
import { WorkspaceEmptyState, WorkspaceHome } from "@/components/custom/workspace/workspace-empty-state";
import { WorkspaceRoutines, WorkspaceRoutinesSkeleton, WorkspaceRoutineLoadError } from "@/components/custom/workspace/workspace-routines";
import { listAgentsForUser } from "@/db/agents";
import { listWorkspaceRoutinesForUser } from "@/db/workspace-routines";
import { authOptions } from "@/lib/auth";
import { toWorkspaceRoutineEntries, type WorkspaceRoutineEntry } from "@/lib/workspace-routines";
import { toAgentListEntries } from "@/lib/workspace-ui";

async function WorkspaceRoutineData({ email }: { email: string }) {
  let routines: WorkspaceRoutineEntry[] | null = null;
  try {
    routines = toWorkspaceRoutineEntries(await listWorkspaceRoutinesForUser(email));
  } catch {
    console.error("[workspace] Could not load routine summaries.");
  }
  return routines === null ? <WorkspaceRoutineLoadError /> : <WorkspaceRoutines routines={routines} />;
}

export default async function WorkspacePage() {
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  const agents = email ? await listAgentsForUser(email) : [];

  if (!email || !agents.length) return <WorkspaceEmptyState agentCount={0} />;

  return <WorkspaceHome agents={toAgentListEntries(agents)}>
    <Suspense fallback={<WorkspaceRoutinesSkeleton />}><WorkspaceRoutineData email={email} /></Suspense>
  </WorkspaceHome>;
}
