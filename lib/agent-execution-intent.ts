import type { ExecutionMode } from "./agent-execution-choice";

function routineRequestText(text: string): string {
  return text.toLowerCase().replace(/```[\s\S]*?```|`[^`]*`|"[^"\n]*"|'[^'\n]*'/g, " ")
    .replace(/\b(?:do not|don't|never|avoid)\s+(?:create|make|draft|prepare|add|build|plan|schedule|set up|configure|recommend|suggest|propose|show|display|present|open)\b[^.!?\n]*/g, " ").trim();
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
    /^(?:(?:please|can you|could you|would you|help me|i want(?: you)? to|i would like(?: you)? to)\s+)*schedule\b/.test(request);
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
