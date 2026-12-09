export type AgentStarter = { title: string; prompt: string };
export type AgentStarterDetails = { name: string; description: string };

export const DEFAULT_AGENT_STARTERS: AgentStarter[] = [
  { title: "Plan my day", prompt: "Help me turn today’s priorities into a practical plan." },
  { title: "Make a clear brief", prompt: "Help me turn these notes into a concise brief:\n\n" },
  { title: "Explore an idea", prompt: "Help me explore an idea and identify the best next step." },
];

export function hasAgentStarterContext({ name, description }: AgentStarterDetails): boolean {
  if (description.trim()) return true;
  const normalized = name.trim().toLowerCase().replace(/\s+/g, " ");
  return Boolean(normalized) && !/^(?:(?:new|my|ai|untitled|test) )?(?:agent|assistant)(?:[\s#-]*\d+)?$/.test(normalized);
}

export function agentStarterSignature({ name, description }: AgentStarterDetails): string {
  return JSON.stringify([name.trim(), description.trim()]);
}

/** Validate both provider output and untrusted browser cache before displaying it. */
export function parseAgentStarters(value: unknown): AgentStarter[] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const starters: AgentStarter[] = [];
  const titles = new Set<string>();
  const prompts = new Set<string>();
  const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
  for (const item of value) {
    if (!item || typeof item !== "object" || typeof item.title !== "string" || typeof item.prompt !== "string") return null;
    const title = item.title.trim();
    const prompt = item.prompt.trimStart();
    if (!title || title.length > 64 || /[\r\n]/.test(title) || !prompt.trim() || prompt.length > 600 ||
      titles.has(normalize(title)) || prompts.has(normalize(prompt))) return null;
    titles.add(normalize(title));
    prompts.add(normalize(prompt));
    starters.push({ title, prompt });
  }
  return starters;
}
