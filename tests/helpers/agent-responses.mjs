// Responses API wire format for the mocked fetch layer. Keep the real SDK in the loop.
export const omni = { model: "gpt-6.3-astra", baseURL: "https://sub.omniai.cc/v1", api: "responses" };

export function envelope(output, overrides = {}) {
  return { id: "resp_fixture", object: "response", created_at: 1, status: "completed", error: null, incomplete_details: null,
    model: omni.model, output, usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 }, ...overrides };
}

export function textResponse(text = "The usable provider reply.") {
  return envelope([{ id: "msg_fixture", type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }] }]);
}

export function functionCall(name, args = {}, callId = "call_fixture") {
  return { id: `fc_${callId}`, type: "function_call", call_id: callId, name, arguments: JSON.stringify(args), status: "completed" };
}

export function functionResponse(name, args, callId) {
  return envelope([functionCall(name, args, callId)]);
}
