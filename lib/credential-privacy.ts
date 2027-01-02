// Detection is broader than autofill. Only a single complete, labelled pair
// can be used for sign-in. Other formats need the secure form.
const account = /user[ _-]?name|(?:user(?:name)?|student|login|email|account)[ _-]?id|(?:roll|registration|enrollment)[ _-]?(?:no|number)/;
const password = /pass[ _-]?(?:code|phrase|word)|passwd|pwd/;
const otherSecret = /one[- ]time (?:password|code)|otp|verification code|captcha(?: (?:answer|text|code))?|secret|(?:access|refresh|id)[ _-]?token|api[ _-]?key|authorization|credentials?|login(?: credentials| details)?/;
const delimiter = /["'.]?\s*(?::|=|--|\b(?:is|are|hai|hain)\b(?!\s+(?:required|needed|necessary|optional|missing)\b)\s*[:=]?)\s*/;
const assignment = new RegExp("\\b(?:" + [account, password, otherSecret, /pass|pin|token/].map(re => re.source).join("|") + ")\\b" + delimiter.source, "i");
const pairLabel = new RegExp(
  "(?<![\\w@./-])(?:my |mer[ai] )?(?:(" + account.source + "|user|id|email)|(" + password.source + "|pass))\\b(?:" + delimiter.source + "|\\.?\\s+)", "gi",
);
const passwordWord = new RegExp("\\b(?:" + password.source + "|otp)\\b", "i");
const genericPair = /\b(?:user|id|email)(?:\s*[:=]\s*|\s+(?:(?:is|hai)\s+)?)\S+\s+(?:(?:and|aur)\s+)?pass\s+\S+|\bpass\s+\S+\s+(?:(?:and|aur)\s+)?(?:user|id|email)\b/i;
const unlabelledSecret = /\b(?:sk-|ghp_|xox[baprs]-|eyJ)[\w.-]{12,}|\bBearer\s+[\w.~+/-]+=*|\b(?:otp|pin|verification code)\s+\d{3,}\b|\bhere are my credentials\b/i;
const urlPattern = /\bhttps?:\/\/[^\s"'<>]+/gi;

export type SafeCredentialMessage =
  | { safe: true; text: string; redacted: boolean; credentials?: BrowserCredentialPrefill }
  | { safe: false; reason: string };

export type BrowserCredentialPrefill = { username?: string; password?: string; origin: string; rememberLogin?: boolean };

function privateUrl(text: string) {
  if (/\/\/[^\s/?#]+@/.test(text)) return true;
  for (const [raw] of text.matchAll(urlPattern)) {
    try {
      const url = new URL(raw);
      if (url.username || url.password || /(?:^|[#?&])(?:user(?:name)?|email|passwd|password|secret|(?:access_|refresh_|id_)?token|api_?key|authorization|session(?:_?id)?|otp)=/i.test(
        decodeURIComponent(url.search + url.hash),
      )) return true;
    } catch { return true; }
  }
  return false;
}

/** Remove authentication data from URL userinfo, query strings and fragments. */
export function redactPrivateUrlSecrets(text: string): string {
  return text.replace(urlPattern, raw => {
    const trailing = raw.match(/[.,;)]*$/)?.[0] ?? "";
    const candidate = trailing ? raw.slice(0, -trailing.length) : raw;
    try {
      const url = new URL(candidate);
      let changed = false;
      if (url.username || url.password) {
        url.username = "";
        url.password = "";
        changed = true;
      }
      const sensitive = /(?:password|passwd|secret|token|(?:access|refresh|id)[_-]?token|api[_-]?key|authorization|auth|session(?:[_-]?id)?|otp|captcha|verification[_-]?code)/i;
      for (const key of [...url.searchParams.keys()]) {
        if (sensitive.test(key)) { url.searchParams.delete(key); changed = true; }
      }
      if (sensitive.test(url.hash)) { url.hash = ""; changed = true; }
      return changed ? url.toString() + trailing : raw;
    } catch { return raw; }
  });
}

function singleOrigin(task: string) {
  const urls = [...task.matchAll(urlPattern)];
  if (urls.length !== 1) return "";
  try {
    const url = new URL(urls[0][0].replace(/[.,;)]+$/, ""));
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : "";
  } catch { return ""; }
}

function readValue(value: string): string | undefined {
  // Never guess which words belong to a password. Quotes allow spaces.
  const match = /^(?:"([^"]+)"|'([^']+)'|([^\s"']+))$/.exec(value.trim());
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

export function extractCredentialTask(text: string): { task: string; credentials: BrowserCredentialPrefill } | undefined {
  const safeText = redactPrivateUrlSecrets(text);
  if (!containsCredentialAssignment(safeText) || privateUrl(safeText)) return;
  const labels = [...safeText.matchAll(pairLabel)];
  if (labels.length !== 2) return;
  const [first, second] = labels;
  if (Boolean(first[1]) === Boolean(second[1])) return;
  const task = safeText.slice(0, first.index).trim()
    .replace(/\b(?:(?:here are )?my |mer[ae] )?(?:login(?: credentials| details)?|credentials)\s*(?:(?:are|hain)\s*)?[:=]$/i, "").trimEnd();
  if (containsCredentialAssignment(task) || task.includes("@")) return;
  const between = safeText.slice(first.index + first[0].length, second.index).trimEnd();
  const left = readValue(between.replace(/[,;]?\s+(?:and|aur)$|[,;]$/i, ""));
  const right = readValue(safeText.slice(second.index + second[0].length));
  const [username, password] = first[1] ? [left, right] : [right, left];
  if (!username?.trim() || !password || username.length > 512 || password.length > 1024 ||
    /[\u0000-\u001f\u007f]/.test(username + password) || task.includes(username) || task.includes(password)) return;
  return { task, credentials: { username, password, origin: singleOrigin(task) } };
}

/** Credentials-only replies may satisfy an existing secure card without a model turn. */
export function extractBrowserCredentials(text: string): BrowserCredentialPrefill | undefined {
  return extractCredentialTask(text)?.credentials;
}

export function prepareCredentialSafeMessage(text: string): SafeCredentialMessage {
  const safeText = redactPrivateUrlSecrets(text);
  const privateUrlWasRedacted = safeText !== text;
  if (!containsCredentialAssignment(safeText)) return { safe: true, text: safeText, redacted: privateUrlWasRedacted };
  const pair = extractCredentialTask(safeText);
  if (!pair || !/[\p{L}\p{N}]/u.test(pair.task)) return {
    safe: false,
    reason: "Sign-in details were not sent. Use the secure sign-in form or put the task first, then username: and password: at the end.",
  };
  return {
    safe: true,
    text: pair.task + "\n\n[Sign-in details removed. Use the secure browser sign-in card if needed, then continue the requested task.]",
    redacted: true, credentials: pair.credentials,
  };
}

export function containsCredentialAssignment(text: string): boolean {
  if (assignment.test(text) || unlabelledSecret.test(text) || privateUrl(text) || genericPair.test(text)) return true;
  if (passwordWord.test(text) && [...text.matchAll(pairLabel)].some(label => label[1])) return true;
  return /\b(?:user[ -]?name|(?:user|student|login) id|password|passwd|passcode|pwd)\s+(?!(?:reset|manager|request|policy|field|form|change|recovery|screen|or|and|required|needed|is required|is needed)\b)\S+/i.test(text);
}

const SIGN_IN_NOTE_PREFIX = "[Secure sign-in note]\n";

export function routineSignInNote(instructions: string): string {
  const index = instructions.lastIndexOf(SIGN_IN_NOTE_PREFIX);
  return index === -1 ? "" : instructions.slice(index + SIGN_IN_NOTE_PREFIX.length).trim();
}

export function withRoutineSignInNote(instructions: string, note: string): string {
  const index = instructions.lastIndexOf(SIGN_IN_NOTE_PREFIX);
  const task = (index === -1 ? instructions : instructions.slice(0, index)).trimEnd();
  const value = note.trim();
  return value ? `${task}\n\n${SIGN_IN_NOTE_PREFIX}${value}` : task;
}
