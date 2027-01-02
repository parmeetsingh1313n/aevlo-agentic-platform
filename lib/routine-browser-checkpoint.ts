import { z } from "zod";
import { browserProviderSchema } from "./browser-types";
import { browserLoginChallengeSchema } from "./browser-login-types";
import { publicBrowserNavigationUrl } from "./browser-navigation";

export const MAX_ROUTINE_BROWSER_DISPATCHES = 64;
export const routineBrowserDispatchKindSchema = z.enum(["start", "open_url", "click", "type_text", "press_key", "scroll", "open_login", "sign_in"]);
export type RoutineBrowserDispatchKind = z.infer<typeof routineBrowserDispatchKindSchema>;
export const routineBrowserCleanupStateSchema = z.enum(["pending", "confirmed", "retained", "uncertain"]);
export type RoutineBrowserCleanupState = z.infer<typeof routineBrowserCleanupStateSchema>;
const timestamp = z.string().datetime({ offset: true });
const url = z.string().url().max(2048).refine(value => {
  if (publicBrowserNavigationUrl(value) !== value) return false;
  const host = new URL(value).hostname.toLowerCase();
  return !/^(?:localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) && !host.endsWith(".localhost") && !host.startsWith("[");
});
export const routineBrowserReceiptSchema = z.object({
  provider: browserProviderSchema, resultType: z.enum(["completed", "blocked", "failed", "uncertain"]),
  response: z.string().trim().min(1).max(6000), actions: z.number().int().min(0).max(60),
  needsLogin: z.boolean().optional(), needsVerification: z.boolean().optional(), cleanupFailed: z.boolean().optional(),
  browserLogin: browserLoginChallengeSchema.optional(), canContinue: z.literal(false).optional(),
  websiteChoices: z.object({ response: z.string().trim().min(1).max(300), options: z.array(z.object({
    url, label: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(160),
  }).strict()).min(2).max(5) }).strict().optional(),
  evidence: z.array(z.object({ url, detail: z.string().trim().min(1).max(1000) }).strict()).min(1).max(8).optional(),
}).strict().superRefine((receipt, context) => {
  if (receipt.resultType === "completed" && (!receipt.evidence?.length || receipt.needsLogin || receipt.needsVerification || receipt.browserLogin || receipt.websiteChoices)) {
    context.addIssue({ code: "custom", message: "Completed browser work requires verified evidence." });
  }
  if ((receipt.needsLogin || receipt.needsVerification || receipt.browserLogin || receipt.websiteChoices) && receipt.resultType !== "blocked" && !(receipt.resultType === "uncertain" && receipt.cleanupFailed)) {
    context.addIssue({ code: "custom", message: "Interactive handoffs cannot confirm browser completion." });
  }
});
export type RoutineBrowserReceipt = z.infer<typeof routineBrowserReceiptSchema>;
export const routineBrowserCheckpointSchema = z.object({
  version: z.literal(1), provider: browserProviderSchema,
  actions: z.array(z.object({ actionId: z.string().uuid(), taskLeaseId: z.string().uuid(), kind: routineBrowserDispatchKindSchema,
    state: z.enum(["dispatching", "acknowledged"]), startedAt: timestamp, acknowledgedAt: timestamp.optional(),
  }).strict()).max(MAX_ROUTINE_BROWSER_DISPATCHES),
  receipt: routineBrowserReceiptSchema.optional(), receiptSavedAt: timestamp.optional(),
  cleanupState: routineBrowserCleanupStateSchema, deliveryStartedAt: timestamp.optional(),
}).strict().superRefine((checkpoint, context) => {
  if (checkpoint.receipt && (checkpoint.receipt.provider !== checkpoint.provider || !checkpoint.receiptSavedAt) ||
    !checkpoint.receipt && checkpoint.receiptSavedAt || new Set(checkpoint.actions.map(action => action.actionId)).size !== checkpoint.actions.length ||
    checkpoint.actions.some(action => (action.state === "acknowledged") !== Boolean(action.acknowledgedAt)) ||
    checkpoint.receipt?.resultType === "completed" && checkpoint.actions.some(action => action.state === "dispatching")) {
    context.addIssue({ code: "custom", message: "The browser checkpoint is inconsistent." });
  }
});
export type RoutineBrowserCheckpoint = z.infer<typeof routineBrowserCheckpointSchema>;
export function parseRoutineBrowserCheckpoint(value: unknown): RoutineBrowserCheckpoint | null {
  const parsed = routineBrowserCheckpointSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
