import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { memoryMatchTerms, memoryWords } from "./memory-match-terms";

// A profile contains term fingerprints, never a second copy of deleted
// sentences. Salting separates agents. This is matching, not encryption.
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const exclusionSchema = z.strictObject({
  salt: z.uuid(),
  rules: z.array(z.array(fingerprint).min(1).max(140)).max(600),
});
type Exclusions = z.infer<typeof exclusionSchema>;
type Profile = { exclusions?: Exclusions };

const hash = (salt: string, term: string) => createHash("sha256").update(salt + "\n" + term).digest("hex");

export function extendExclusions(profile: Profile, phrases: string[]) {
  const salt = profile.exclusions?.salt ?? randomUUID();
  const rules = [...(profile.exclusions?.rules ?? [])];
  const seen = new Set(rules.map(rule => rule.join(",")));
  for (const phrase of phrases) {
    const rule = memoryMatchTerms(phrase).map(token => hash(salt, token)).sort();
    const signature = rule.join(",");
    if (!rule.length || seen.has(signature)) continue;
    seen.add(signature);
    rules.push(rule);
  }
  return exclusionSchema.safeParse({ salt, rules });
}

/** Build once per request. Check each sentence independently so removing a
 * preference from a long recap doesn't also discard unrelated decisions. */
export function memoryFilter(profile?: Profile | null) {
  const exclusions = profile?.exclusions;
  if (!exclusions?.rules.length) return undefined;
  const index = new Map<string, number[]>();
  exclusions.rules.forEach((rule, i) => {
    for (const token of rule) {
      const list = index.get(token) ?? [];
      list.push(i);
      index.set(token, list);
    }
  });
  const cache = new Map<string, number[]>();
  const matches = (value: string) => {
    const counts = new Map<number, number>();
    for (const word of new Set(memoryWords(value))) {
      let rules = cache.get(word);
      if (!rules) {
        rules = index.get(hash(exclusions.salt, word)) ?? [];
        if (cache.size < 8192) cache.set(word, rules);
      }
      for (const i of rules) {
        const count = 1 + (counts.get(i) ?? 0);
        if (count === exclusions.rules[i].length) return true;
        counts.set(i, count);
      }
    }
    return false;
  };
  const clean = (value: string) => {
    if (!value || !matches(value)) return value;
    const retained = value.split(/(?<=\n)|(?<=[.!?।。！？])(?=\s)/u).filter(part => !matches(part)).join("").trim();
    // A phrase may itself span sentences or lines.
    return retained && !matches(retained) ? retained : "";
  };
  return { matches, clean };
}

export type MemoryFilter = ReturnType<typeof memoryFilter>;
