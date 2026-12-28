"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, CalendarClock, Circle, Clock3, RefreshCw, Search } from "lucide-react";
import { ScreenLoading } from "@/components/loading-layer";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getProfileInitials } from "@/lib/workspace-ui";
import { describeWorkspaceRoutineMethod, describeWorkspaceRoutineSchedule, formatWorkspaceRoutineNextRun, type WorkspaceRoutineEntry } from "@/lib/workspace-routines";
import styles from "./workspace-routines.module.css";

type RoutineFilter = "all" | "active" | "inactive";
const grid = `${styles.grid} grid gap-4 sm:grid-cols-2 xl:grid-cols-3`;

export function WorkspaceRoutines({ routines }: { routines: WorkspaceRoutineEntry[] }) {
  const [filter, setFilter] = useState<RoutineFilter>("all");
  const [query, setQuery] = useState("");
  const active = routines.filter(routine => routine.isActive).length;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const shown = routines.filter(routine => {
    const matchesFilter = filter === "all" || (filter === "active" ? routine.isActive : !routine.isActive);
    const searchableText = `${routine.name} ${routine.goal} ${routine.agentName}`.toLocaleLowerCase();
    return matchesFilter && (!normalizedQuery || searchableText.includes(normalizedQuery));
  });
  const nextRoutine = routines
    .filter(routine => routine.isActive && routine.nextRunAt && Number.isFinite(Date.parse(routine.nextRunAt)))
    .sort((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!))[0];
  const filters = [
    { id: "all", label: "All", count: routines.length },
    { id: "active", label: "Active", count: active },
    { id: "inactive", label: "Inactive", count: routines.length - active },
  ] as const;

  return <>
    {nextRoutine && <section aria-labelledby="workspace-next-run-heading" className={styles.upcoming}>
      <h2 id="workspace-next-run-heading" className="font-heading text-xl font-semibold tracking-[-0.02em]">Up next</h2>
      <Link href={`/workspace/${nextRoutine.agentId}#routines`} aria-label={`Open ${nextRoutine.name} in ${nextRoutine.agentName}. Next run ${formatWorkspaceRoutineNextRun(nextRoutine)}.`}
        className={styles.nextRun}>
        <div className="flex min-w-0 items-center gap-3">
          <span className={styles.calendar}><CalendarClock size={21} aria-hidden="true" /></span>
          <div className="min-w-0">
            <h3 className="truncate font-heading text-[17px] font-semibold">{nextRoutine.name}</h3>
            <p className="mt-1 truncate text-[13px] text-muted-foreground">{nextRoutine.agentName} · {describeWorkspaceRoutineSchedule(nextRoutine.schedule)}</p>
          </div>
        </div>
        <div className={styles.nextTime}>
          <div className="min-w-0">
            <p className="text-sm font-semibold tabular-nums">{formatWorkspaceRoutineNextRun(nextRoutine)}</p>
            <p className="mt-1 text-xs text-muted-foreground">{nextRoutine.schedule.timezone}</p>
          </div>
          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </div>
      </Link>
    </section>}
    <section aria-labelledby="workspace-routines-heading" className={styles.routines}>
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 id="workspace-routines-heading" className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
      </div>
    </div>
    {routines.length > 0 && <div className={styles.filters}>
      <div role="group" aria-label="Filter routines" className={styles.switcher}>
        {filters.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}
          className="flex items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {item.label} <span className="tabular-nums">{item.count}</span>
        </button>)}
      </div>
      <div className="relative w-full sm:max-w-64">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input type="search" aria-label="Search routines" placeholder="Search routines or agents" value={query} onChange={event => setQuery(event.target.value)} className="h-10 pl-9" />
      </div>
    </div>}
    <p className="sr-only" role="status" aria-live="polite">{shown.length} {shown.length === 1 ? "routine" : "routines"} shown.</p>
    {shown.length > 0 ? <ul aria-label="Workspace routines" className={`${grid} mt-4`}>
      {shown.map(routine => <li key={routine.routineId} className="min-w-0">
        <Link href={`/workspace/${routine.agentId}#routines`} aria-label={`Open ${routine.name} routine in ${routine.agentName}`}
          className={styles.routine}>
          <div className="flex min-w-0 items-center gap-2.5">
            <Avatar size="sm"><AvatarImage src={routine.agentImage} alt="" /><AvatarFallback>{getProfileInitials(routine.agentName)}</AvatarFallback></Avatar>
            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={routine.agentName}>{routine.agentName}</span>
            <span className={cn("flex shrink-0 items-center gap-1.5 text-xs font-semibold", routine.isActive ? "text-success" : "text-muted-foreground")}>
              <Circle className="size-1.5 fill-current" aria-hidden="true" />{routine.isActive ? "Active" : "Inactive"}
            </span>
          </div>
          <h3 className="mt-4 line-clamp-2 font-heading text-[19px] font-semibold leading-6 tracking-[-0.015em]">{routine.name}</h3>
          <p className="mt-1.5 line-clamp-2 text-sm leading-6 text-muted-foreground">{routine.goal}</p>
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
    </ul> : <div className={styles.noRoutines}>
      <span className={styles.calendar}><CalendarClock size={21} aria-hidden="true" /></span>
      <div>
        <h3 className="text-base font-semibold">{normalizedQuery ? "No matching routines" : routines.length ? `No ${filter} routines` : "No routines yet"}</h3>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{normalizedQuery ? "Try another routine name, agent, or search term." : routines.length ? "Choose another filter to see your saved routines." : "Open an agent and choose Schedule routine to set up recurring work."}</p>
      </div>
      {routines.length > 0 && <Button variant="outline" onClick={() => { setFilter("all"); setQuery(""); }}>Clear filters</Button>}
    </div>}
    </section>
  </>;
}

export function WorkspaceRoutinesSkeleton() {
  return <>
    <div aria-label="Loading routines" role="status" aria-live="off" aria-busy="true">
    <section className="mt-8" aria-hidden="true">
      <Skeleton className="h-6 w-24 motion-reduce:animate-none" />
      <div className="mt-3 grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-5">
        <div className="flex items-center gap-3"><Skeleton className="size-10 shrink-0 rounded-xl motion-reduce:animate-none" /><div className="flex-1"><Skeleton className="h-3 w-28 motion-reduce:animate-none" /><Skeleton className="mt-2 h-4 w-48 motion-reduce:animate-none" /><Skeleton className="mt-2 h-3 w-3/4 motion-reduce:animate-none" /></div></div>
        <div className="border-t border-border pt-3 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0"><Skeleton className="h-4 w-36 motion-reduce:animate-none" /><Skeleton className="mt-2 h-3 w-28 motion-reduce:animate-none" /></div>
      </div>
    </section>
    <section className="mt-8" aria-hidden="true">
    <h2 className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
    <p className="mt-1 text-sm leading-6 text-muted-foreground">Scheduled work across all your agents.</p>
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3"><Skeleton className="h-11 w-64 rounded-lg motion-reduce:animate-none" /><Skeleton className="h-10 w-64 motion-reduce:animate-none" /></div>
    <div aria-hidden="true" className={`${grid} mt-6`}>
      {Array.from({ length: 6 }, (_, index) => <div key={index} data-routine-skeleton="true" className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2.5"><Skeleton className="size-6 shrink-0 rounded-full motion-reduce:animate-none" /><Skeleton className="h-3 w-28 motion-reduce:animate-none" /><Skeleton className="ml-auto h-3 w-12 motion-reduce:animate-none" /></div>
        <Skeleton className="mt-5 h-5 w-3/4 motion-reduce:animate-none" />
        <Skeleton className="mt-3 h-3 w-full motion-reduce:animate-none" /><Skeleton className="mt-2 h-3 w-4/5 motion-reduce:animate-none" />
        <Skeleton className="mt-6 h-3 w-3/5 motion-reduce:animate-none" /><Skeleton className="mt-3 h-3 w-4/5 motion-reduce:animate-none" />
        <div className="mt-4 border-t border-border pt-4"><Skeleton className="h-3 w-4/5 motion-reduce:animate-none" /><Skeleton className="mt-3 h-3 w-1/2 motion-reduce:animate-none" /></div>
      </div>)}
    </div>
    </section>
    </div>
  </>;
}

export function WorkspaceRoutineLoadError() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <section className="mt-10" aria-labelledby="workspace-routines-heading">
    {pending && <ScreenLoading label="Loading routines…" />}
    <h2 id="workspace-routines-heading" className="font-heading text-xl font-semibold tracking-[-0.02em]">Routines</h2>
    <div role="alert" className="mt-6 rounded-xl border border-border bg-card p-6">
      <p className="text-sm leading-6">We couldn’t load your routines.</p>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">Try again to see the latest schedules.</p>
      <Button type="button" variant="outline" className="mt-4 gap-2" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
        <RefreshCw className="size-3.5" aria-hidden="true" />{pending ? "Loading…" : "Try again"}
      </Button>
    </div>
  </section>;
}
