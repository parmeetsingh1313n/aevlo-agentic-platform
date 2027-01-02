import { validTimezone, type RoutineProposal } from "./agent-routine";
import type { PreviewMessage } from "./agent-preview";
import { isBrowserResumeAcknowledgement } from "./agent-browser-resume";
import { isTimeCorrection, methodCardAnswer } from "./agent-execution-intent";
import { nextRoutineRun } from "./routine-schedule";
import { browserTimezone, requestedTimezone, scheduleRequestText } from "./routine-timezone";
import { containsCredentialAssignment, extractCredentialTask } from "./credential-privacy";

type DraftOptions = { text: string; timing?: string; provider?: "steel" | "playwright"; timezone?: string; now?: Date; id?: string };

function timeOnlyRequest(text: string) {
  return isTimeCorrection(text.replace(/^(?:please )?(?:do|run|repeat|execute|perform|schedule) (?:this|that|it)\s+/i, ""));
}

// Keep the reusable task separate from any private login in an unsent message.
function taskText(input: string): string {
  const text = input.trim();
  if (!containsCredentialAssignment(text)) return text;
  return extractCredentialTask(text)?.task ?? "";
}

/** A method choice or a time change isn't the work the routine should do. */
export function routineSeed(messages: PreviewMessage[], composer: string): DraftOptions {
  const turns = messages.filter(message => !message.example && !message.source && !message.automatic);
  const selected = turns.findLast(message => message.executionPreference || message.executionContext || message.executionTask || message.browserLogin);
  const mode = selected?.executionPreference ?? selected?.executionContext?.mode ?? selected?.executionTask?.mode ?? selected?.browserLogin?.provider;
  const tasks = turns.filter((message, index) => message.role === "user" &&
    !(turns[index - 1]?.executionChoice && methodCardAnswer(message.text)) &&
    !isBrowserResumeAcknowledgement(message.text) &&
    !/^(?:retry|ready|use (?:cloud steel|local playwright|act automatically) for my previous task)[.!\s]*$/i.test(message.text));
  const latest = taskText(composer.trim() || tasks.at(-1)?.text || "");
  const timing = timeOnlyRequest(latest) ? latest : undefined;
  const task = timing ? tasks.findLast(message => !timeOnlyRequest(message.text.trim()))?.text : latest;
  return {
    text: taskText(task || (composer.trim() ? "" : selected?.executionContext?.summary || selected?.executionTask?.summary || "")),
    timing, provider: mode === "steel" || mode === "playwright" ? mode : undefined,
  };
}

function localParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

function requestedClock(text: string) {
  const match = /\b(?:(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\b|([01]?\d|2[0-3]):([0-5]\d)\b|at\s+(noon|midnight)\b)/i.exec(text);
  if (!match) return;
  const [, hour, minute, meridiem, hour24, minute24, named] = match;
  if (named) return named.toLowerCase() === "noon" ? "12:00" : "00:00";
  if (hour24) return hour24.padStart(2, "0") + ":" + minute24;
  const converted = Number(hour) % 12 + (meridiem.toLowerCase() === "p" ? 12 : 0);
  return String(converted).padStart(2, "0") + ":" + (minute ?? "00");
}

/** Local review draft only. Creating it never saves, activates, or runs work. */
export function createManualRoutineDraft(options: DraftOptions): RoutineProposal {
  // Never prefill an old credential message into a reusable task definition.
  const text = taskText(options.text);
  const request = scheduleRequestText(options.timing ?? text);
  const requestedZone = requestedTimezone(request) ?? options.timezone ?? browserTimezone();
  const timezone = validTimezone(requestedZone) ? requestedZone : "UTC";
  const now = options.now ?? new Date();
  const current = localParts(now, timezone);
  const next = localParts(new Date(now.getTime() + 10 * 60_000), timezone);
  const time = requestedClock(request) ?? next.time;
  const weekdays = /\b(?:(?:every|each) weekday|on weekdays|weekdays at)\b/i.test(request);
  const daily = /\b(?:(?:every|each) day|daily at)\b|\bdaily[.!?]*$/i.test(request);
  const days = weekdays ? [1, 2, 3, 4, 5] : daily ? [0, 1, 2, 3, 4, 5, 6] : [];
  const frequency = weekdays ? "weekly" : daily ? "daily" : "once";
  let startDate = /\b(\d{4}-\d{2}-\d{2})\b/.exec(request)?.[1];
  if (!startDate && /\btomorrow\b/i.test(request)) {
    startDate = new Date(Date.parse(current.date) + 86_400_000).toISOString().slice(0, 10);
  }
  if (!startDate && /\btoday\b/i.test(request)) startDate = current.date;
  if (!startDate) {
    // Resolve undated work in local calendar time, including DST gaps.
    const first = nextRoutineRun({ frequency: "daily", startDate: current.date, time, timezone,
      days: days.length ? days : [0, 1, 2, 3, 4, 5, 6], monthDay: null }, now);
    startDate = first ? localParts(first, timezone).date : next.date;
  }
  return {
    id: options.id ?? crypto.randomUUID(), name: options.provider ? "New website routine" : "New routine",
    goal: text.slice(0, 1000), instructions: text.slice(0, 4000),
    schedule: { frequency, startDate, time, timezone, days, monthDay: null }, tools: [],
    ...(options.provider ? { browser: { provider: options.provider, maxActions: 28, timeoutSeconds: 300 } } : {}),
  };
}
