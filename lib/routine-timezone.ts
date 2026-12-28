import { validTimezone } from "./agent-routine";

/** Read the device setting at the time of the request, including after travel. */
export function browserTimezone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (validTimezone(zone)) return zone;
  } catch { /* Some browsers restrict access to local settings. */ }
  return "UTC";
}

/** Ignore URLs, code and the content of a message being scheduled. */
export function scheduleRequestText(text: string): string {
  return text.replace(/`[^`]*`|"[^"]*"|“[^”]*”|‘[^’]*’|\B'[^']*'\B|https?:\/\/\S+/gi, " ");
}

/** Only infer a single, valid zone. Short names such as IST are ambiguous. */
export function requestedTimezone(request: string): string | undefined {
  const zones = request.match(/\b(?:[a-z]+(?:\/[a-z0-9_+-]+){1,2}|(?:utc|gmt)(?!\s*[+-]\d))\b/gi) ?? [];
  const valid = new Set(zones.filter(validTimezone));
  if (valid.size === 1) return [...valid][0];
}
