import { z } from "zod";
import { browserProviderSchema } from "./browser-types";

/** Display metadata only. Credentials never belong in a chat reply or history. */
export const browserLoginChallengeSchema = z.object({
  id: z.string().uuid(),
  provider: browserProviderSchema,
  origin: z.string().url().max(2048).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && value === url.origin && !url.username && !url.password;
  }),
  siteLabel: z.string().trim().min(1).max(160),
  captcha: z.object({ kind: z.literal("image") }).strict().optional(),
}).strict();
export type BrowserLoginChallenge = z.infer<typeof browserLoginChallengeSchema>;

export function parseBrowserLoginChallenge(raw: unknown): BrowserLoginChallenge | null {
  const result = browserLoginChallengeSchema.safeParse(raw);
  return result.success ? result.data : null;
}
