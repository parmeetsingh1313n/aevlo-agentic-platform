/** Public routing metadata may be shown to the planner; account/token parameters may not. */
export const BROWSER_SEARCH_URL = "https://www.bing.com/search";

export function browserSearchUrl(query: string): string {
  const url = new URL(BROWSER_SEARCH_URL);
  url.searchParams.set("q", query);
  return url.href;
}

export function publicBrowserNavigationUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.port && !["80", "443"].includes(url.port)) return "";
    const parameters = [...url.searchParams];
    url.search = "";
    for (const [key, value] of parameters) {
      const name = key.toLowerCase();
      // Preserve the legacy GLA ?Login route and small, non-account page selectors.
      const route = ["login", "page", "p", "tab", "view", "section", "action", "controller", "lang", "semester", "term"].includes(name) &&
        value.length <= 80 && /^[a-z0-9_.-]*$/i.test(value);
      const search = name === "q" && (/((^|\.)google\.[a-z.]+$|^www\.bing\.com$)/i.test(url.hostname)) && url.pathname === "/search" &&
        value.length <= 500 && !/[\u0000-\u001f\u007f@]/.test(value) && !/\b(password|token|otp|captcha|secret|api[_ -]?key)\s*[:=]/i.test(value);
      if (route || search) url.searchParams.append(key, value);
    }
    // Fragments frequently carry OAuth credentials; page text still exposes visible navigation.
    url.hash = "";
    return url.href.length <= 2048 ? url.href : "";
  } catch { return ""; }
}

/** Same-document and modal links need a UI click, not a rewritten navigation URL. */
export function publicBrowserLinkUrl(raw: unknown, currentUrl: string, modalTrigger = false): string {
  if (modalTrigger || typeof raw !== "string" || raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const current = publicBrowserNavigationUrl(currentUrl);
    const destination = publicBrowserNavigationUrl(new URL(raw, currentUrl).href);
    return current && destination && destination !== current ? destination : "";
  } catch { return ""; }
}

/** Only current user instructions authorize a deterministic initial destination. */
export function suppliedBrowserNavigationUrl(instructions: readonly string[]): string {
  const found = new Set<string>();
  for (const instruction of instructions) {
    for (const match of instruction.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
      const raw = match[0].replace(/[),.;!?\]}]+$/, "");
      const url = publicBrowserNavigationUrl(raw);
      // A supplied token-bearing URL needs explicit browser review, not silent rewriting.
      if (url) {
        const supplied = new URL(raw);
        // Compare canonical query encodings without dropping any supplied data.
        // URLSearchParams serializes safe bare flags and spaces differently.
        supplied.search = supplied.searchParams.toString();
        if (url === supplied.href) found.add(url);
      }
    }
  }
  return found.size === 1 ? [...found][0] : "";
}
