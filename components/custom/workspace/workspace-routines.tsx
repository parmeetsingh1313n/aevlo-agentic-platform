"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, CalendarClock, Circle, Clock3, RefreshCw } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getProfileInitials } from "@/lib/workspace-ui";
import { describeWorkspaceRoutineMethod, describeWorkspaceRoutineSchedule, formatWorkspaceRoutineNextRun, type WorkspaceRoutineEntry } from "@/lib/workspace-routines";

type RoutineFilter = "all" | "active" | "inactive";
const grid = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3";

export function WorkspaceRoutines({ routines }: { routines: WorkspaceRoutineEntry[] }) {
  const [filter, setFilter] = useState<RoutineFilter>("all");
  const active = routines.filter(routine => routine.isActive).length;
  const shown = routines.filter(routine => filter === "all" || (filter === "active" ? routine.isActive : !routine.isActive));
  const filters = [
    { id: "all", label: "All", count: routines.length },
    { id: "active", label: "Active", count: active },
    { id: "inactive", label: "Inactive", count: routines.length - active },
  ] as const;

  return <section aria-labelledby="workspace-routines-heading" className="mt-10">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 id="workspace-routines-heading" className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">Scheduled work across all your agents.</p>
      </div>
      {routines.length > 0 && <div role="group" aria-label="Filter routines" className="flex flex-wrap gap-1 rounded-lg border border-border bg-card p-1">
        {filters.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}
          className={cn("flex min-h-9 items-center gap-2 rounded-md px-3 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none", filter === item.id && "bg-secondary text-secondary-foreground")}>
          {item.label}<span className="text-muted-foreground tabular-nums">{item.count}</span>
        </button>)}
      </div>}
    </div>
    <p className="sr-only" role="status" aria-live="polite">{shown.length} {shown.length === 1 ? "routine" : "routines"} shown.</p>
    {shown.length > 0 ? <ul aria-label="Workspace routines" className={`${grid} mt-6`}>
      {shown.map(routine => <li key={routine.routineId} className="min-w-0">
        <Link href={`/workspace/${routine.agentId}#routines`} aria-label={`Open ${routine.name} routine in ${routine.agentName}`}
          className="flex h-full min-w-0 flex-col rounded-xl border border-border bg-card p-5 text-card-foreground transition-colors hover:border-ring/50 hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring motion-reduce:transition-none">
          <div className="flex min-w-0 items-center gap-2.5">
            <Avatar size="sm"><AvatarImage src={routine.agentImage} alt="" /><AvatarFallback>{getProfileInitials(routine.agentName)}</AvatarFallback></Avatar>
            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={routine.agentName}>{routine.agentName}</span>
            <span className={cn("flex shrink-0 items-center gap-1.5 text-xs font-medium", routine.isActive ? "text-success" : "text-muted-foreground")}>
              <Circle className="size-1.5 fill-current" aria-hidden="true" />{routine.isActive ? "Active" : "Inactive"}
            </span>
          </div>
          <h3 className="mt-4 line-clamp-2 break-words font-heading text-lg font-semibold leading-6 tracking-[-0.015em]">{routine.name}</h3>
          <p className="mt-2 line-clamp-2 break-words text-sm leading-6 text-muted-foreground">{routine.goal}</p>
          <div className="mt-auto pt-5">
            <p className="flex items-start gap-2 text-xs leading-5"><CalendarClock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span>{describeWorkspaceRoutineSchedule(routine.schedule)}</span></p>
            <p className="mt-1.5 flex items-start gap-2 text-xs leading-5 text-muted-foreground"><Clock3 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="break-words">{routine.schedule.time} · {routine.schedule.timezone}</span></p>
            {routine.schedule.endDate && <p className="mt-1.5 text-xs leading-5 text-muted-foreground">Ends {routine.schedule.endDate}</p>}
            <div className="mt-4 border-t border-border pt-3">
              <p className="text-xs leading-5 text-muted-foreground">Next run <span className="text-foreground">{formatWorkspaceRoutineNextRun(routine)}</span></p>
              <div className="mt-2 flex items-start justify-between gap-2 text-xs leading-5 text-muted-foreground"><span>{describeWorkspaceRoutineMethod(routine)}</span><ArrowUpRight className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /></div>
            </div>
          </div>
        </Link>
      </li>)}
    </ul> : <div className="mt-6 rounded-xl border border-dashed border-border px-6 py-12 text-center">
      <CalendarClock className="mx-auto size-8 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
      <h3 className="mt-4 text-base font-medium">{routines.length ? `No ${filter} routines` : "No routines yet"}</h3>
      <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{routines.length ? "Choose another filter to see your saved routines." : "Open an agent and choose Schedule routine to set up work. Your saved routines will appear here."}</p>
    </div>}
  </section>;
}

export function WorkspaceRoutinesSkeleton() {
  return <section className="mt-10" aria-label="Loading routines" role="status" aria-busy="true">
    <h2 className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
    <p className="mt-1 text-sm leading-6 text-muted-foreground">Scheduled work across all your agents.</p>
    <span className="sr-only">Loading routines…</span>
    <div aria-hidden="true" className={`${grid} mt-6`}>
      {Array.from({ length: 6 }, (_, index) => <div key={index} data-routine-skeleton="true" className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2.5"><Skeleton className="size-6 shrink-0 rounded-full motion-reduce:animate-none" /><Skeleton className="h-3 w-28 motion-reduce:animate-none" /><Skeleton className="ml-auto h-3 w-12 motion-reduce:animate-none" /></div>
        <Skeleton className="mt-5 h-5 w-3/4 motion-reduce:animate-none" />
        <Skeleton className="mt-3 h-3 w-full motion-reduce:animate-none" /><Skeleton className="mt-2 h-3 w-4/5 motion-reduce:animate-none" />
        <Skeleton className="mt-6 h-3 w-3/5 motion-reduce:animate-none" /><Skeleton className="mt-3 h-3 w-4/5 motion-reduce:animate-none" />
        <div className="mt-4 border-t border-border pt-4"><Skeleton className="h-3 w-4/5 motion-reduce:animate-none" /><Skeleton className="mt-3 h-3 w-1/2 motion-reduce:animate-none" /></div>
      </div>)}
    </div>
  </section>;
}

export function WorkspaceRoutineLoadError() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <section className="mt-10" aria-labelledby="workspace-routines-heading">
    <h2 id="workspace-routines-heading" className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
    <div role="alert" className="mt-6 rounded-xl border border-border bg-card p-6">
      <p className="text-sm leading-6">We couldn’t load your routines.</p>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">Try again to see the latest schedules.</p>
      <Button type="button" variant="outline" className="mt-4 gap-2" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
        <RefreshCw className={cn("size-3.5", pending && "motion-safe:animate-spin")} aria-hidden="true" />{pending ? "Loading…" : "Try again"}
      </Button>
    </div>
  </section>;
}
