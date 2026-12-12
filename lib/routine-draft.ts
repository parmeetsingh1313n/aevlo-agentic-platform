import { validTimezone, type RoutineProposal } from "./agent-routine";

type DraftOptions = { text: string; provider?: "steel" | "playwright"; timezone?: string; now?: Date; id?: string };

function localParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

/** Local review draft only. Creating it never saves, activates, or runs work. */
export function createManualRoutineDraft(options: DraftOptions): RoutineProposal {
  const requestedZone = options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezone = validTimezone(requestedZone) ? requestedZone : "UTC";
  const now = options.now ?? new Date();
  const current = localParts(now, timezone);
  const next = localParts(new Date(now.getTime() + 10 * 60_000), timezone);
  // Never prefill an old credential message into a reusable task definition.
  const input = options.text.trim();
  const text = /\b(?:password|passwd|passcode|otp|captcha|api[ _-]?key)\s*(?::|=|--)\s*\S+/i.test(input) ? "" : input;
  const requestedTime = /\b([01]?\d|2[0-3]):([0-5]\d)\s*(am|pm)?\b/i.exec(text);
  let time = next.time;
  let startDate = next.date;
  if (requestedTime) {
    let hour = Number(requestedTime[1]);
    const meridiem = requestedTime[3]?.toLowerCase();
    if (!meridiem || hour >= 1 && hour <= 12) {
      if (meridiem) hour = hour % 12 + (meridiem === "pm" ? 12 : 0);
      time = `${String(hour).padStart(2, "0")}:${requestedTime[2]}`;
      startDate = current.date;
      if (time <= current.time && !/\btoday\b/i.test(text))
        startDate = new Date(Date.parse(`${current.date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    }
  }
  const explicitDate = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text)?.[1];
  if (explicitDate) startDate = explicitDate;
  return {
    id: options.id ?? crypto.randomUUID(), name: options.provider ? "New website routine" : "New routine",
    goal: text.slice(0, 1000), instructions: text.slice(0, 4000),
    schedule: { frequency: "once", startDate, time, timezone, days: [], monthDay: null }, tools: [],
    ...(options.provider ? { browser: { provider: options.provider, maxActions: 28, timeoutSeconds: 300 } } : {}),
  };
}
