/** Public routing metadata may be shown to the planner; account/token parameters may not. */
export const BROWSER_SEARCH_URL = "https://www.bing.com/search";

export function browserSearchUrl(query: string): string {
  const url = new URL(BROWSER_SEARCH_URL);
  url.searchParams.set("q", query);
  return url.href;
}

/** Use only a short phrase the user explicitly asked the browser to search for. */
export function requestedBrowserSearchQuery(instructions: readonly string[]): string {
  const instruction = [...instructions].reverse().find(value => value.trim())?.trim();
  if (!instruction || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(instruction)) return "";
  const patterns = [
    /\bsearch\s+(?:(?:the|this)\s+)?(?:web|internet)\s+for\s+/i,
    /\bsearch\s+(?:karo|kar\s+do|karna)\s+/i,
    /\bsearch\s+(?:for|this|these)\s+/i,
    /\b(?:google|bing)\s+(?:pe|par)\s+search\s+(?:karo|kar\s+do|karna)\s+/i,
    /\b(?:web|internet)\s+(?:pe|par)\s+search\s+(?:karo|kar\s+do|karna)\s+/i,
    /\b(?:look\s+up|look\s+for|find)\s+/i,
  ];
  const intents = patterns.map(pattern => pattern.exec(instruction)).filter((match): match is RegExpExecArray => match !== null)
    .sort((left, right) => left.index - right.index);
  const intent = intents[0];
  if (!intent) return "";
  const rest = instruction.slice(intent.index + intent[0].length).trim();
  const quoted = /^(?:"([^"\r\n]{3,160})"|'([^'\r\n]{3,160})'|“([^”\r\n]{3,160})”)/.exec(rest);
  const urlToken = /^https?:\/\/[^\s,;!]+/i.exec(rest)?.[0];
  const hostToken = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/i.exec(rest)?.[0];
  let query = (quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? urlToken ?? hostToken ?? rest.split(/\s+(?:and\s+(?:then\s+)?(?:open|visit|go\s+to|access|check|read|fetch|retrieve|sign\s+in)\b|then\b|phir\b|to\s+(?:open|visit|access|check|read|fetch|retrieve|get)\b)|[,;.!?\r\n]/i, 1)[0])
    .replace(/^(?:the\s+)?official\s+/i, "").replace(/^the\s+/i, "").trim();
  if (/^https?:\/\//i.test(query)) {
    try {
      const url = new URL(query);
      if (url.username || url.password || url.search || url.hash || !/\./.test(url.hostname)) return "";
      query = url.hostname;
    } catch { return ""; }
  }
  query = query.replace(/[.,;!?]+$/, "").trim();
  if (query.length < 3 || query.length > 160 || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(query) ||
    /https?:\/\//i.test(query) || /\b(?:username|user\s*id|password|passwd|passcode|otp|secret|token|api[_ -]?key)\s*[:=]/i.test(query)) return "";
  return query;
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
      // Preserve bare login-route flags and small, non-account page selectors.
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
