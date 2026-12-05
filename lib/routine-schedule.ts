import { routineScheduleSchema, type RoutineSchedule } from "./agent-routine";

const dayMs = 86_400_000;

function wallParts(value: Date, formatter: Intl.DateTimeFormat) {
  return Object.fromEntries(formatter.formatToParts(value).filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
}

/** Return every real UTC instant matching this local minute, including a DST overlap. */
function wallInstants(date: string, time: string, formatter: Intl.DateTimeFormat): Date[] {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offsets = new Set<number>();
  // Offsets on both sides of the target cover DST and date-line transitions.
  for (const hours of [-36, -12, 0, 12, 36]) {
    const sample = new Date(wall + hours * 3_600_000);
    const parts = wallParts(sample, formatter);
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    offsets.add(represented - sample.getTime());
  }
  return [...offsets].map((offset) => new Date(wall - offset)).filter((instant) => {
    const parts = wallParts(instant, formatter);
    const stamp = `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
    const minute = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
    return stamp === date && minute === time;
  }).sort((a, b) => a.getTime() - b.getTime());
}

/**
 * A future schedule preview, not an execution promise. Missing local times in a
 * DST gap are skipped; repeated local times run only at their first occurrence.
 * Monthly dates absent from a month are skipped rather than silently moved.
 */
export function nextRoutineRun(schedule: RoutineSchedule, now = new Date()): Date | null {
  if (!Number.isFinite(now.getTime())) return null;
  const parsed = routineScheduleSchema.safeParse(schedule);
  if (!parsed.success) return null;
  schedule = parsed.data;
  let formatter: Intl.DateTimeFormat;
  try { formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: schedule.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }); } catch { return null; }
  const local = wallParts(now, formatter);
  const today = `${String(local.year).padStart(4, "0")}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}`;
  if (schedule.frequency === "once") {
    const first = wallInstants(schedule.startDate, schedule.time, formatter)[0];
    return first && first.getTime() > now.getTime() ? first : null;
  }
  const every = schedule.repeatEvery ?? 1;
  if (!Number.isInteger(every) || every < 1 || every > 52) return null;
  const lower = schedule.startDate > today ? schedule.startDate : today;
  const start = Date.parse(`${lower}T00:00:00Z`);
  const anchor = Date.parse(`${schedule.startDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(anchor)) return null;
  const anchorCalendar = new Date(anchor);
  const anchorMonday = anchor - ((anchorCalendar.getUTCDay() + 6) % 7) * dayMs;
  for (let offset = 0; offset < 370 * every; offset++) {
    const calendar = new Date(start + offset * dayMs);
    const date = calendar.toISOString().slice(0, 10);
    if (schedule.endDate && date > schedule.endDate) return null;
    if (schedule.frequency === "monthly") {
      const months = (calendar.getUTCFullYear() - anchorCalendar.getUTCFullYear()) * 12 + calendar.getUTCMonth() - anchorCalendar.getUTCMonth();
      if (calendar.getUTCDate() !== schedule.monthDay || months % every !== 0) continue;
    } else {
      if (!schedule.days.includes(calendar.getUTCDay())) continue;
      const period = schedule.frequency === "weekly" ? Math.floor((calendar.getTime() - anchorMonday) / (7 * dayMs)) : Math.round((calendar.getTime() - anchor) / dayMs);
      if (period % every !== 0) continue;
    }
    const next = wallInstants(date, schedule.time, formatter)[0];
    if (next && next.getTime() > now.getTime()) return next;
  }
  return null;
}
