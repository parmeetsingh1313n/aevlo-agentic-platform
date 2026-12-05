import "server-only";

type CheckedModelText = { status: "complete" | "output_limit" | "incomplete"; content: unknown };
const incomplete = (): CheckedModelText => ({ status: "incomplete", content: undefined });

/** Accept only a finished assistant text message; reasoning never becomes executable JSON. */
export function checkedResponsesText(value: unknown): CheckedModelText {
  if (!value || typeof value !== "object" || Array.isArray(value)) return incomplete();
  const response = value as Record<string, unknown>;
  if (response.status === "incomplete" && response.incomplete_details && typeof response.incomplete_details === "object" &&
      (response.incomplete_details as Record<string, unknown>).reason === "max_output_tokens") {
    return { status: "output_limit", content: undefined };
  }
  if (response.status !== "completed" || response.error != null || response.incomplete_details != null || !Array.isArray(response.output)) return incomplete();
  let message: Record<string, unknown> | undefined;
  for (const item of response.output) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return incomplete();
    const output = item as Record<string, unknown>;
    if (output.type === "reasoning") continue;
    if (output.type !== "message" || message || output.role !== "assistant" || output.status !== "completed") return incomplete();
    message = output;
  }
  if (!message || !Array.isArray(message.content)) return incomplete();
  const text: string[] = [];
  for (const item of message.content) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return incomplete();
    const part = item as Record<string, unknown>;
    if (part.type !== "output_text") return incomplete();
    if (typeof part.text !== "string") return { status: "complete", content: part.text };
    text.push(part.text);
  }
  return { status: "complete", content: text.join("") };
}
