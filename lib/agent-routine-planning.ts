import { z } from "zod";
import { nativeRoutineDraftSchema, routineScheduleSchema, type RoutineBrowser } from "./agent-routine";
import { nextRoutineRun } from "./routine-schedule";
import type { AgentQuestion } from "./agent-interaction";

/** Only proposal tools can ask for clock defaults. Stored schedules stay strict. */
export const routinePlanningToolSchema = nativeRoutineDraftSchema.extend({
  schedule: z.object({
    ...nativeRoutineDraftSchema.shape.schedule.shape,
    startDate: routineScheduleSchema.shape.startDate.nullable().default(null)
      .describe("Use the requested local YYYY-MM-DD. Send null for the next eligible occurrence when no date was specified."),
    timezone: routineScheduleSchema.shape.timezone.nullable().default(null)
      .describe("Send null to use the browser timezone, or the existing zone on edit. Supply an explicit IANA zone only when requested."),
  }).strict(),
});

export type RoutinePlanningDefaults = {
  now: Date;
  timezone: string;
  savedStartDate?: string;
  provider: RoutineBrowser["provider"];
};

export function routineBrowserDefault(preference?: "automatic" | RoutineBrowser["provider"], available?: { steel: boolean; playwright: boolean }) {
  if (preference === "playwright" || preference === "steel") return preference;
  return available?.playwright && !available.steel ? "playwright" : "steel";
}

/** A redundant local-zone question must never swallow a separate time/date input. */
export function asksForLocalZone(question: Pick<AgentQuestion, "prompt" | "inputType">): boolean {
  if (["date", "time", "datetime-local"].includes(question.inputType ?? "")) return false;
  const prompt = question.prompt.trim().replaceAll("’", "'").replaceAll("**", "");
  return /^(?:(?:which|what)(?:'s| is)?|(?:(?:can|could|would) you )?(?:please )?(?:confirm|choose|select|enter|provide)) (?:your |the |a )?(?:browser's |local )?time\s?zone\b/i.test(prompt) &&
    !/\b(?:and|or|date|weekday|recipient|destination|city|location|conflict|instead)\b|\btime\b(?!\s+zone)|\?\s*\S/i.test(prompt);
}

/** Preserve clarification of explicit or conflicting zones, including named local times. */
export function mentionsTimezone(text: string): boolean {
  return /\b(?:time\s?zone|utc|gmt|[ecmp][ds]t|ist|bst|cet|cest|a[ewc][ds]t|[a-z]+\/[a-z_]+|(?!(?:what|which|this|the|a|my|local|start|end)\b)[a-z]+ time)\b/i.test(text.replace(/https?:\/\/\S+/gi, ""));
}

function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(instant);
  const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${date.year}-${date.month}-${date.day}`;
}

/** Resolve absent fields only, then let the ordinary draft validator check the result. */
export function applyRoutineDefaults(value: unknown, defaults: RoutinePlanningDefaults): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const draft = value as Record<string, unknown>;
  if (!draft.schedule || typeof draft.schedule !== "object" || Array.isArray(draft.schedule)) return value;
  const schedule = { ...draft.schedule } as Record<string, unknown>;
  schedule.timezone ??= defaults.timezone;
  schedule.startDate ??= defaults.savedStartDate;
  if (schedule.startDate == null && routineScheduleSchema.shape.timezone.safeParse(schedule.timezone).success) {
    const timezone = schedule.timezone as string;
    const candidate = routineScheduleSchema.safeParse({
      ...schedule, startDate: localDate(defaults.now, timezone),
      ...(schedule.repeatEvery === null ? { repeatEvery: undefined } : {}),
      ...(schedule.endDate === null ? { endDate: undefined } : {}),
    });
    if (candidate.success) {
      // Find the first eligible local day before anchoring a multi-week/month
      // cadence. The same scheduler used for execution handles DST and month ends.
      const first = nextRoutineRun({ ...candidate.data, repeatEvery: 1,
        ...(candidate.data.frequency === "once" ? { frequency: "daily", days: [0, 1, 2, 3, 4, 5, 6] } : {}),
      }, defaults.now);
      if (first) schedule.startDate = localDate(first, timezone);
    }
  }
  const browser = draft.browser;
  if (browser && typeof browser === "object" && !Array.isArray(browser) && (!("provider" in browser) || browser.provider == null))
    return { ...draft, schedule, browser: { ...browser, provider: defaults.provider } };
  return { ...draft, schedule };
}
