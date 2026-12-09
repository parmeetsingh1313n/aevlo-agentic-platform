import "server-only";

type RejectionReason = "response_shape" | "response_status" | "response_error" | "response_incomplete_details" | "response_output_shape"
  | "output_item_shape" | "output_item_type" | "multiple_assistant_messages" | "message_role" | "message_status"
  | "assistant_message_missing" | "message_content_shape" | "content_part_shape" | "content_refusal" | "content_part_type";
type CheckedModelText = { status: "complete" | "output_limit" | "incomplete"; content: unknown; reason?: RejectionReason };
// Reasons are a static vocabulary; response text and provider fields never enter diagnostics.
const incomplete = (reason: RejectionReason): CheckedModelText => ({ status: "incomplete", content: undefined, reason });

/** Accept only a finished assistant text message; reasoning never becomes executable JSON. */
export function checkedResponsesText(value: unknown): CheckedModelText {
  if (!value || typeof value !== "object" || Array.isArray(value)) return incomplete("response_shape");
  const response = value as Record<string, unknown>;
  if (response.status === "incomplete" && response.incomplete_details && typeof response.incomplete_details === "object" &&
      (response.incomplete_details as Record<string, unknown>).reason === "max_output_tokens") {
    return { status: "output_limit", content: undefined };
  }
  if (response.status !== "completed") return incomplete("response_status");
  if (response.error != null) return incomplete("response_error");
  if (response.incomplete_details != null) return incomplete("response_incomplete_details");
  if (!Array.isArray(response.output)) return incomplete("response_output_shape");
  let message: Record<string, unknown> | undefined;
  for (const item of response.output) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return incomplete("output_item_shape");
    const output = item as Record<string, unknown>;
    if (output.type === "reasoning") continue;
    if (output.type !== "message") return incomplete("output_item_type");
    if (message) return incomplete("multiple_assistant_messages");
    if (output.role !== "assistant") return incomplete("message_role");
    if (output.status !== "completed") return incomplete("message_status");
    message = output;
  }
  if (!message) return incomplete("assistant_message_missing");
  if (!Array.isArray(message.content)) return incomplete("message_content_shape");
  const text: string[] = [];
  for (const item of message.content) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return incomplete("content_part_shape");
    const part = item as Record<string, unknown>;
    if (part.type === "refusal") return incomplete("content_refusal");
    if (part.type !== "output_text") return incomplete("content_part_type");
    if (typeof part.text !== "string") return { status: "complete", content: part.text };
    text.push(part.text);
  }
  return { status: "complete", content: text.join("") };
}
