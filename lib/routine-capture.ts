import { z } from "zod";
import { readExecutionScope } from "./agent-execution-scope";
import { publicBrowserNavigationUrl } from "./browser-navigation";
import { routineBrowserBindingSchema } from "./routine-browser-binding";
import { createManualRoutineDraft } from "./routine-draft";
import { validTimezone, type RoutineProposal } from "./agent-routine";

// Captured methods must never store website credentials or a visual action replay.
const sensitiveValue = /\b(?:password|passwd|passcode|otp|captcha|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|session(?:id|_id)?|secret|authorization|username|user[ _-]?id|account[ _-]?(?:id|number)|card[ _-]?number|credit[ _-]?card|cvv|cvc|iban)\s*(?::|=|--)\s*\S+/i;
const sensitiveInput = /\b(?:enter|type|fill|use|set)\b.{0,60}\b(?:password|passwd|passcode|otp|captcha|username|user[ _-]?id|account[ _-]?(?:id|number)|card[ _-]?number|credit[ _-]?card|cvv|cvc|iban|api[ _-]?key|access[ _-]?token|secret)\b/i;
const accountValue = /\b(?:\d[ -]?){13,19}\b|\b(?:password|passwd|passcode|otp|username|user[ _-]?id|account[ _-]?(?:id|number)|cvv|cvc)\s+(?:is\s+)?["'][^"']+["']/i;
const visualReplay = /\b(?:coordinates?|click\s+at|x\s*=\s*\d|y\s*=\s*\d)\b/i;
// Credential values in prose have no dependable delimiter. Keep any task
// mentioning these fields out of automatic capture and require manual review.
const credentialField = /\b(?:password|passwd|passcode|otp|captcha|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|session(?:[ _-]?(?:id|token))?|token|bearer|secret|authorization|cookie|username|user[ _-]?id|account[ _-]?(?:id|number)|card[ _-]?number|credit[ _-]?card|cvv|cvc|iban)\b/i;
const safeText = (value: string) => !credentialField.test(value) && !sensitiveValue.test(value) && !sensitiveInput.test(value) && !accountValue.test(value) && !visualReplay.test(value) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const publicOrigin = z.string().max(2048).refine(value => {
  try { return new URL(value).origin + "/" === value && routineBrowserBindingSchema.shape.websiteUrl.safeParse(value).success; }
  catch { return false; }
});
const captureSchema = z.object({
  id: z.string().uuid(), provider: z.enum(["steel", "playwright"]),
  instructions: z.string().trim().min(1).max(4000).refine(safeText),
  timezone: z.string().max(100).refine(validTimezone), websiteUrl: publicOrigin,
  evidence: z.array(z.object({ url: publicOrigin, detail: z.string().trim().min(1).max(1000).refine(safeText) }).strict()).min(1).max(8),
}).strict();
export type BrowserRoutineCapture = z.infer<typeof captureSchema>;
export function parseBrowserRoutineCapture(value: unknown): BrowserRoutineCapture | null {
  const parsed = captureSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function originUrl(raw: unknown): string {
  const url = publicBrowserNavigationUrl(raw);
  if (!url) return "";
  const origin = new URL(url).origin + "/";
  return publicOrigin.safeParse(origin).success ? origin : "";
}

function normalizeUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"'`]+/gi, raw => originUrl(raw.replace(/[),.;!?\]}]+$/, "")) || "[review website]");
}

/** The caller supplies adapter-checked metadata, never assistant narration. */
export function createBrowserRoutineCapture(receipt: unknown, scope: string, timezone: string, id = crypto.randomUUID()): BrowserRoutineCapture | null {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return null;
  const result = receipt as Record<string, unknown>;
  if (result.resultType !== "completed" || result.needsLogin || result.needsVerification || result.browserLogin || result.canContinue ||
      !["steel", "playwright"].includes(result.provider as string) || !Array.isArray(result.evidence) || !result.evidence.length || result.evidence.length > 8) return null;
  let instructions: string;
  try { instructions = readExecutionScope(scope).currentTaskInstructions.join("\n\n"); } catch { return null; }
  // Start afresh on the verified website. Query values, session paths and old
  // result identifiers are evidence of one run, not reusable navigation inputs.
  instructions = normalizeUrls(instructions);
  if (!safeText(instructions)) return null;
  const evidence = result.evidence.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const entry = value as Record<string, unknown>, url = originUrl(entry.url);
    if (!url || typeof entry.detail !== "string" || !entry.detail.trim() || entry.detail.length > 1000) return null;
    const detail = normalizeUrls(entry.detail).trim();
    return { url, detail: safeText(detail) ? detail : "The browser reported completion on this website." };
  });
  if (evidence.some(entry => !entry)) return null;
  return parseBrowserRoutineCapture({ id, provider: result.provider, instructions, timezone, websiteUrl: evidence[0]!.url, evidence });
}

/** Local review only: an empty confirmation deliberately prevents saving. */
export function browserRoutineCaptureProposal(capture: BrowserRoutineCapture, now = new Date()): RoutineProposal {
  const checked = parseBrowserRoutineCapture(capture);
  if (!checked) throw new Error("This verified task is no longer available for capture.");
  const draft = createManualRoutineDraft({ text: "", provider: checked.provider, timezone: checked.timezone, id: checked.id, now });
  return { ...draft, name: "Website routine", goal: `Repeat the reviewed website task on ${new URL(checked.websiteUrl).hostname}.`,
    instructions: checked.instructions, browser: { ...draft.browser!, binding: { websiteUrl: checked.websiteUrl,
      scope: "Perform only the reviewed routine instructions on this website. Stop when required inputs or confirmation are unavailable.",
      inputs: [], confirmation: { text: "" } } } };
}
