import { z } from "zod";
import { containsCredentialAssignment } from "./credential-privacy";
import type { ToolCatalogItem } from "./tool-catalog";
import { routineBrowserSchema, nativeRoutineBrowserBindingSchema } from "./routine-browser-binding";
export { routineBrowserSchema } from "./routine-browser-binding";

export function validTimezone(value: string): boolean {
  if (!value || value.length > 100) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(); return true; }
  catch { return false; }
}

function validDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateScheduleFields(schedule: { frequency: string; startDate: string; days: number[]; monthDay: number | null; repeatEvery?: number | null; endDate?: string | null }, context: z.RefinementCtx) {
  if (new Set(schedule.days).size !== schedule.days.length) context.addIssue({ code: "custom", message: "Use each weekday once." });
  if (["daily", "weekly"].includes(schedule.frequency) && !schedule.days.length) context.addIssue({ code: "custom", message: "Choose the days for this routine." });
  if (["once", "monthly"].includes(schedule.frequency) && schedule.days.length) context.addIssue({ code: "custom", message: "This frequency does not use weekdays." });
  if ((schedule.frequency === "monthly") !== (schedule.monthDay !== null)) context.addIssue({ code: "custom", message: "Only monthly routines use a day of the month." });
  if (schedule.frequency === "once" && (schedule.repeatEvery ?? 1) !== 1) context.addIssue({ code: "custom", path: ["repeatEvery"], message: "A one-time routine does not repeat." });
  if (schedule.endDate && schedule.endDate < schedule.startDate) context.addIssue({ code: "custom", path: ["endDate"], message: "The end date must be on or after the start date." });
}

export const routineScheduleSchema = z.object({
  frequency: z.enum(["once", "daily", "weekly", "monthly"]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(validDate),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().min(1).max(100).refine(validTimezone),
  days: z.array(z.number().int().min(0).max(6)).max(7),
  monthDay: z.number().int().min(1).max(31).nullable().describe("Always include: day 1–31 for monthly; null for every other frequency."),
  repeatEvery: z.number().int().min(1).max(52).optional().describe("Repeat every N days, calendar weeks, or months, anchored to startDate. Omit for every 1; once uses 1."),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(validDate).optional().describe("Optional inclusive final date in this schedule's timezone; omit when there is no end date."),
}).strict().superRefine(validateScheduleFields);

export const toolSuggestionInputSchema = z.object({
  slug: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  reason: z.string().trim().min(1).max(500),
}).strict();
const credentialIssue = "Remove credentials from routine details. Use the secure browser sign-in form.";
const routineText = (max: number) => z.string().trim().min(1).max(max).refine(value => !containsCredentialAssignment(value), credentialIssue);
function safeBinding(binding?: z.infer<typeof nativeRoutineBrowserBindingSchema> | null) {
  if (!binding) return true;
  const fields = [binding.scope, binding.websiteUrl, binding.confirmation.text, binding.confirmation.url ?? "",
    ...(binding.allowedOrigins ?? [])];
  for (const input of binding.inputs ?? []) {
    // Names and values are combined when constructing the browser prompt.
    fields.push(input.value ?? "", input.name.replaceAll("_", " ") + ": " + (input.value ?? ""));
  }
  return !fields.some(containsCredentialAssignment);
}
// Keep refinements at the field level. Planning extends this schema with
// nullable clock defaults and the Agents SDK exports it to JSON Schema.
export const routineDraftSchema = z.object({
  name: routineText(120),
  goal: routineText(1000),
  instructions: routineText(4000),
  schedule: routineScheduleSchema,
  tools: z.array(toolSuggestionInputSchema.extend({ reason: routineText(500) })).max(7).describe("Always include the required catalog integrations with reasons; use [] when this routine needs none."),
  browser: routineBrowserSchema.refine(browser => safeBinding(browser.binding), credentialIssue).optional().describe("Include for interactive website work. Cloud Steel is the default; Local Playwright runs on the app host. Omit for integration-only routines. Never supply a profile or fallback."),
}).strict();
// Some compatible providers omit semantically empty required arguments. Only
// native tool parsing supplies these empty values; display/text envelopes remain
// strict, and schedule refinements still reject missing meaningful choices.
export const nativeRoutineDraftSchema = routineDraftSchema.extend({
  browser: z.object({
    provider: routineBrowserSchema.shape.provider.nullable(),
    maxActions: routineBrowserSchema.shape.maxActions.nullable(),
    timeoutSeconds: routineBrowserSchema.shape.timeoutSeconds.nullable(),
    binding: nativeRoutineBrowserBindingSchema.refine(safeBinding, credentialIssue).nullable().optional(),
  }).strict().nullable().optional(),
  schedule: z.object({
    ...routineScheduleSchema.shape,
    days: routineScheduleSchema.shape.days.default([]),
    monthDay: routineScheduleSchema.shape.monthDay.default(null),
    // Strict native JSON schemas make optional fields required and nullable.
    // Keep the exposed schema representable as JSON Schema. The native tool
    // removes null before validating the saved/text draft representation.
    repeatEvery: routineScheduleSchema.shape.repeatEvery.nullable(),
    endDate: routineScheduleSchema.shape.endDate.nullable(),
  }).strict().superRefine(validateScheduleFields),
  tools: routineDraftSchema.shape.tools.default([]),
});
/** Normalize native optional nulls before validating the saved draft contract. */
export function normalizeNativeRoutineDraft(input: z.infer<typeof nativeRoutineDraftSchema>): RoutineDraft {
  const { repeatEvery, endDate, ...schedule } = input.schedule;
  const { browser, ...routine } = input;
  const binding = browser?.binding;
  const browserFields = browser ? Object.fromEntries(Object.entries(browser).filter(([key, value]) => key !== "binding" && value != null)) : undefined;
  return routineDraftSchema.parse({ ...routine, ...(browserFields ? { browser: { ...browserFields, ...(binding ? { binding: {
    websiteUrl: binding.websiteUrl, scope: binding.scope,
    ...(binding.allowedOrigins != null ? { allowedOrigins: binding.allowedOrigins } : {}),
    ...(binding.inputs != null ? { inputs: binding.inputs.map(({ value, ...input }) => ({ ...input, ...(value != null ? { value } : {}) })) } : {}),
    confirmation: { text: binding.confirmation.text, ...(binding.confirmation.url != null ? { url: binding.confirmation.url } : {}) },
  } } : {}) } } : {}), schedule: { ...schedule, ...(repeatEvery != null ? { repeatEvery } : {}), ...(endDate != null ? { endDate } : {}) } });
}
export const routineToolInputSchema = z.object({
  response: z.string().trim().min(1).max(2000),
  routine: routineDraftSchema,
}).strict();
export const suggestionToolInputSchema = z.object({
  response: z.string().trim().min(1).max(2000),
  suggestedTools: z.array(toolSuggestionInputSchema).min(1).max(7),
  resumeAfterConnection: z.boolean().optional().describe("True only for an immediate user task waiting for these integrations before any external action; false for connection-only requests or routine drafts."),
}).strict();
export const nativeSuggestionToolInputSchema = suggestionToolInputSchema.omit({ response: true }).extend({
  resumeAfterConnection: suggestionToolInputSchema.shape.resumeAfterConnection.default(false),
});

export type AgentContinuation = { id: string; requiredTools: string[] };
const continuationSchema = z.object({
  id: z.string().uuid(),
  requiredTools: z.array(toolSuggestionInputSchema.shape.slug).min(1).max(7),
}).strict().refine(({ requiredTools }) => new Set(requiredTools).size === requiredTools.length);
/** Continuations are supplied by the authenticated server, never the model. */
export function parseAgentContinuation(value: unknown): AgentContinuation | null {
  const parsed = continuationSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type RoutineSchedule = z.infer<typeof routineScheduleSchema>;
export type RoutineBrowser = z.infer<typeof routineBrowserSchema>;
export type RoutineDraft = z.infer<typeof routineDraftSchema>;
export type ToolSuggestion = z.infer<typeof toolSuggestionInputSchema> & { name: string; description: string };
export type RoutineEditTarget = { routineId: string; expectedVersion: string };
export type RoutineProposal = Omit<RoutineDraft, "tools"> & { id: string; tools: ToolSuggestion[]; edit?: RoutineEditTarget };
export { routineSignInNote, withRoutineSignInNote } from "./credential-privacy";

/** A model chooses slugs; the server supplies all integration identity metadata. */
export function resolveToolSuggestions(value: unknown, catalog: ToolCatalogItem[]): ToolSuggestion[] | null {
  const parsed = z.array(toolSuggestionInputSchema).max(7).safeParse(value);
  if (!parsed.success || new Set(parsed.data.map((tool) => tool.slug)).size !== parsed.data.length) return null;
  const result: ToolSuggestion[] = [];
  for (const suggestion of parsed.data) {
    const item = catalog.find((tool) => tool.slug === suggestion.slug && tool.isActive);
    if (!item) return null;
    result.push({ ...suggestion, name: item.name, description: item.description });
  }
  return result;
}

const displayToolSchema = toolSuggestionInputSchema.extend({ name: z.string().min(1).max(80), description: z.string().max(1000) }).strict();
export function parseDisplaySuggestions(value: unknown): ToolSuggestion[] | null {
  const parsed = z.array(displayToolSchema).max(7).safeParse(value);
  return parsed.success && new Set(parsed.data.map((tool) => tool.slug)).size === parsed.data.length ? parsed.data : null;
}
export function parseRoutineProposal(value: unknown): RoutineProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !["id", "name", "goal", "instructions", "schedule", "tools", "browser", "edit"].includes(key))) return null;
  if (typeof record.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(record.id)) return null;
  const tools = parseDisplaySuggestions(record.tools);
  const parsed = routineDraftSchema.safeParse({ name: record.name, goal: record.goal, instructions: record.instructions, schedule: record.schedule,
    tools: tools?.map(({ slug, reason }) => ({ slug, reason })), ...(record.browser !== undefined ? { browser: record.browser } : {}) });
  let edit: RoutineEditTarget | undefined;
  if (record.edit !== undefined) {
    const target = z.object({ routineId: z.string().uuid(), expectedVersion: z.string().regex(/^\d{1,20}$/) }).strict().safeParse(record.edit);
    if (!target.success) return null;
    edit = target.data;
  }
  return parsed.success && tools ? { id: record.id, ...parsed.data, tools, ...(edit ? { edit } : {}) } : null;
}

/** The schedule is a local-time definition; no UTC execution time is promised. */
export function describeRoutineSchedule(schedule: RoutineSchedule): string {
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const frequency = schedule.frequency === "monthly" ? `Monthly, day ${schedule.monthDay}`
    : schedule.frequency === "once" ? "Once" : `${schedule.frequency === "daily" ? "Daily" : "Weekly"}: ${schedule.days.map((day) => weekdays[day]).join(", ")}`;
  const repeat = (schedule.repeatEvery ?? 1) > 1 ? `; repeats every ${schedule.repeatEvery} ${schedule.frequency === "daily" ? "days" : schedule.frequency === "weekly" ? "weeks" : "months"}` : "";
  return `${frequency}${repeat}; starts ${schedule.startDate} at ${schedule.time}, ${schedule.timezone}${schedule.endDate ? `; ends ${schedule.endDate} (inclusive)` : ""}`;
}
export function formatRoutinePrompt(routine: RoutineProposal): string {
  const binding = routine.browser?.binding;
  return `Routine draft (not saved or scheduled): ${routine.name}\nGoal: ${routine.goal}\nInstructions: ${routine.instructions}\nSchedule: ${describeRoutineSchedule(routine.schedule)}${routine.browser ? `\nBrowser: ${routine.browser.provider === "steel" ? "Cloud Steel" : "Local Playwright"}; maximum ${routine.browser.maxActions} planning/actions; ${routine.browser.timeoutSeconds} seconds` : ""}${binding ? `\nWebsite: ${binding.websiteUrl}\nWebsite scope: ${binding.scope}\nConfirmation: ${binding.confirmation.text}${binding.confirmation.url ? ` at ${binding.confirmation.url}` : ""}\nInputs: ${(binding.inputs ?? []).map(input => `${input.name}: ${input.source === "scheduled_date" ? "reserved occurrence date" : input.value}`).join("; ") || "None"}` : ""}\nRequired tools: ${routine.tools.map((tool) => `${tool.name}: ${tool.reason}`).join("; ") || "None"}`;
}
export function formatSuggestionPrompt(tools: ToolSuggestion[]): string {
  return `Suggested integrations (connection status must be checked):\n${tools.map((tool) => `- ${tool.name}: ${tool.reason}`).join("\n")}`;
}
