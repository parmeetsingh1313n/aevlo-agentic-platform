import { z } from "zod";
import { routineDraftSchema } from "./agent-routine";

export const MAX_ROUTINE_FEEDBACK_ISSUES = 5;
export const MAX_ROUTINE_FEEDBACK_MESSAGE_LENGTH = 1000;

/** Client-reported draft diagnostics carry context, never saved or execution authority. */
export const routineEditFeedbackSchema = z.object({
  draft: routineDraftSchema.refine(({ tools }) => new Set(tools.map(({ slug }) => slug)).size === tools.length),
  issues: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
    message: z.string().trim().min(1).max(MAX_ROUTINE_FEEDBACK_MESSAGE_LENGTH),
  }).strict()).min(1).max(MAX_ROUTINE_FEEDBACK_ISSUES),
}).strict();

export type RoutineEditFeedback = z.infer<typeof routineEditFeedbackSchema>;

export function parseRoutineEditFeedback(value: unknown): RoutineEditFeedback | null {
  const parsed = routineEditFeedbackSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
