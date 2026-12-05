// These acknowledgements add no destination or task requirements. A match can
// resume only a recent browser task retained by the authenticated server.
const browserResumeAcknowledgements = new Set([
  "continue", "please continue", "continue please", "resume", "please resume",
  "done", "completed", "login done", "login completed", "sign in completed",
  "signed in", "logged in", "i am signed in", "i'm signed in", "i have signed in",
  "i am logged in", "i'm logged in", "i have logged in",
  "verification done", "verification completed", "verified",
  "continue my original task using the selected browser and verify the current page",
]);

export function isBrowserResumeAcknowledgement(content: string): boolean {
  if (content.length > 160) return false;
  return browserResumeAcknowledgements.has(content.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "").trim());
}
