import { getServerSession } from "next-auth";
import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { WorkspaceEmptyState } from "@/components/custom/workspace/workspace-empty-state";
import { WorkspaceRoutines, WorkspaceRoutinesSkeleton, WorkspaceRoutineLoadError } from "@/components/custom/workspace/workspace-routines";
import { buttonVariants } from "@/components/ui/button";
import { listAgentsForUser } from "@/db/agents";
import { listWorkspaceRoutinesForUser } from "@/db/workspace-routines";
import { authOptions } from "@/lib/auth";
import { toWorkspaceRoutineEntries, type WorkspaceRoutineEntry } from "@/lib/workspace-routines";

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

  return <section className="flex flex-1 flex-col px-5 py-7 sm:px-9 lg:px-14">
    <div className="flex flex-wrap items-start justify-between gap-5">
      <div>
        <h1 className="font-heading text-3xl font-semibold tracking-[-0.025em] sm:text-[34px]">Your workspace</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">{agents.length} {agents.length === 1 ? "agent" : "agents"}, with all your scheduled work in one place.</p>
      </div>
      <Link href="/workspace/create-agent" className={`${buttonVariants({ size: "lg" })} h-10 shrink-0 gap-2 px-4`}>
        <Plus size={16} aria-hidden="true" /> Create new agent
      </Link>
    </div>
    <Suspense fallback={<WorkspaceRoutinesSkeleton />}><WorkspaceRoutineData email={email} /></Suspense>
  </section>;
}
