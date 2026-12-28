import type { ExecutionMode } from "./agent-execution-choice";

function routineRequestText(text: string): string {
  return text.toLowerCase().replace(/```[\s\S]*?```|`[^`]*`|"[^"\n]*"|'[^'\n]*'/g, " ")
    .replace(/\b(?:do not|don't|never|avoid)\s+(?:create|make|draft|prepare|add|build|plan|schedule|set up|configure|recommend|suggest|propose|show|display|present|open)\b[^.!?\n]*/g, " ").trim();
}

const clock = /\bat\s+(?:(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*[ap]\.?m\b\.?|(?:[01]?\d|2[0-3]):[0-5]\d\b|(?:noon|midnight)\b)/;
const recurring = /\b(?:(?:every|each)\s+(?:day|morning|evening|night|weekday|weekend|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|monthly|(?:on )?(?:weekdays|weekends|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays))\b/;
const timing = `(?:${recurring.source}(?:\\s+${clock.source})?|(?:(?:today|tomorrow)\\s+)?${clock.source})`;
const leadingTiming = new RegExp(`^${timing},?\\s+`);
const scheduledCalendarCheck = new RegExp(`^(?:check|summarize) (?:my |the )?calendar ${timing}[.!?]*$`);

/** Distinguish a time to carry out work from dates that are inputs to it. */
function timedWorkRequest(request: string): boolean {
  // A trailing "don't run it now" reinforces the future timing. Keep the
  // original instruction for the planner and leave all other negations intact.
  request = request.replace(/\s+(?:please )?(?:do not|don['’]t) (?:run|execute|do|start) (?:it |this |that )?(?:now|immediately)[.!]*$/, "");
  if (/\b(?:now|immediately|already|did|was|yesterday|say|saying|quote|do not|don't|never|avoid)\b/.test(request)) return false;
  const command = request.replace(/^(?:(?:please|can you|could you|would you|i want you to|i need you to)\s+)*/, "")
    .replace(/^(?:use|using|with|via)\s+(?:the\s+)?(?:(?:cloud\s+)?steel|(?:local\s+)?playwright|cloud browser|local browser)(?: browser)?(?:\s+to|,)?\s+/, "");
  const afterTiming = command.replace(leadingTiming, "");
  const refersToTask = /^(?:do|run|repeat|execute|perform)\s+(?:this|that|it)\b/;
  if (afterTiming !== command && refersToTask.test(afterTiming)) return true;
  // "Every weekday, summarize my calendar" schedules the work. "Check my
  // calendar for a meeting at noon" gives a search criterion instead.
  if (scheduledCalendarCheck.test(command) ||
    afterTiming !== command && /^(?:check|summarize) (?:my |the )?calendar[.!?]*$/.test(afterTiming)) return true;
  if (/\b(?:book|booking|reservation|appointment|meeting|calendar|flight|train)\b/.test(command) &&
    !/^(?:every|each|daily|weekly|monthly|on weekdays|on weekends)\b/.test(command)) return false;
  if (refersToTask.test(command))
    return clock.test(command) || recurring.test(command) || /\b(?:tomorrow|at\s+\d{1,2}|in\s+\d+\s+(?:minutes?|hours?|days?))\b/.test(command);
  if (!clock.test(request) && !recurring.test(request)) return false;
  if (!/\b(?:send|email|post|open|visit|check|fetch|monitor|download|summarize|remind|notify)\b/.test(command)) return false;
  return /^(?:today|tomorrow|at|every|each|daily|weekly|monthly|on weekdays|on weekends)\b/.test(command) ||
    /^(?:send|email|post|open|visit|check|fetch|monitor|download|summarize|remind|notify)\b/.test(command) &&
    (clock.test(command) || /\b(?:every|each)\b/.test(command) || /\b(?:daily|weekly|monthly|weekdays|weekends)[.!?]*$/.test(command));
}

export function isTimeCorrection(text: string): boolean {
  // Normalize only the recognition copy. The model still receives the exact
  // zone and recurrence, including any ambiguous abbreviations to clarify.
  const value = text.toLowerCase().replace(/[.!]$/, "")
    .replace(/\s+(?:local time|utc|gmt|[ecmp][ds]t|ist|bst|cet|cest|a[ewc][ds]t|[a-z]+(?:\/[a-z_+-]+){1,2})$/, "")
    .replace(recurring, "daily");
  return /^(?:(?:today|tomorrow|daily|at)\s+)*(?:[0-2]?\d(?::[0-5]\d)?\s*(?:[ap]\.?m\.?)?|midnight|noon)(?:\s+(?:today|tomorrow|daily))?$/.test(value);
}

/** Follow guided answers and time-only corrections back to their unsaved draft. */
export function routinePlanningAnswerStart(messages: readonly { role: string; content: string }[]): number | undefined {
  for (let index = messages.length - 1; index >= 2; index -= 2) {
    const answer = messages[index], prompt = messages[index - 1], prior = messages[index - 2];
    if (answer.role !== "user" || prompt.role !== "assistant" || prior.role !== "user") return;
    const text = answer.content.trim().replace(/^(?:actually,?\s+)?(?:make it |change (?:it|the time) to )?/i, "")
      .replace(/\s+instead[.!]?$/i, "");
    if (!text.startsWith("Answers to your questions:\n\n") && !isTimeCorrection(text)) return;
    if (explicitRoutinePlanningRequest(prior.content) || prompt.content.includes("Routine draft (not saved or scheduled):")) return index - 2;
  }
}

export function isRoutinePlanningAnswer(messages: readonly { role: string; content: string }[]): boolean {
  return routinePlanningAnswerStart(messages) !== undefined;
}

/** Planning a future workflow does not authorize running its website or tools now. */
export function explicitRoutinePlanningRequest(text: string): boolean {
  const request = routineRequestText(text);
  if (/\b(?:explain|describe|tell me how|how (?:do|does|would|can|to)|what (?:is|does|if)|difference between)\b/.test(request)) return false;
  if (/\b(?:run|execute|start|resume|cancel|delete|remove|stop|pause|disable)\s+(?:(?:my|the|this|that|a|saved)\s+)*(?:routine|rotuine|schedule)\b/.test(request)) return false;
  return /\b(?:create|make|draft|prepare|add|build|plan|set up|setup|configure|schedule|recommend|suggest|propose)\s+(?:(?:a|an|the|one|new|my|browser|scheduled|editable|customizable|customisable|one[- ]time|daily|weekly)\s+){0,8}(?:routine|rotuine|automation)\b/.test(request) ||
    /\b(?:show|display|present|open)\s+(?:(?:a|an|the|one|new|my|this|that|browser|scheduled|editable|customizable|customisable|one[- ]time)\s+){0,8}(?:routine|rotuine)\s+(?:card|draft|proposal|composer|form)\b/.test(request) ||
    /\bmake\s+(?:this|that|it)\s+(?:a\s+)?(?:routine|rotuine)\b/.test(request) ||
    /\b(?:turn|convert)\s+(?:this|that|it)(?:\s+(?:browser\s+)?(?:task|workflow|work))?\s+into\s+(?:a\s+)?(?:routine|rotuine)\b/.test(request) ||
    /^(?:(?:please|can you|could you|would you|help me|i want(?: you)? to|i would like(?: you)? to)\s+)*schedule\b/.test(request) ||
    timedWorkRequest(request);
}

/** Only exact answers to a live, server-owned method card can pick a browser. */
export function methodCardAnswer(text: string): ExecutionMode | "help" | undefined {
  const value = text.trim().toLowerCase().replace(/\s+/g, " ");
  const request = value.replace(/^please /, "").replace(/(?:,? please)?[.!]*$/, "");
  if (/^choose (?:for me|automatically)$/.test(request)) return "automatic";
  if (/^choose (?:for me|automatically)\?+$/.test(request)) return "help";
  const answer = request.replace(/^(?:use |pick |choose |go with |i choose |i prefer )?(?:the )?/, "");
  if (/^(?:local(?: playwright)?|playwright)(?: browser)?$/.test(answer)) return "playwright";
  if (/^(?:cloud(?: steel)?|steel)(?: browser)?$/.test(answer)) return "steel";
  if (/^(?:automatic|auto|act automatically|you (?:decide|choose|pick))$/.test(answer)) return "automatic";
  const comparison = request.replace(/^(?:should i (?:use|choose|pick)|(?:(?:can|could|would) you )?(?:please )?explain|what are) /, "");
  if (/^(?:local playwright|cloud steel|playwright|steel)(?: browser)?\?+$/.test(answer) ||
    /^(?:what(?:'s| is)|explain) (?:local playwright|cloud steel|playwright|steel)(?: browser)?\?*$/.test(answer) ||
    /^is (?:local playwright|cloud steel|playwright|steel)(?: browser)? better\?*$/.test(request) ||
    /^(?:local playwright|cloud steel|playwright|steel)(?: browser)? (?:vs\.?|or|and) (?:local playwright|cloud steel|playwright|steel)(?: browser)?[?!.]*$/.test(comparison)) return "help";
  if (/^(?:(?:which|what) (?:one|method|browser|option|is better|should i|do you recommend)|what(?:'s| is) the difference|(?:steel|playwright) (?:vs\.?|or) (?:steel|playwright)|explain (?:these|the|my) (?:options|choices|methods))\b/.test(value) &&
    !/\b(?:instead|cancel|stop|forget|don't|do not|never)\b/.test(value)) return "help";
}

/** Only an explicit reference or bare conversion inherits the previous task. */
export function isRoutineTaskConversionRequest(text: string): boolean {
  if (!explicitRoutinePlanningRequest(text)) return false;
  const request = routineRequestText(text).replace(/[.!?]+$/, "").trim();
  return /\b(?:this|that|it)(?:\s+(?:browser\s+)?(?:task|workflow|work))?\b/.test(request) ||
    /^(?:(?:please|can you|could you|would you|i want(?: you)? to)\s+)*(?:create|make|draft|prepare|add|plan|schedule)\s+(?:(?:a|one|new|my)\s+)*(?:routine|rotuine)$/.test(request);
}

/** High-confidence shortcuts; broader language is interpreted by task assessment. */
export function explicitExecutionMode(text: string): ExecutionMode | undefined {
  const instructions = text.toLowerCase()
    .replace(/```[\s\S]*?```|`[^`]*`|"[^"\n]*"|'[^'\n]*'/g, " ")
    .replace(/\b(?:do not|don't|never|avoid)\s+(?:use|using|switch(?:ing)? to)?\s*(?:the\s+)?(?:local playwright|playwright|cloud steel|steel|browser agent|cloud browser|local browser)\b/g, " ")
    .replace(/\b(?:instead of|rather than)\s+(?:local playwright|playwright|cloud steel|steel|browser agent|cloud browser)\b/g, " ");
  const matches: { index: number; mode: ExecutionMode }[] = [];
  const patterns: [ExecutionMode, RegExp][] = [
    ["playwright", /\b(?:use|using|switch to|select|choose|with|via)\s+(?:the\s+)?(?:local playwright|playwright|local browser)\b/g],
    ["playwright", /\b(?:do|run|fetch|check|open|retrieve|work|continue)\b[^.!?\n]*\b(?:locally|on my (?:system|computer|machine))\b/g],
    ["playwright", /\b(?:i am|i'm) here\b|\bmy (?:system|computer) is running\b/g],
    ["steel", /\b(?:use|using|switch to|select|choose|with|via)\s+(?:the\s+)?(?:cloud steel|steel|browser agent|cloud browser)\b/g],
    ["steel", /\b(?:i am|i'm) (?:going|leaving|away)\b/g],
    ["automatic", /\b(?:act automatically|choose (?:the )?(?:tools|browser|method) (?:automatically|yourself))\b/g],
  ];
  for (const [mode, pattern] of patterns) for (const match of instructions.matchAll(pattern)) matches.push({ mode, index: match.index });
  return matches.sort((a, b) => b.index - a.index)[0]?.mode;
}
