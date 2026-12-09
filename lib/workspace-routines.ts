import type { RoutineBrowser, RoutineSchedule } from "@/lib/agent-routine";

type WorkspaceRoutineRow = {
  routineId: string;
  agentId: string;
  name: string;
  goal: string;
  schedule: RoutineSchedule;
  isActive: boolean;
  nextRunAt: Date | string | null;
  browser: RoutineBrowser | null;
  tools: string[];
  agentName: string;
  agentImage: string;
};

export type WorkspaceRoutineEntry = Omit<WorkspaceRoutineRow, "browser" | "tools" | "nextRunAt"> & {
  nextRunAt: string | null;
  browserProvider: RoutineBrowser["provider"] | null;
  toolCount: number;
};

/** Only display fields cross the server/client boundary. */
export function toWorkspaceRoutineEntries(rows: WorkspaceRoutineRow[]): WorkspaceRoutineEntry[] {
  return rows.map(row => ({
    routineId: row.routineId,
    agentId: row.agentId,
    name: row.name,
    goal: row.goal,
    schedule: row.schedule,
    isActive: row.isActive,
    nextRunAt: row.nextRunAt === null || typeof row.nextRunAt === "string" ? row.nextRunAt : row.nextRunAt.toISOString(),
    browserProvider: row.browser?.provider ?? null,
    toolCount: row.tools.length,
    agentName: row.agentName,
    agentImage: row.agentImage,
  }));
}

export function describeWorkspaceRoutineSchedule(schedule: RoutineSchedule): string {
  const repeat = schedule.repeatEvery ?? 1;
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const days = [...schedule.days].sort((a, b) => a - b);
  if (schedule.frequency === "once") {
    const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${schedule.startDate}T00:00:00Z`));
    return `Once · ${date}`;
  }
  if (schedule.frequency === "monthly") return `${repeat === 1 ? "Monthly" : `Every ${repeat} months`} · day ${schedule.monthDay}`;
  if (schedule.frequency === "daily" && repeat === 1) {
    if (days.length === 7) return "Every day";
    if (days.join(",") === "1,2,3,4,5") return "Weekdays";
  }
  const frequency = repeat > 1
    ? `Every ${repeat} ${schedule.frequency === "daily" ? "days" : "weeks"}`
    : schedule.frequency === "daily" ? "Daily" : "Weekly";
  return `${frequency} · ${days.map(day => weekdays[day]).join(", ")}`;
}

export function formatWorkspaceRoutineNextRun(routine: Pick<WorkspaceRoutineEntry, "isActive" | "nextRunAt" | "schedule">): string {
  if (!routine.isActive) return "Not scheduled";
  if (!routine.nextRunAt) return "No upcoming run";
  try {
    return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: routine.schedule.timezone }).format(new Date(routine.nextRunAt));
  } catch {
    return "Unavailable";
  }
}

export function describeWorkspaceRoutineMethod(routine: Pick<WorkspaceRoutineEntry, "browserProvider" | "toolCount">): string {
  const browser = routine.browserProvider === "steel" ? "Cloud Steel" : routine.browserProvider === "playwright" ? "Local Playwright" : null;
  if (browser) return `${browser}${routine.toolCount ? ` · ${routine.toolCount} ${routine.toolCount === 1 ? "tool" : "tools"}` : ""}`;
  return routine.toolCount ? `${routine.toolCount} connected ${routine.toolCount === 1 ? "tool" : "tools"}` : "Agent workflow";
}
