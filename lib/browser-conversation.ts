import type { PreviewMessage } from "./agent-preview";
import type { BrowserSession, BrowserTarget } from "./browser-types";
import type { BrowserSessionSummary } from "./browser-session-summary";

export function sameBrowser(target: BrowserTarget | undefined, session: Pick<BrowserSession, "provider" | "sessionId">) {
  return Boolean(target && target.provider === session.provider && target.sessionId === session.sessionId);
}

/** Keep the launch request and its answers together with the commands sent
 * from this particular live view. Routine reports and other sessions stay out. */
export function liveBrowserMessages(messages: PreviewMessage[], session: BrowserSession, observedTurnId?: number) {
  const start = session.startedAt ? Date.parse(session.startedAt) : NaN;
  const real = messages.filter(message => !message.example && !message.source);
  const thread: PreviewMessage[] = [];
  for (const [index, message] of real.entries()) {
    if (message.role !== "user") continue;
    const reply = real[index + 1]?.role === "assistant" ? real[index + 1] : undefined;
    const task = message.executionContext;
    const login = reply?.browserLogin;
    if (message.browserTarget) {
      if (!sameBrowser(message.browserTarget, session)) continue;
    } else if (login?.sessionId) {
      if (login.provider !== session.provider || login.sessionId !== session.sessionId) continue;
    } else {
      if (task?.workflow === "tools" || task?.connectedTools || task?.methodPending) continue;
      const provider = reply?.routineCapture?.provider ?? login?.provider ?? task?.mode;
      if (provider && provider !== "automatic" && provider !== session.provider) continue;
      // The launch can predate the session. Its answer must still overlap it.
      // A remembered preference alone doesn't associate later chat with a window.
      const requested = Date.parse(message.createdAt ?? "");
      const answered = Date.parse(reply?.createdAt ?? "");
      const launch = requested <= start && answered >= start;
      if (message.id !== observedTurnId && !(launch || requested >= start && provider === session.provider)) continue;
    }
    if (message.automatic && !message.browserTarget) {
      const original = real.slice(0, index).findLast(item => item.role === "user" && !item.automatic && !item.browserTarget);
      if (original && !thread.includes(original)) thread.push(original);
    }
    thread.push(message);
    if (reply) thread.push(reply);
  }
  return thread;
}

/** A closed browser gets one entry in the transcript. Keep the raw commands
 * expandable, and leave actionable replies (e.g. routine proposals) accessible. */
export function browserTimeline(messages: PreviewMessage[], summaries: BrowserSessionSummary[]) {
  const cards = new Map<number, { summary: BrowserSessionSummary; turns: PreviewMessage[] }[]>();
  const folded = new Set<number>();
  for (const summary of summaries) {
    const turns: PreviewMessage[] = [];
    let inThread = false;
    let position = 0;
    for (const [index, message] of messages.entries()) {
      if (message.createdAt && Date.parse(message.createdAt) <= Date.parse(summary.closedAt)) position = index + 1;
      if (message.source || message.example) continue;
      if (message.role === "user") inThread = sameBrowser(message.browserTarget, summary);
      if (!inThread) continue;
      position = index + 1;
      turns.push(message);
      if (!message.routine && !message.suggestedTools && !message.executionChoice && !message.routineCapture && !message.interaction)
        folded.add(message.id);
      else {
        const instruction = turns.at(-2);
        if (instruction) folded.delete(instruction.id);
      }
    }
    const here = cards.get(position) ?? [];
    here.unshift({ summary, turns: turns.filter(turn => folded.has(turn.id)) });
    cards.set(position, here);
  }
  return { cards, folded };
}
