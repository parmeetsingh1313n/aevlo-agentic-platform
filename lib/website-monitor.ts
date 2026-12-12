import { z } from "zod";
import { publicBrowserNavigationUrl } from "./browser-navigation";
import { routineBrowserBindingSchema } from "./routine-browser-binding";

export const MAX_MONITOR_SNAPSHOT_BYTES = 256 * 1024;
export const MAX_MONITOR_FIELD_TEXT = 4000;
const minuteMs = 60_000;
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value), "Use text without control characters.");
const selector = boundedText(500);
const timestamp = z.string().datetime({ offset: true });
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** Keep complete reviewed filter parameters, but never accept credential URLs. */
function publicTarget(value: string): boolean {
  if (!publicBrowserNavigationUrl(value) || !routineBrowserBindingSchema.shape.websiteUrl.safeParse(value).success ||
      /\{\{|\}\}/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.hash) return false;
    let path = url.pathname;
    for (let pass = 0; pass < 3; pass++) {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
    if (decodeURIComponent(path) !== path) return false;
    return !path.split("/").some(segment => /^(?:reset|password|passwd|passcode|otp|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|oauth|callback)(?:[-_]|$)/i.test(segment));
  } catch { return false; }
}

export const monitorWatchSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("new-records") }).strict(),
  z.object({ type: z.literal("threshold"), field: fieldName, operator: z.enum(["gt", "gte", "lt", "lte", "eq"]), value: z.number().finite() }).strict(),
  z.object({ type: z.literal("status-transition"), field: fieldName, from: boundedText(1000).optional(), to: boundedText(1000) }).strict(),
  z.object({ type: z.literal("section-change"), fields: z.array(fieldName).min(1).max(16).optional() }).strict(),
  z.object({ type: z.literal("overdue"), field: fieldName, graceMinutes: z.number().int().min(0).max(10080).optional() }).strict(),
]);

export const monitorConfigSchema = z.object({
  name: boundedText(120), provider: z.enum(["steel", "playwright"]).default("steel"),
  targetUrl: boundedText(2048).refine(publicTarget, "Use a public HTTP or HTTPS target without credentials, secrets or custom ports."),
  timezone: boundedText(100).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Choose a valid IANA time zone."),
  intervalMinutes: z.number().int().min(5).max(10080).default(60),
  activeDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([0, 1, 2, 3, 4, 5, 6]),
  activeHours: z.object({ start: localTime, end: localTime }).strict().optional(),
  extraction: z.object({
    rootSelector: selector, recordSelector: selector.optional(),
    fields: z.array(z.object({ name: fieldName, selector, kind: z.enum(["text", "number", "datetime"]),
      attribute: z.enum(["text", "href", "datetime", "data-value", "value"]).optional() }).strict()).min(1).max(16),
    identityField: fieldName, authenticationText: boundedText(1000).optional(), emptyText: boundedText(1000).optional(),
  }).strict(),
  watch: monitorWatchSchema,
  evaluation: z.object({ mode: z.enum(["fixed", "ai"]), instructions: boundedText(4000).optional() }).strict().default({ mode: "fixed" }),
  notification: z.object({ tools: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)).max(7) }).strict().default({ tools: [] }),
  limits: z.object({ timeoutSeconds: z.number().int().min(30).max(900), maxRecords: z.number().int().min(1).max(500) })
    .strict().default({ timeoutSeconds: 120, maxRecords: 100 }),
}).strict().superRefine((config, context) => {
  const issue = (path: (string | number)[], message: string) => context.addIssue({ code: "custom", path, message });
  if (new Set(config.activeDays).size !== config.activeDays.length) issue(["activeDays"], "Select each weekday once.");
  if (config.activeHours && config.activeHours.start >= config.activeHours.end) issue(["activeHours"], "Use a same-day window with an end after its start.");
  const fields = new Map(config.extraction.fields.map(field => [field.name, field]));
  if (fields.size !== config.extraction.fields.length) issue(["extraction", "fields"], "Use each field name once.");
  if (!fields.has(config.extraction.identityField)) issue(["extraction", "identityField"], "Select an extracted identity field.");
  if ("field" in config.watch) {
    const field = fields.get(config.watch.field);
    if (!field) issue(["watch", "field"], "Select an extracted field.");
    else if (config.watch.type === "threshold" && field.kind !== "number" || config.watch.type === "overdue" && field.kind !== "datetime" ||
      config.watch.type === "status-transition" && field.kind !== "text") issue(["watch", "field"], "The selected field has the wrong type for this condition.");
  }
  if (config.watch.type === "section-change" && config.watch.fields) {
    if (new Set(config.watch.fields).size !== config.watch.fields.length || config.watch.fields.some(field => !fields.has(field))) {
      issue(["watch", "fields"], "Select distinct extracted fields.");
    }
  }
  if (config.evaluation.mode === "ai" && !config.evaluation.instructions) issue(["evaluation", "instructions"], "Enter the model's evaluation instructions.");
  if (new Set(config.notification.tools).size !== config.notification.tools.length) issue(["notification", "tools"], "Select each integration once.");
});

export type MonitorConfig = z.infer<typeof monitorConfigSchema>;
export type MonitorWatch = z.infer<typeof monitorWatchSchema>;
export type MonitorRecord = { id: string; values: Record<string, string | number> };
export type MonitorSnapshot = {
  observedAt: string; url: string; records: MonitorRecord[];
  /** These receipts come from fixed server collection, never API request data. */
  complete: true; authenticationVerified: true; emptyConfirmed?: true;
};
export type MonitorOutcome = {
  status: "unchanged" | "changed" | "could-not-check" | "reconnection-required";
  snapshot?: MonitorSnapshot; message: string; code?: string; matched?: boolean;
};
export type MonitorCheckSummary = {
  checkId: string; monitorId: string; status: "queued" | "running" | "cancelled" | MonitorOutcome["status"];
  scheduledFor: string; startedAt: string | null; finishedAt: string | null;
  message: string | null; code: string | null; deliveryStatus?: string | null; deliveryMessage?: string | null;
};
export type MonitorSummary = {
  monitorId: string; routineId: string | null; agentId: string; name: string; config: MonitorConfig; version: string;
  isActive: boolean; nextCheckAt: string | null; previewReady: boolean; previewSnapshot: MonitorSnapshot | null;
  baseline: MonitorSnapshot | null; lastCheck: MonitorCheckSummary | null;
};
export type ClaimedMonitorCheck = {
  checkId: string; monitorId: string; agentId: string; userEmail: string; version: string; executionId: string;
  scheduledFor: Date; config: MonitorConfig; baseline: MonitorSnapshot | null;
};

/** Null is suitable for drafts; monitorConfigSchema exposes reviewable issues. */
export function parseMonitorConfig(value: unknown): MonitorConfig | null {
  const parsed = monitorConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function normalizedText(value: unknown, maximum = MAX_MONITOR_FIELD_TEXT): string | null {
  if (typeof value !== "string" || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return null;
  const text = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  return text && text.length <= maximum ? text : null;
}
function normalizedValue(value: unknown, kind: MonitorConfig["extraction"]["fields"][number]["kind"]): string | number | null {
  if (kind === "text") return normalizedText(value);
  if (kind === "number") {
    if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
    const text = normalizedText(value);
    if (!text || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null;
    const number = Number(text.replace(/,/g, ""));
    return Number.isFinite(number) ? (Object.is(number, -0) ? 0 : number) : null;
  }
  const text = normalizedText(value);
  return text && timestamp.safeParse(text).success ? new Date(text).toISOString() : null;
}

/** Project only declared complete fields; never truncate or infer missing data. */
export function normalizeMonitorSnapshot(config: MonitorConfig | unknown, value: unknown): MonitorSnapshot | null {
  const settings = parseMonitorConfig(config), source = object(value);
  if (!settings || !source || source.complete !== true || source.authenticationVerified !== true || source.truncated === true ||
    !timestamp.safeParse(source.observedAt).success || typeof source.url !== "string" || !publicTarget(source.url) ||
    new URL(source.url).href !== new URL(settings.targetUrl).href || !Array.isArray(source.records) ||
    source.records.length > settings.limits.maxRecords) return null;
  if (!source.records.length && (!settings.extraction.emptyText || source.emptyConfirmed !== true)) return null;
  const records: MonitorRecord[] = [], seen = new Set<string>();
  const identity = settings.extraction.fields.find(field => field.name === settings.extraction.identityField)!;
  for (const candidate of source.records) {
    const record = object(candidate), values = record && object(record.values);
    if (!record || !values || typeof record.id !== "string" || record.id.length > MAX_MONITOR_FIELD_TEXT + 32) return null;
    const selected: Record<string, string | number> = {};
    for (const field of settings.extraction.fields) {
      if (!Object.hasOwn(values, field.name)) return null;
      const normalized = normalizedValue(values[field.name], field.kind);
      if (normalized === null) return null;
      selected[field.name] = normalized;
    }
    const value = selected[identity.name];
    const id = `${identity.kind}:${value}`;
    const suppliedId = normalizedText(record.id, MAX_MONITOR_FIELD_TEXT + 32);
    const rawIdentity = typeof values[identity.name] === "string" ? normalizedText(values[identity.name]) : String(values[identity.name]);
    if (!suppliedId || ![id, String(value), rawIdentity].includes(suppliedId) || seen.has(id)) return null;
    seen.add(id); records.push({ id, values: selected });
  }
  records.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const snapshot: MonitorSnapshot = { observedAt: new Date(source.observedAt as string).toISOString(),
    url: new URL(source.url).href, records, complete: true, authenticationVerified: true,
    ...(!records.length ? { emptyConfirmed: true as const } : {}) };
  return new TextEncoder().encode(JSON.stringify(snapshot)).byteLength <= MAX_MONITOR_SNAPSHOT_BYTES ? snapshot : null;
}

function canonicalRecords(snapshot: MonitorSnapshot, fields?: string[]): string {
  return JSON.stringify(snapshot.records.map(record => ({ id: record.id,
    values: Object.fromEntries((fields ?? Object.keys(record.values)).slice().sort().map(field => [field, record.values[field]])),
  })).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** Freshness and source metadata do not make selected records different. */
export function monitorSnapshotsEqual(left: MonitorSnapshot, right: MonitorSnapshot): boolean {
  return canonicalRecords(left) === canonicalRecords(right);
}

function threshold(value: string | number | undefined, watch: Extract<MonitorWatch, { type: "threshold" }>): boolean {
  if (typeof value !== "number") return false;
  switch (watch.operator) {
    case "gt": return value > watch.value;
    case "gte": return value >= watch.value;
    case "lt": return value < watch.value;
    case "lte": return value <= watch.value;
    case "eq": return value === watch.value;
  }
}

/** Fixed rules operate exclusively on validated snapshots; no tools or effects. */
export function evaluateMonitor(config: MonitorConfig | unknown, baseline: MonitorSnapshot | null | unknown, current: MonitorSnapshot | unknown, now?: Date): MonitorOutcome {
  const settings = parseMonitorConfig(config);
  if (!settings) return { status: "could-not-check", message: "Review this monitor's configuration before checking it.", code: "MONITOR_CONFIG_INVALID", matched: false };
  const raw = object(current);
  if (raw && raw.authenticationVerified !== true) return { status: "reconnection-required", message: "The website's authenticated state could not be verified. Reconnect its saved browser profile.", code: "MONITOR_RECONNECTION_REQUIRED", matched: false };
  const snapshot = normalizeMonitorSnapshot(settings, current);
  if (!snapshot) return { status: "could-not-check", message: "The website did not provide a complete valid observation. The last valid baseline was kept.", code: "MONITOR_OBSERVATION_INVALID", matched: false };
  if (baseline == null) return { status: "unchanged", snapshot, message: "The first valid observation was saved as a silent baseline.", matched: false };
  const previous = normalizeMonitorSnapshot(settings, baseline);
  if (!previous) return { status: "could-not-check", message: "The saved baseline could not be verified. Review the monitor before replacing it.", code: "MONITOR_BASELINE_INVALID", matched: false };
  if (Date.parse(snapshot.observedAt) < Date.parse(previous.observedAt)) {
    return { status: "could-not-check", message: "The observation is older than the saved baseline. The last valid baseline was kept.", code: "MONITOR_OBSERVATION_STALE", matched: false };
  }
  const instant = now ?? new Date(snapshot.observedAt);
  if (!Number.isFinite(instant.getTime())) return { status: "could-not-check", message: "The check time is invalid. The baseline was kept.", code: "MONITOR_TIME_INVALID", matched: false };
  const oldRecords = new Map(previous.records.map(record => [record.id, record]));
  const watch = settings.watch;
  let matched = false;
  switch (watch.type) {
    case "new-records": matched = snapshot.records.some(record => !oldRecords.has(record.id)); break;
    case "threshold": matched = snapshot.records.some(record => threshold(record.values[watch.field], watch) &&
      !threshold(oldRecords.get(record.id)?.values[watch.field], watch)); break;
    case "status-transition": matched = snapshot.records.some(record => {
      const old = oldRecords.get(record.id)?.values[watch.field];
      return typeof old === "string" && old !== normalizedText(watch.to) && record.values[watch.field] === normalizedText(watch.to) &&
        (watch.from === undefined || old === normalizedText(watch.from));
    }); break;
    case "section-change": matched = canonicalRecords(previous, watch.fields) !== canonicalRecords(snapshot, watch.fields); break;
    case "overdue": {
      const grace = (watch.graceMinutes ?? 0) * minuteMs;
      const overdue = (value: string | number | undefined, at: number) => typeof value === "string" && Date.parse(value) + grace <= at;
      matched = snapshot.records.some(record => overdue(record.values[watch.field], instant.getTime()) &&
        !overdue(oldRecords.get(record.id)?.values[watch.field], Date.parse(previous.observedAt)));
      break;
    }
  }
  const changed = !monitorSnapshotsEqual(previous, snapshot) || matched;
  return { status: changed ? "changed" : "unchanged", snapshot, matched,
    message: matched ? "The observed change matched the watch condition." : changed ? "Selected website data changed without matching the watch condition." : "Selected website data is unchanged." };
}

/** Start from the current instant; missed checks never create a catch-up queue. */
export function nextMonitorCheck(config: MonitorConfig | unknown, after = new Date()): Date | null {
  const settings = parseMonitorConfig(config);
  if (!settings || !Number.isFinite(after.getTime())) return null;
  const target = after.getTime() + settings.intervalMinutes * minuteMs;
  if (!Number.isFinite(target) || Math.abs(target) > 8.64e15) return null;
  if (!settings.activeHours && settings.activeDays.length === 7) return new Date(target);
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: settings.timezone,
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const allowed = (instant: Date) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).filter(part => part.type !== "literal").map(part => [part.type, part.value]));
    const time = `${parts.hour}:${parts.minute}`;
    return settings.activeDays.includes(weekdays.indexOf(parts.weekday)) &&
      (!settings.activeHours || time >= settings.activeHours.start && time < settings.activeHours.end);
  };
  const first = new Date(target);
  if (allowed(first)) return first;
  // Walk real minutes, so nonexistent and repeated local wall times remain real.
  const start = Math.ceil(target / minuteMs) * minuteMs;
  for (let offset = 0; offset <= 8 * 24 * 60; offset++) {
    const candidate = new Date(start + offset * minuteMs);
    if (!Number.isFinite(candidate.getTime())) return null;
    if (allowed(candidate)) return candidate;
  }
  return null;
}
