export type AgentStarter = { title: string; prompt: string };
export type AgentStarterDetails = { name: string; description: string };

export const starterCreationError = "Unable to create agent due to a problem with Aevlo AI. Please try again.";
export const starterLoadError = "Aevlo AI couldn’t prepare conversation starters.";

export function agentStarterSignature({ name, description }: AgentStarterDetails): string {
  return JSON.stringify([name.trim(), description.trim()]);
}

/** Validate both provider output and untrusted browser cache before displaying it. */
export function parseAgentStarters(value: unknown): AgentStarter[] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const starters: AgentStarter[] = [];
  const titles = new Set<string>();
  const prompts = new Set<string>();
  const normalize = (text: string) => text.toLowerCase().replace(/[\p{P}\s]+/gu, " ").trim();
  for (const item of value) {
    if (!item || typeof item !== "object" || Object.keys(item).length !== 2 || typeof item.title !== "string" || typeof item.prompt !== "string") return null;
    const title = item.title.trim();
    const prompt = item.prompt.trim();
    // Cosmetic edits such as "Plan my garden" and "Plan a garden" do not
    // give the user a new action. Apply the same check to local cache reads.
    const label = normalize(title).split(" ").filter(word => !/^(a|an|the|my|our|your)$/.test(word)).join(" ");
    const message = normalize(prompt);
    if (!label || title.length > 56 || /[\r\n]/.test(title) || message.length < 40 || prompt.length > 600 ||
      /^(plan day|make clear brief|explore idea)$/.test(label) ||
      normalize(title) === message || titles.has(label) || prompts.has(message)) return null;
    titles.add(label);
    prompts.add(message);
    starters.push({ title, prompt });
  }
  return starters;
}

export function parseGeneratedStarters(result: unknown) {
  if (!result || typeof result !== "object" || !("source" in result) || result.source !== "model" || !("starters" in result)) return null;
  return parseAgentStarters(result.starters);
}
