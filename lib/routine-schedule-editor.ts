import { routineScheduleSchema, type RoutineProposal, type RoutineSchedule } from "./agent-routine";
import type { RoutineSummary } from "./agent-routines-validation";
import { nextRoutineRun } from "./routine-schedule";

export const ROUTINE_WEEKDAYS = [
  { day: 1, letter: "M", name: "Monday" }, { day: 2, letter: "T", name: "Tuesday" },
  { day: 3, letter: "W", name: "Wednesday" }, { day: 4, letter: "T", name: "Thursday" },
  { day: 5, letter: "F", name: "Friday" }, { day: 6, letter: "S", name: "Saturday" },
  { day: 0, letter: "S", name: "Sunday" },
] as const;

export type RoutineSchedulePreset = "daily" | "weekdays" | "weekends" | "weekly" | "once" | "monthly";

export function applyRoutineSchedulePreset(schedule: RoutineSchedule, preset: RoutineSchedulePreset): RoutineSchedule {
  const frequency = preset === "weekdays" || preset === "weekends" ? "weekly" : preset;
  const days = preset === "daily" ? [0, 1, 2, 3, 4, 5, 6] : preset === "weekdays" ? [1, 2, 3, 4, 5]
    : preset === "weekends" ? [0, 6] : frequency === "weekly" ? schedule.days.length ? [...schedule.days] : [new Date(`${schedule.startDate}T00:00:00Z`).getUTCDay()] : [];
  return { ...schedule, frequency, days, monthDay: frequency === "monthly" ? schedule.monthDay ?? Number(schedule.startDate.slice(-2)) : null,
    ...(frequency === "once" ? { repeatEvery: 1 } : {}) };
}

export function toggleRoutineWeekday(schedule: RoutineSchedule, day: number): RoutineSchedule {
  return { ...schedule, days: schedule.days.includes(day) ? schedule.days.filter((item) => item !== day) : [...schedule.days, day].sort((a, b) => a - b) };
}

export function routineScheduleIssues(schedule: RoutineSchedule, now = new Date(), requireFuture = true): string[] {
  const parsed = routineScheduleSchema.safeParse(schedule);
  if (!parsed.success) {
    return [...new Set(parsed.error.issues.map((issue) => {
      if (issue.message === "Choose the days for this routine.") return "Select at least one day to run this routine.";
      if (issue.path[0] === "startDate") return "Choose a valid start date.";
      if (issue.path[0] === "endDate") return "Choose an end date on or after the start date.";
      if (issue.path[0] === "time") return "Choose a valid time.";
      if (issue.path[0] === "timezone") return "Choose a valid time zone, such as Asia/Kolkata or America/New_York.";
      if (issue.path[0] === "repeatEvery") return "Repeat must be between 1 and 52; a one-time routine does not repeat.";
      if (issue.path[0] === "monthDay") return "Choose a day of the month between 1 and 31.";
      return issue.message;
    }))];
  }
  return requireFuture && !nextRoutineRun(parsed.data, now) ? ["This schedule has no future run. Adjust its date, time, or selected days."] : [];
}

export function routineScheduleUpdateProposal(routine: RoutineSummary, schedule: RoutineSchedule): RoutineProposal {
  return { id: routine.routineId, name: routine.name, goal: routine.goal, instructions: routine.instructions, schedule,
    tools: routine.tools, ...(routine.browser ? { browser: routine.browser } : {}) };
}
