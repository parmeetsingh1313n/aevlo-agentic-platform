import type { ExecutionMode } from "./agent-execution-choice";

/** High-confidence shortcuts; broader language is interpreted by task assessment. */
export function explicitExecutionMode(text: string): ExecutionMode | undefined {
  const instructions = text.toLowerCase()
    .replace(/```[\s\S]*?```|`[^`]*`|"[^"\n]*"|'[^'\n]*'/g, " ")
    .replace(/\b(?:do not|don't|never|avoid)\s+(?:use|using|switch(?:ing)? to)?\s*(?:the\s+)?(?:local playwright|playwright|browserbase|browser agent|cloud browser|local browser)\b/g, " ")
    .replace(/\b(?:instead of|rather than)\s+(?:local playwright|playwright|browserbase|browser agent|cloud browser)\b/g, " ");
  const matches: { index: number; mode: ExecutionMode }[] = [];
  const patterns: [ExecutionMode, RegExp][] = [
    ["playwright", /\b(?:use|using|switch to|select|choose|with|via)\s+(?:the\s+)?(?:local playwright|playwright|local browser)\b/g],
    ["playwright", /\b(?:do|run|fetch|check|open|retrieve|work|continue)\b[^.!?\n]*\b(?:locally|on my (?:system|computer|machine))\b/g],
    ["playwright", /\b(?:i am|i'm) here\b|\bmy (?:system|computer) is running\b/g],
    ["browserbase", /\b(?:use|using|switch to|select|choose|with|via)\s+(?:the\s+)?(?:cloud browserbase|browserbase|browser agent|cloud browser)\b/g],
    ["browserbase", /\b(?:i am|i'm) (?:going|leaving|away)\b/g],
    ["automatic", /\b(?:act automatically|choose (?:the )?(?:tools|browser|method) (?:automatically|yourself))\b/g],
  ];
  for (const [mode, pattern] of patterns) for (const match of instructions.matchAll(pattern)) matches.push({ mode, index: match.index });
  return matches.sort((a, b) => b.index - a.index)[0]?.mode;
}
