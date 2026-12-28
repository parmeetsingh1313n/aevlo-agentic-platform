import "server-only";
import { appendBrowserSessionNote } from "@/db/browser-session-summaries";
import { redactConversationDetails } from "./agent-memory-context";
import type { BrowserTaskResult } from "./browser-tools";

// Journal task results only. Never accept action payloads, page text, screenshots,
// profile details or the sign-in handoff as session history.
function website(value: string) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.hostname : "";
  } catch { return ""; }
}

function plainText(value: string, limit: number) {
  // Remove entire credential-bearing clauses first. Quoted or spaced secrets
  // cannot be made safe by replacing just the first token after a field name.
  const masked = value.replace(/https?:\/\/[^\s<>"']+/gi, url => website(url) || "[private link removed]");
  const clean = redactConversationDetails(masked, { omitCredentialClauses: true })
    .replace(/\p{Cc}|\s+/gu, " ").replace(/ +/g, " ").trim();
  return clean.length > limit ? clean.slice(0, limit - 1).trimEnd() + "…" : clean;
}

const outcomes = { completed: "Completed", uncertain: "Outcome unconfirmed", blocked: "Blocked", failed: "Failed" };

export function browserTaskNote(task: string, result: BrowserTaskResult) {
  const findings = result.resultType === "completed"
    ? (result.evidence ?? []).slice(0, 4).map(entry => {
      const site = website(entry.url);
      return site && site + " — " + plainText(entry.detail, 260);
    }).filter(Boolean)
    : [];
  const response = result.needsLogin ? "The site required sign-in."
    : result.needsVerification ? "The site required verification."
    : plainText(result.response, 1600);
  return [
    plainText(task, 600) + "  \n**" + outcomes[result.resultType] + "** · " + result.actions + (result.actions === 1 ? " action" : " actions"),
    response,
    [...new Set(findings)].map(finding => "- " + finding).join("\n"),
  ].filter(Boolean).join("\n\n");
}

export async function journalBrowserTask(email: string, agentId: string, sessionId: string, task: string, result: BrowserTaskResult) {
  await appendBrowserSessionNote(email, agentId, result.provider, sessionId, browserTaskNote(task, result));
}
