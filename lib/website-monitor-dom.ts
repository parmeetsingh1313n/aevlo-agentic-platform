import type { MonitorConfig } from "./website-monitor";

/** A monitor has no browser-action interface. Only reviewed document reads are allowed. */
export function monitorRequestAllowed(request: { method: string; url: string; resourceType: string }, config: MonitorConfig): boolean {
  if (!["GET", "HEAD"].includes(request.method)) return false;
  try {
    const url = new URL(request.url), target = new URL(config.targetUrl);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash ||
      url.port && !["80", "443"].includes(url.port) || host === "localhost" || !host.includes(".") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
      host.includes(":") || /\.(localhost|local|internal)$/.test(host) ||
      [...url.searchParams.keys()].some(key => /token|secret|password|credential|session|api.?key|auth|otp|captcha/i.test(key))) return false;
    if (["document", "fetch", "xhr", "eventsource", "other"].includes(request.resourceType)) {
      let path = url.pathname;
      for (let pass = 0; pass < 3; pass++) path = decodeURIComponent(path);
      if (/(?:^|[/_.-])(?:logout|signout|delete|remove|destroy|submit|update|save|insert|create|cancel|purchase|checkout|payment|send|reset|revoke|unsubscribe|confirm)(?:$|[/_.-])/i.test(path)) return false;
      const approved = new Set([...target.searchParams.keys()]);
      const readFilters = new Set(["page", "p", "tab", "view", "section", "lang", "semester", "term", "status", "category", "q", "query", "search", "filter", "sort", "order", "limit", "offset", "id", "start", "end", "date", "since", "until"]);
      for (const [key, value] of url.searchParams) {
        if (!approved.has(key) && !readFilters.has(key.toLowerCase())) return false;
        if (/^(action|operation|method)$/i.test(key) && !/^(view|list|read|get|search)$/i.test(value) || /\b(mutation|delete|remove|submit|update|revoke|logout)\b/i.test(value)) return false;
      }
      // Dynamic requests need a recognizable read endpoint or the reviewed page.
      if (request.resourceType !== "document" && url.pathname !== target.pathname &&
        !/(?:^|[/_.-])(?:get|list|read|fetch|search|query|data|products|prices|items|records|status|attendance|results|notices|assignments|invoices|jobs|inventory|orders|reports)(?:$|[/_.-])/i.test(path)) return false;
    }
    if (request.resourceType === "document") return url.href === target.href;
    if (["fetch", "xhr", "eventsource", "other"].includes(request.resourceType)) return url.origin === target.origin;
    return ["image", "stylesheet", "font", "script", "media", "manifest"].includes(request.resourceType);
  } catch { return false; }
}

/** Self-contained fixed application code, serialized by Playwright into the document. */
export function extractMonitorDom(body: HTMLElement, config: MonitorConfig) {
  const document = body.ownerDocument;
  const text = (body.innerText ?? body.textContent ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  const clean = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
  const authenticationVerified = !config.extraction.authenticationText || text.includes(clean(config.extraction.authenticationText));
  const result = { url: document.URL, observedAt: new Date().toISOString(), complete: false, authenticationVerified,
    emptyConfirmed: false, records: [] as { id: string; values: Record<string, string> }[] };
  try {
    const root = document.querySelector(config.extraction.rootSelector);
    if (!root || !authenticationVerified) return result;
    const rows = config.extraction.recordSelector ? [...root.querySelectorAll(config.extraction.recordSelector)] : [root];
    if (rows.length > config.limits.maxRecords) return result;
    if (!rows.length) {
      result.emptyConfirmed = Boolean(config.extraction.emptyText && clean(root.textContent ?? "").includes(clean(config.extraction.emptyText)));
      result.complete = result.emptyConfirmed;
      return result;
    }
    const seen = new Set<string>();
    for (const row of rows) {
      const values: Record<string, string> = {};
      for (const field of config.extraction.fields) {
        const element = field.selector === ":scope" ? row : row.querySelector(field.selector);
        if (!element || element.matches("input, textarea, select, [contenteditable]:not([contenteditable='false'])") ||
          element.querySelector?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return result;
        const raw = field.attribute && field.attribute !== "text" ? element.getAttribute(field.attribute) : element.textContent;
        if (raw === null || raw === undefined || raw.length > 4000) return result;
        values[field.name] = clean(raw);
        if (!values[field.name]) return result;
      }
      const id = values[config.extraction.identityField];
      if (!id || seen.has(id)) return result;
      seen.add(id); result.records.push({ id, values });
    }
    result.complete = true;
    return result;
  } catch { return result; }
}
