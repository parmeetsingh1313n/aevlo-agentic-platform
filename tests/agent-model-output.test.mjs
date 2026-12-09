import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { checkedResponsesText } = loadModule("lib/agent-model-output.ts");
const plain = value => JSON.parse(JSON.stringify(value));
const message = (text = "{\"type\":\"inspect_page\"}") => ({ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] });
const envelope = output => ({ status: "completed", error: null, incomplete_details: null, output });

test("Responses output accepts one assistant message while ignoring private reasoning and joining text parts", () => {
  const output = message(); output.content = [{ type: "output_text", text: "{\"type\":" }, { type: "output_text", text: "\"inspect_page\"}" }];
  assert.deepEqual(plain(checkedResponsesText(envelope([{ type: "reasoning", summary: [{ type: "summary_text", text: "private thinking" }] }, output]))),
    { status: "complete", content: "{\"type\":\"inspect_page\"}" });
});

test("Responses planner output cannot use partial, refused, multiple, or tool messages as a next action", () => {
  const cases = [null, [], { output: [message()] }, { ...envelope([message()]), status: "queued" }, { ...envelope([message()]), status: "failed", error: { message: "private" } },
    { ...envelope([message()]), incomplete_details: { reason: "content_filter" } }, envelope([]), envelope([{ type: "reasoning" }]),
    envelope([message(), message()]), envelope([{ ...message(), status: "incomplete" }]), envelope([{ ...message(), role: "user" }]),
    envelope([{ ...message(), content: [{ type: "refusal", refusal: "private" }] }]), envelope([{ type: "function_call", name: "unsafe", arguments: "private" }, message()]),
    envelope([{ type: "web_search_call", status: "completed" }, message()]), envelope([null]), envelope([{ ...message(), content: "private" }])];
  for (const value of cases) assert.equal(checkedResponsesText(value).status, "incomplete");
});

test("Responses output reports token exhaustion distinctly and preserves empty/nontext output for bounded consumer diagnostics", () => {
  assert.equal(checkedResponsesText({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message()] }).status, "output_limit");
  assert.deepEqual(plain(checkedResponsesText(envelope([message("")]))), { status: "complete", content: "" });
  assert.deepEqual(plain(checkedResponsesText(envelope([message(null)]))), { status: "complete", content: null });
});

test("Responses rejection diagnostics are static and identify the rejected completion condition", () => {
  const cases = [
    [null, "response_shape"],
    [{ ...envelope([message()]), status: "incomplete" }, "response_status"],
    [{ ...envelope([message()]), error: { message: "fixture-private-secret" } }, "response_error"],
    [{ ...envelope([message()]), incomplete_details: { reason: "fixture-private-secret" } }, "response_incomplete_details"],
    [{ ...envelope([]), output: "fixture-private-secret" }, "response_output_shape"],
    [envelope([null]), "output_item_shape"],
    [envelope([{ type: "fixture-private-secret" }]), "output_item_type"],
    [envelope([message(), message()]), "multiple_assistant_messages"],
    [envelope([{ ...message(), role: "fixture-private-secret" }]), "message_role"],
    [envelope([{ ...message(), status: "incomplete" }]), "message_status"],
    [envelope([]), "assistant_message_missing"],
    [envelope([{ ...message(), content: "fixture-private-secret" }]), "message_content_shape"],
    [envelope([{ ...message(), content: [null] }]), "content_part_shape"],
    [envelope([{ ...message(), content: [{ type: "refusal", refusal: "fixture-private-secret" }] }]), "content_refusal"],
    [envelope([{ ...message(), content: [{ type: "fixture-private-secret" }] }]), "content_part_type"],
  ];
  for (const [value, reason] of cases) {
    const result = checkedResponsesText(value);
    assert.equal(result.status, "incomplete");
    assert.equal(result.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-secret/);
    assert.equal(result.content, undefined);
  }
});
