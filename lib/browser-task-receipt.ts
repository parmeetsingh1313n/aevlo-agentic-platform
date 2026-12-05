import { z } from "zod";
import { AgentChatError } from "./agent-chat-validation";
import { MAX_ASSISTANT_MESSAGE_LENGTH } from "./agent-preview";
import { randomUUID } from "node:crypto";
import { browserLoginChallengeSchema } from "./browser-login-types";
import type { AgentInteraction } from "./agent-interaction";
import { publicBrowserNavigationUrl } from "./browser-navigation";

export const browserToolNames = new Set(["browser_task", "local_browser_task", "cloud_browser_task"]);
const sourceUrl = z.string().url().max(2048).refine((value) => {
  return publicBrowserNavigationUrl(value) === value;
});
const receiptSchema = z.object({
  provider: z.enum(["playwright", "browserbase"]),
  resultType: z.enum(["completed", "blocked", "failed", "uncertain"]),
  response: z.string().trim().min(1).max(6000),
  actions: z.number().int().min(0).max(28),
  needsLogin: z.boolean().optional(), needsVerification: z.boolean().optional(),
  browserLogin: browserLoginChallengeSchema.optional(),
  websiteChoices: z.object({ response: z.string().trim().min(1).max(300), options: z.array(z.object({
    url: sourceUrl, label: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(160),
  }).strict()).min(2).max(5) }).strict().optional(),
  canContinue: z.boolean().optional(),
  evidence: z.array(z.object({ url: sourceUrl, detail: z.string().trim().min(1).max(1000) }).strict()).min(1).max(8).optional(),
}).strict().refine((value) => value.resultType === "completed"
  ? Boolean(value.evidence?.length) && !value.needsLogin && !value.needsVerification
  : !(value.needsLogin || value.needsVerification) || value.resultType === "blocked")
  .refine((value) => !value.browserLogin || value.resultType === "blocked" && value.needsLogin === true &&
    !value.needsVerification && value.browserLogin.provider === value.provider && !value.websiteChoices)
  .refine((value) => !value.websiteChoices || value.resultType === "blocked" && !value.needsLogin && !value.needsVerification &&
    new Set(value.websiteChoices.options.map(option => option.url)).size === value.websiteChoices.options.length)
  .refine((value) => !value.canContinue || value.resultType === "blocked" || value.resultType === "failed");
export type BrowserTaskReceipt = z.infer<typeof receiptSchema>;

/** Only validated browser adapter metadata may become display controls. */
export function checkedBrowserTaskReceipt(raw: unknown, name: string): BrowserTaskReceipt {
  const invalid = () => new AgentChatError("The browser returned an unconfirmed result. Check its page before repeating the task.", 502, false);
  if (typeof raw !== "string" || raw.length > 32_000) throw invalid();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success || name === "local_browser_task" && parsed.data.provider !== "playwright" ||
    name === "cloud_browser_task" && parsed.data.provider !== "browserbase") throw invalid();
  return parsed.data;
}

export function browserReceiptText(receipt: BrowserTaskReceipt): string {
  let response = receipt.response;
  for (const source of receipt.evidence ?? []) {
    const line = `\n\n${source.detail}\n${source.url}`;
    if (response.length + line.length > MAX_ASSISTANT_MESSAGE_LENGTH) break;
    response += line;
  }
  // Answers contain the selected label; preserve its exact destination in the
  // saved assistant text so a later continuation can identify the chosen URL.
  for (const [index, option] of (receipt.websiteChoices?.options ?? []).entries()) {
    const line = `\n\nWebsite ${index + 1}: ${option.label}\n${option.url}`;
    if (response.length + line.length > MAX_ASSISTANT_MESSAGE_LENGTH) break;
    response += line;
  }
  return response;
}

export function browserReceiptInteraction(receipt: BrowserTaskReceipt): AgentInteraction | undefined {
  if (!receipt.websiteChoices) return undefined;
  return { id: randomUUID(), questions: [{ id: "browser_website", prompt: receipt.websiteChoices.response, mode: "single",
    options: receipt.websiteChoices.options.map((option, index) => ({ id: `website_${index + 1}`,
      label: `${index + 1}. ${option.label}`.slice(0, 80), description: `${new URL(option.url).hostname}: ${option.description}`.slice(0, 200) })),
  }] };
}
