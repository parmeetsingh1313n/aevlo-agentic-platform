import { z } from "zod";

export const executionModeSchema = z.enum(["automatic", "playwright", "browserbase"]);
export type ExecutionMode = z.infer<typeof executionModeSchema>;
export const executionLabels: Record<ExecutionMode, string> = {
  automatic: "Act automatically", playwright: "Local Playwright", browserbase: "Cloud Browserbase",
};
const executionChoiceSchema = z.object({
  id: z.string().uuid(),
  summary: z.string().trim().min(1).max(1200),
  timezone: z.string().min(1).max(80).optional(),
  options: z.array(z.object({
    id: executionModeSchema, label: z.string().min(1).max(80), description: z.string().min(1).max(400),
    available: z.boolean(), unavailableReason: z.string().min(1).max(240).optional(),
  }).strict()).length(3),
}).strict().refine(({ options }) => new Set(options.map(({ id }) => id)).size === options.length &&
  options.every(({ id, label }) => label === executionLabels[id]) &&
  options.some(({ id }) => id === "playwright") && options.some(({ id }) => id === "browserbase"));
export type ExecutionChoice = z.infer<typeof executionChoiceSchema>;
export const executionTaskSchema = z.object({ mode: executionModeSchema, summary: z.string().trim().min(1).max(1200), scope: z.string().trim().min(1).max(16000).optional() }).strict();
export type ExecutionTask = z.infer<typeof executionTaskSchema>;
export function parseExecutionTask(value: unknown): ExecutionTask | null {
  const parsed = executionTaskSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function parseExecutionChoice(value: unknown): ExecutionChoice | null {
  const result = executionChoiceSchema.safeParse(value);
  return result.success ? result.data : null;
}
export function executionSelectionText(mode: ExecutionMode): string {
  return `Use ${executionLabels[mode].toLowerCase()} for my previous task.`;
}
export function formatExecutionChoicePrompt(choice: ExecutionChoice): string {
  return `Task awaiting a method choice: ${choice.summary}\nAvailable methods: ${choice.options.filter((option) => option.available).map((option) => option.label).join(", ")}. No action has started.`;
}
