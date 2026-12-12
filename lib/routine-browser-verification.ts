import { publicBrowserNavigationUrl } from "./browser-navigation";
import type { ResolvedRoutineBrowserBinding } from "./routine-browser-binding";

/** A saved website binding authorizes origins, not arbitrary redirects. */
export function browserBindingAllowsUrl(binding: ResolvedRoutineBrowserBinding, raw: unknown): boolean {
  const url = publicBrowserNavigationUrl(raw);
  if (!url) return false;
  return binding.allowedOrigins.includes(new URL(url).origin);
}

function normalizedText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Check actual observed state. Planner descriptions cannot supply confirmation. */
export function verifyRoutineBrowserConfirmation(binding: ResolvedRoutineBrowserBinding,
  page: { url?: string; text?: string }): boolean {
  const url = publicBrowserNavigationUrl(page.url);
  if (!browserBindingAllowsUrl(binding, url) || typeof page.text !== "string") return false;
  // Public receipts intentionally omit query/hash data. Exact confirmation
  // compares the full canonical observed URL without exposing it to history.
  if (binding.confirmation.url && new URL(page.url!).href !== binding.confirmation.url) return false;
  const text = normalizedText(binding.confirmation.text);
  return Boolean(text) && normalizedText(page.text).includes(text);
}
