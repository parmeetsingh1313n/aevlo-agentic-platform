import { z } from "zod";
import { publicBrowserNavigationUrl } from "./browser-navigation";

export const MAX_ROUTINE_DETAIL_STEPS = 32;
export const MAX_ROUTINE_DETAIL_EVIDENCE = 8;
export const MAX_ROUTINE_DETAIL_BYTES = 64 * 1024;
const phases = ["browser", "tool", "cleanup", "recovery"] as const;
const statuses = ["succeeded", "blocked", "failed", "uncertain"] as const;
const recoveryStatuses = ["receipt-restored", "interrupted", "busy"] as const;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const credentialField = /\b(?:password|passwd|passcode|otp|captcha|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|session(?:[ _-]?(?:id|token))?|token|secret|authorization|cookie|username|user[ _-]?id|account[ _-]?(?:id|number)|card[ _-]?number|credit[ _-]?card|cvv|cvc|iban|bearer)\b/i;

function detailUrl(value: unknown): string {
  const safe = publicBrowserNavigationUrl(value);
  if (!safe) return "";
  const url = new URL(safe);
  let path = url.pathname;
  try {
    for (let pass = 0; pass < 3; pass++) {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
    if (decodeURIComponent(path) !== path) return url.origin + "/";
  } catch { return url.origin + "/"; }
  // Credential routes can encode a reset/verification secret in the path even
  // after query values are removed. Retain only their public website origin.
  return path.split("/").some(segment => /^(?:reset|password|passwd|passcode|otp|captcha|api[-_]?key|access[-_]?token|refresh[-_]?token|token|session|secret|authorization|cookie|login|log[-_]?in|sign[-_]?in|auth|oauth|verify|verification)/i.test(segment))
    ? url.origin + "/" : safe;
}

/** Details contain result metadata, never arguments, provider payloads or credentials. */
function safeText(value: unknown, maximum: number): string {
  if (typeof value !== "string") return "";
  const sanitized = value.slice(0, maximum * 4)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/[^\s<>"'`]+/gi, (url) => detailUrl(url) || "[redacted URL]")
    .replace(/\s+/g, " ").trim();
  // Prose does not reliably delimit secret values. Redact the whole metadata
  // field rather than guessing where a credential starts or ends.
  return (credentialField.test(sanitized) ? "[Credential details redacted]" : sanitized).slice(0, maximum);
}
const text = (maximum: number) => z.string().min(1).max(maximum).refine(value => safeText(value, maximum) === value);
const stepSchema = z.object({
  name: text(120).refine(value => /^[A-Za-z0-9][A-Za-z0-9 _./:-]*$/.test(value)),
  phase: z.enum(phases), status: z.enum(statuses), code: code.optional(),
}).strict();
const evidenceSchema = z.object({
  url: z.string().min(1).max(2048).refine(value => detailUrl(value) === value),
  detail: text(1000),
}).strict();
const usageSchema = z.object({ requests: count, inputTokens: count, outputTokens: count, totalTokens: count,
  coverage: z.literal("integration-model") }).strict();
const recoverySchema = z.object({ status: z.enum(recoveryStatuses), reason: text(500) }).strict();
const detailsSchema = z.object({
  version: z.literal(1), steps: z.array(stepSchema).max(MAX_ROUTINE_DETAIL_STEPS),
  evidence: z.array(evidenceSchema).max(MAX_ROUTINE_DETAIL_EVIDENCE), usage: usageSchema.optional(),
  recovery: recoverySchema.optional(), omittedSteps: count.optional(),
}).strict();

export type RoutineRunStep = z.infer<typeof stepSchema>;
export type RoutineRunEvidence = z.infer<typeof evidenceSchema>;
export type RoutineRunUsage = z.infer<typeof usageSchema>;
export type RoutineRunDetails = z.infer<typeof detailsSchema>;

const bytes = (value: RoutineRunDetails) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export function parseRoutineRunDetails(value: unknown): RoutineRunDetails | null {
  const parsed = detailsSchema.safeParse(value);
  return parsed.success && bytes(parsed.data) <= MAX_ROUTINE_DETAIL_BYTES ? parsed.data : null;
}
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : null;

/** Project only bounded, sanitized metadata from a server result or saved receipt. */
export function sanitizeRoutineRunDetails(value: unknown): RoutineRunDetails | null {
  const row = object(value);
  if (!row || row.version !== undefined && row.version !== 1) return null;
  const suppliedSteps = Array.isArray(row.steps) ? row.steps : [];
  const steps = suppliedSteps.slice(0, MAX_ROUTINE_DETAIL_STEPS).flatMap(value => {
    const step = object(value);
    if (!step) return [];
    const parsed = stepSchema.safeParse({ name: safeText(step.name, 120), phase: step.phase, status: step.status,
      ...(code.safeParse(step.code).success ? { code: step.code } : {}) });
    return parsed.success ? [parsed.data] : [];
  });
  const evidence = (Array.isArray(row.evidence) ? row.evidence : []).slice(0, MAX_ROUTINE_DETAIL_EVIDENCE).flatMap(value => {
    const entry = object(value);
    if (!entry) return [];
    const parsed = evidenceSchema.safeParse({ url: detailUrl(entry.url), detail: safeText(entry.detail, 1000) });
    return parsed.success ? [parsed.data] : [];
  });
  const suppliedUsage = object(row.usage);
  const usage = usageSchema.safeParse(suppliedUsage && { requests: suppliedUsage.requests, inputTokens: suppliedUsage.inputTokens,
    outputTokens: suppliedUsage.outputTokens, totalTokens: suppliedUsage.totalTokens, coverage: suppliedUsage.coverage });
  const suppliedRecovery = object(row.recovery);
  const recovery = recoverySchema.safeParse(suppliedRecovery && { status: suppliedRecovery.status, reason: safeText(suppliedRecovery.reason, 500) });
  const omitted = (count.safeParse(row.omittedSteps).success ? row.omittedSteps as number : 0) + suppliedSteps.length - steps.length;
  const details: RoutineRunDetails = { version: 1, steps, evidence, ...(usage.success ? { usage: usage.data } : {}),
    ...(recovery.success ? { recovery: recovery.data } : {}), ...(omitted > 0 ? { omittedSteps: Math.min(Number.MAX_SAFE_INTEGER, omitted) } : {}) };
  return parseRoutineRunDetails(details);
}
export const buildRoutineRunDetails = sanitizeRoutineRunDetails;
