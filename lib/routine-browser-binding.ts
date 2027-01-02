import { z } from "zod";
import { createExecutionScope } from "./agent-execution-scope";
import type { RoutineBrowser } from "./agent-routine";

const inputName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const placeholder = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}/g;
const credentialParameter = /^(?:access_?token|refresh_?token|id_?token|token|api_?key|key|secret|password|passwd|authorization|credential|session(?:id|_id)?|code)$/i;

function publicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host.includes(":")) return /^[23][a-f0-9]{3}:/.test(host);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    return a !== 0 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) &&
      !(a === 198 && (b === 18 || b === 19)) && a < 224;
  }
  return host.includes(".") && !/(^|\.)(localhost|local|internal|test|invalid)$/.test(host);
}

/** Static validation; the browser runtime also checks DNS before navigating. */
export function publicUrl(value: string, template = false): URL | null {
  if (!value || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  if (template && /^[a-z]+:\/\/[^/?#]*\{\{/i.test(value)) return null;
  const candidate = template ? value.replace(placeholder, (_, name: string) => `routine-input-${name}`) : value;
  if (/\{\{|\}\}/.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        (url.port && !["80", "443"].includes(url.port)) || !publicHost(url.hostname)) return null;
    for (const key of url.searchParams.keys()) if (credentialParameter.test(key)) return null;
    if (/(?:access_?token|refresh_?token|id_?token|password|secret|api_?key)\s*=/i.test(decodeURIComponent(url.hash))) return null;
    return url;
  } catch { return null; }
}

const websiteUrlSchema = z.string().trim().min(1).max(2048).refine(value => !!publicUrl(value, true), "Use a public HTTP or HTTPS website without credentials or custom ports.");
const originSchema = z.string().trim().min(1).max(2048).refine(value => !!publicUrl(value), "Use a public website origin.");
export const routineBrowserInputSchema = z.object({
  name: z.string().regex(inputName),
  source: z.enum(["fixed", "scheduled_date"]),
  value: z.string().trim().min(1).max(1000).optional(),
}).strict().superRefine((input, context) => {
  if (input.source === "fixed" && input.value === undefined) context.addIssue({ code: "custom", path: ["value"], message: "Enter the fixed input value." });
  if (input.source === "scheduled_date" && input.value !== undefined) context.addIssue({ code: "custom", path: ["value"], message: "The occurrence supplies the scheduled date." });
  if (input.value && /\{\{|\}\}/.test(input.value)) context.addIssue({ code: "custom", path: ["value"], message: "Fixed input values cannot contain unresolved placeholders." });
});

export const routineBrowserBindingSchema = z.object({
  websiteUrl: websiteUrlSchema,
  allowedOrigins: z.array(originSchema).max(8).optional(),
  scope: z.string().trim().min(1).max(2000),
  inputs: z.array(routineBrowserInputSchema).max(16).optional(),
  confirmation: z.object({ text: z.string().trim().min(1).max(1000), url: websiteUrlSchema.optional() }).strict(),
}).strict().superRefine((binding, context) => {
  const names = new Set<string>();
  for (const [index, input] of (binding.inputs ?? []).entries()) {
    if (names.has(input.name)) context.addIssue({ code: "custom", path: ["inputs", index, "name"], message: "Use each input name once." });
    names.add(input.name);
  }
  for (const [path, value] of [["websiteUrl", binding.websiteUrl], ["scope", binding.scope], ["confirmation.text", binding.confirmation.text], ["confirmation.url", binding.confirmation.url]] as const) {
    if (!value) continue;
    for (const match of value.matchAll(placeholder)) if (!names.has(match[1])) context.addIssue({ code: "custom", path: path.split("."), message: `Declare the ${match[1]} input.` });
    if (/\{\{|\}\}/.test(value.replace(placeholder, ""))) context.addIssue({ code: "custom", path: path.split("."), message: "Use complete named input placeholders." });
  }
  const target = publicUrl(binding.websiteUrl, true);
  const confirmation = binding.confirmation.url && publicUrl(binding.confirmation.url, true);
  if (target && confirmation && !new Set([target.origin, ...(binding.allowedOrigins ?? []).flatMap(value => publicUrl(value)?.origin ?? [])]).has(confirmation.origin)) {
    context.addIssue({ code: "custom", path: ["confirmation", "url"], message: "The confirmation must use a configured website origin." });
  }
});

// Native strict schemas represent omitted fields as null. Avoid preprocessing
// or transforms here so the Agents SDK can export the complete JSON schema.
export const nativeRoutineBrowserBindingSchema = z.object({
  ...routineBrowserBindingSchema.shape,
  allowedOrigins: routineBrowserBindingSchema.shape.allowedOrigins.nullable(),
  inputs: z.array(z.object({
    name: routineBrowserInputSchema.shape.name,
    source: routineBrowserInputSchema.shape.source,
    value: routineBrowserInputSchema.shape.value.nullable(),
  }).strict()).max(16).nullable().optional(),
  confirmation: z.object({
    text: routineBrowserBindingSchema.shape.confirmation.shape.text,
    url: routineBrowserBindingSchema.shape.confirmation.shape.url.nullable(),
  }).strict(),
}).strict();

export const routineBrowserSchema = z.object({
  provider: z.enum(["steel", "playwright"]).default("steel"),
  maxActions: z.number().int().min(1).max(60).default(28),
  timeoutSeconds: z.number().int().min(30).max(900).default(300),
  binding: routineBrowserBindingSchema.optional(),
}).strict();

export type RoutineBrowserBinding = z.infer<typeof routineBrowserBindingSchema>;
export type ResolvedRoutineBrowserBinding = Omit<RoutineBrowserBinding, "allowedOrigins" | "inputs"> & {
  allowedOrigins: string[];
  inputs: Record<string, string>;
};

function origins(binding: RoutineBrowserBinding): string[] {
  return [...new Set([publicUrl(binding.websiteUrl, true)!.origin, ...(binding.allowedOrigins ?? []).map(value => publicUrl(value)!.origin)])].sort();
}

/** Definition comparisons include every reviewed field, independent of order. */
export function sameRoutineBrowserBinding(record: RoutineBrowserBinding | undefined, desired: RoutineBrowserBinding | undefined): boolean {
  if (!record || !desired) return !record && !desired;
  const canonical = (value: RoutineBrowserBinding): string | null => {
    const parsed = routineBrowserBindingSchema.safeParse(value);
    if (!parsed.success) return null;
    const binding = parsed.data;
    const url = (value: string) => {
      let marker = "__routine_placeholder_";
      while (value.toLowerCase().includes(marker)) marker = `_${marker}`;
      const names: string[] = [];
      const marked = value.replace(placeholder, (_, name: string) => `${marker}${names.push(name) - 1}__`);
      return { href: new URL(marked).href, placeholders: names };
    };
    return JSON.stringify({ websiteUrl: url(binding.websiteUrl), allowedOrigins: origins(binding), scope: binding.scope,
      inputs: [...(binding.inputs ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
      confirmation: { text: binding.confirmation.text, ...(binding.confirmation.url ? { url: url(binding.confirmation.url) } : {}) } });
  };
  const left = canonical(record), right = canonical(desired);
  return left !== null && right !== null && left === right;
}

function interpolate(value: string, inputs: Record<string, string>, encode = false): string {
  const resolved = value.replace(placeholder, (_, name: string) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`The routine input ${name} is missing.`);
    return encode ? encodeURIComponent(inputs[name]) : inputs[name];
  });
  if (/\{\{|\}\}/.test(resolved)) throw new Error("The routine contains unresolved input placeholders.");
  return resolved;
}

export function prepareRoutineBrowserTask(instructions: string, browser: RoutineBrowser, scheduledFor: Date, timezone: string): {
  task: string; authorizedScope: string; binding?: ResolvedRoutineBrowserBinding;
} {
  const settings = routineBrowserSchema.parse(browser);
  if (!settings.binding) return { task: instructions, authorizedScope: createExecutionScope([instructions]) };
  if (!Number.isFinite(scheduledFor?.getTime()) || !timezone || timezone.length > 100) throw new Error("The reserved routine occurrence is invalid.");
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(scheduledFor);
  const datePart = (type: string) => parts.find(part => part.type === type)!.value;
  const date = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;
  const inputs: Record<string, string> = Object.fromEntries((settings.binding.inputs ?? []).map(input => [input.name, input.source === "scheduled_date" ? date : input.value!]));
  const task = interpolate(instructions, inputs);
  if (!task.trim() || task.length > 16_000) throw new Error("The resolved routine instructions exceed their safe limit.");
  const scope = interpolate(settings.binding.scope, inputs);
  const website = publicUrl(interpolate(settings.binding.websiteUrl, inputs, true));
  const confirmationText = interpolate(settings.binding.confirmation.text, inputs);
  const confirmationUrl = settings.binding.confirmation.url ? publicUrl(interpolate(settings.binding.confirmation.url, inputs, true)) : undefined;
  if (!website || (settings.binding.confirmation.url && !confirmationUrl) || scope.length > 4000 || confirmationText.length > 4000) throw new Error("The resolved website binding is invalid or too large.");
  const allowedOrigins = [...new Set([website.origin, ...origins(settings.binding)])].sort();
  if (confirmationUrl && !allowedOrigins.includes(confirmationUrl.origin)) throw new Error("The confirmation website is outside this routine's origins.");
  const binding: ResolvedRoutineBrowserBinding = { websiteUrl: website.href, allowedOrigins, scope, inputs,
    confirmation: { text: confirmationText, ...(confirmationUrl ? { url: confirmationUrl.href } : {}) } };
  return { task, authorizedScope: createExecutionScope([`${task}\nWebsite scope: ${scope}`]), binding };
}
