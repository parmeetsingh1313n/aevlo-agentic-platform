export type BrowserCloseRequest = { provider?: "playwright" | "steel" };

// Match the entire instruction: extra clauses must go through normal planning.
const CLOSE_REQUEST = /^(?:please,? )?(?:(?:can|could|would) you (?:please )?)?(?:stop|close|shut down|end|release) (?:(?:the|my|this) )?(?:(?:selected|current) )?(?:(cloud(?: steel)?|steel|local(?: playwright)?|playwright) )?(?:browser(?: session)?|session)(?: (?:now|immediately|right now))?(?:,? please)?[.!?]*$/i;

/** Recognize an immediate browser-session close without selecting a fallback provider. */
export function explicitBrowserCloseRequest(text: string): BrowserCloseRequest | null {
  if (typeof text !== "string" || text.length > 300 || /[\u0000-\u001f\u007f]/.test(text)) return null;
  const match = CLOSE_REQUEST.exec(text.trim().replace(/\s+/g, " "));
  if (!match) return null;
  const provider = match[1]?.toLowerCase();
  if (!provider) return {};
  return { provider: provider === "steel" || provider.startsWith("cloud") ? "steel" : "playwright" };
}

export type BrowserCloseFollowup = BrowserCloseRequest & { remainingTask: string };

function reportDeliveryRequest(text: string): boolean {
  const request = text.replace(/[.!?]+$/, "").trim();
  // This shortcut separates one existing-report delivery, not a general plan.
  if (/\b(?:and|then|or|but|close|stop|end|release|shut down|open|delete|create|schedule|fetch|check)\b|[;!?]|\.\s/i.test(request)) return false;
  return /^(?:please,? )?(?:(?:can|could|would) you (?:please )?)?(?:send|email|forward|deliver|share) .+/i.test(request) &&
    /\b(?:report|attendance|summary|results?)\b/i.test(request) &&
    /\b(?:to|through|via|using|with) \S/i.test(request) &&
    /\b(?:email|e-mail|gmail|outlook|slack|teams|mentor)\b|[^\s@]+@[^\s@]+\.[^\s@]+/i.test(request);
}

/** Recognize one immediate close plus a separate report-delivery task for the coordinator. */
export function explicitBrowserCloseFollowup(text: string): BrowserCloseFollowup | null {
  if (typeof text !== "string" || text.length > 1500 || /[\u0000-\u001f\u007f"`\u201c\u201d{}<>]/.test(text) ||
    /(?:^|\s)['\u2018]|['\u2019](?:$|\s)/.test(text)) return null;
  const request = text.trim().replace(/\s+/g, " ");
  if (/\b(?:do not|don't|dont|never|avoid|instead of|rather than|if|unless|when|after|before|later|tomorrow|eventually|maybe|perhaps)\b/i.test(request)) return null;

  // The user's colloquial "stop that" is resolved only with an explicit
  // browser object in this same anchored clause; bare pronouns cannot close.
  const unnecessary = /^(.+?) no need (?:of|for) (?:(?:the|my|this) )?((?:(?:selected|current) )?(?:(?:cloud(?: steel)?|steel|local(?: playwright)?|playwright) )?browser(?: session)?),? (?:stop|close) (?:that|it)(?: (?:now|immediately|right now))?[.!?]*$/i.exec(request);
  if (unnecessary && reportDeliveryRequest(unnecessary[1])) {
    const close = explicitBrowserCloseRequest(`Close ${unnecessary[2]}`);
    if (close) return { ...close, remainingTask: unnecessary[1] };
  }

  const separators = / (?:and(?: then)?|then) |, (?:then )?|; ?|\. /gi;
  for (const separator of request.matchAll(separators)) {
    const before = request.slice(0, separator.index).trim();
    const after = request.slice(separator.index + separator[0].length).trim();
    const beforeClose = explicitBrowserCloseRequest(before);
    if (beforeClose && reportDeliveryRequest(after)) return { ...beforeClose, remainingTask: after };
    const afterClose = explicitBrowserCloseRequest(after);
    if (afterClose && reportDeliveryRequest(before)) return { ...afterClose, remainingTask: before };
  }
  return null;
}
