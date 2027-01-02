import { z } from "zod";
import { browserProviderSchema } from "./browser-types";

/** A bounded post-submission observation, never proof of a live page or sign-in. */
export const browserLoginPageSchema = z.object({
  url: z.string().url().max(2048).refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
  }),
  title: z.string().max(300),
  text: z.string().max(2000),
  observedAt: z.string().datetime(),
}).strict();
export type BrowserLoginPage = z.infer<typeof browserLoginPageSchema>;
export function parseBrowserLoginPage(raw: unknown): BrowserLoginPage | null {
  const result = browserLoginPageSchema.safeParse(raw);
  return result.success ? result.data : null;
}

/** Display metadata only. Credentials never belong in a chat reply or history. */
const loginFields = {
  id: z.string().uuid(),
  sessionId: z.string().min(1).max(200).regex(/^[A-Za-z0-9._-]+$/).optional(),
  origin: z.string().url().max(2048).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && value === url.origin && !url.username && !url.password;
  }),
  siteLabel: z.string().trim().min(1).max(160),
  savedLogin: z.literal(true).optional(),
  captcha: z.object({ kind: z.literal("image") }).strict().optional(),
};
export const browserLoginChallengeSchema = z.object({ ...loginFields, provider: browserProviderSchema }).strict();
const retiredBrowserLoginChallengeSchema = z.object({ ...loginFields, provider: z.enum(["firecrawl", "browserbase"]), retired: z.literal(true).optional() }).strict();
export type BrowserLoginChallenge = z.infer<typeof browserLoginChallengeSchema> & { retired?: never };
export type HistoricalBrowserLoginChallenge = BrowserLoginChallenge | (Omit<z.infer<typeof retiredBrowserLoginChallengeSchema>, "retired"> & { retired: true });

export function parseBrowserLoginChallenge(raw: unknown): BrowserLoginChallenge | null {
  const result = browserLoginChallengeSchema.safeParse(raw);
  return result.success ? result.data : null;
}
export function parseHistoricalBrowserLoginChallenge(raw: unknown): HistoricalBrowserLoginChallenge | null {
  const current = parseBrowserLoginChallenge(raw);
  if (current) return current;
  const legacy = retiredBrowserLoginChallengeSchema.safeParse(raw);
  return legacy.success ? { ...legacy.data, retired: true } : null;
}
