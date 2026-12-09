import { z } from "zod";

export const executionModeSchema = z.enum(["automatic", "playwright", "steel"]);
export type ExecutionMode = z.infer<typeof executionModeSchema>;
export const historicalExecutionModeSchema = z.enum(["automatic", "playwright", "steel", "firecrawl", "browserbase"]);
export type HistoricalExecutionMode = z.infer<typeof historicalExecutionModeSchema>;
export const executionLabels: Record<HistoricalExecutionMode, string> = {
  automatic: "Act automatically", playwright: "Local Playwright", steel: "Cloud Steel", firecrawl: "Cloud Firecrawl", browserbase: "Cloud Browserbase",
};
export function isRetiredExecutionMode(value: unknown): value is "firecrawl" | "browserbase" {
  return value === "firecrawl" || value === "browserbase";
}
const choiceFields = {
  id: z.string().uuid(),
  summary: z.string().trim().min(1).max(1200),
  scope: z.string().trim().min(1).max(16000).optional(),
  timezone: z.string().min(1).max(80).optional(),
};
const choiceOption = <T extends typeof executionModeSchema | typeof historicalExecutionModeSchema>(mode: T) => z.object({
    id: mode, label: z.string().min(1).max(80), description: z.string().min(1).max(400),
    available: z.boolean(), unavailableReason: z.string().min(1).max(240).optional(),
  }).strict();
const validChoiceOptions = (options: { id: HistoricalExecutionMode; label: string }[], cloud: "steel" | "firecrawl" | "browserbase") => new Set(options.map(({ id }) => id)).size === options.length &&
  options.every(({ id, label }) => label === executionLabels[id]) &&
  options.some(({ id }) => id === "automatic") && options.some(({ id }) => id === "playwright") && options.some(({ id }) => id === cloud);
const executionChoiceSchema = z.object({ ...choiceFields, options: z.array(choiceOption(executionModeSchema)).length(3) }).strict()
  .refine(({ options }) => validChoiceOptions(options, "steel"));
const retiredExecutionChoiceSchema = z.object({ ...choiceFields, options: z.array(choiceOption(historicalExecutionModeSchema)).length(3), retired: z.literal(true).optional() }).strict()
  .refine(({ options }) => validChoiceOptions(options, "firecrawl") || validChoiceOptions(options, "browserbase"));
export type ExecutionChoice = z.infer<typeof executionChoiceSchema> & { retired?: never };
export type HistoricalExecutionChoice = ExecutionChoice | (Omit<z.infer<typeof retiredExecutionChoiceSchema>, "retired"> & { retired: true });
const taskFields = {
  summary: z.string().trim().min(1).max(1200), scope: z.string().trim().min(1).max(16000).optional(),
  connectedTools: z.array(z.string().min(1).max(180)).min(1).max(60).optional(),
  // Work coordination is separate from the remembered browser provider.
  workflow: z.enum(["tools", "browser_and_tools"]).optional(),
  // Unassessed steering messages are candidates, never dispatch authority.
  pendingInstructions: z.array(z.string().trim().min(1).max(4000)).min(1).max(40).optional(),
  methodPending: z.literal(true).optional(),
};
const validTask = (task: { mode: HistoricalExecutionMode; connectedTools?: string[]; pendingInstructions?: string[]; workflow?: "tools" | "browser_and_tools" }) => (!task.connectedTools || task.mode === "automatic" && task.workflow !== "browser_and_tools" && new Set(task.connectedTools).size === task.connectedTools.length) &&
  (task.workflow !== "tools" || task.mode === "automatic") &&
  (task.pendingInstructions?.reduce((size, instruction) => size + instruction.length, 0) ?? 0) <= 16000;
export const executionTaskSchema = z.object({ mode: executionModeSchema, ...taskFields }).strict().refine(validTask);
const retiredExecutionTaskSchema = z.object({ mode: z.enum(["firecrawl", "browserbase"]), ...taskFields, retired: z.literal(true).optional() }).strict().refine(validTask);
export type ExecutionTask = z.infer<typeof executionTaskSchema> & { retired?: never };
export type HistoricalExecutionTask = ExecutionTask | (Omit<z.infer<typeof retiredExecutionTaskSchema>, "retired"> & { retired: true });
export function parseExecutionTask(value: unknown): ExecutionTask | null {
  const parsed = executionTaskSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function parseExecutionChoice(value: unknown): ExecutionChoice | null {
  const result = executionChoiceSchema.safeParse(value);
  return result.success ? result.data : null;
}
/** Saved display metadata has a separate decoder and cannot pass current input validation. */
export function parseHistoricalExecutionChoice(value: unknown): HistoricalExecutionChoice | null {
  const current = parseExecutionChoice(value);
  if (current) return current;
  const legacy = retiredExecutionChoiceSchema.safeParse(value);
  return legacy.success ? { ...legacy.data, retired: true } : null;
}
export function parseHistoricalExecutionTask(value: unknown): HistoricalExecutionTask | null {
  const current = parseExecutionTask(value);
  if (current) return current;
  const legacy = retiredExecutionTaskSchema.safeParse(value);
  return legacy.success ? { ...legacy.data, retired: true } : null;
}
export function executionSelectionText(mode: HistoricalExecutionMode): string {
  return `Use ${executionLabels[mode].toLowerCase()} for my previous task.`;
}
export function formatExecutionChoicePrompt(choice: HistoricalExecutionChoice): string {
  return `Task awaiting a method choice: ${choice.summary}\nAvailable methods: ${choice.options.filter((option) => option.available).map((option) => option.label).join(", ")}. No action has started.`;
}
