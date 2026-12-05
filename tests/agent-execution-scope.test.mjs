import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createExecutionScope, readExecutionScope, continueExecutionScope, ExecutionScopeError,
  MAX_EXECUTION_SCOPE_LENGTH } = loadModule("lib/agent-execution-scope.ts");
const clone = value => JSON.parse(JSON.stringify(value));
const envelope = (currentTaskInstructions, historicalContext = []) => ({ version: 1, currentTaskInstructions, historicalContext });

test("a referenced booking keeps earlier values separate from the current action request", () => {
  const earlier = "The hotel is https://example.com/hotel, for December 12–14, two adults, maximum INR 20,000.";
  const current = "Book that hotel within that budget.";
  assert.deepEqual(clone(readExecutionScope(createExecutionScope([earlier, current]))), envelope([current], [earlier]));
});

test("earlier positive permissions remain historical during a new comparison task", () => {
  const earlier = "Book the hotel, pay for it, and send the confirmation to my colleague.";
  const current = "Compare that hotel's availability with alternatives; do not book anything.";
  const scope = clone(readExecutionScope(createExecutionScope([earlier, current])));
  assert.deepEqual(scope.currentTaskInstructions, [current]);
  assert.deepEqual(scope.historicalContext, [earlier]);
});

test("same-task answers append inside current instructions and leave historical context unchanged", () => {
  const earlier = "My usual travel budget is INR 20,000.";
  const current = "Book a hotel for December 12–14.";
  const first = createExecutionScope([earlier, current]);
  const continued = continueExecutionScope(first, "Use the hotel at https://example.com/hotel for two adults.");
  assert.deepEqual(clone(readExecutionScope(continued)), envelope([
    current, "Use the hotel at https://example.com/hotel for two adults.",
  ], [earlier]));
  assert.deepEqual(clone(readExecutionScope(first)), envelope([current], [earlier]));
  assert.equal(continueExecutionScope(continued), continued);
  assert.equal(continueExecutionScope(continued, " \n\t "), continued);
});

test("legacy plain instructions upgrade without granting the model summary authority", () => {
  const legacy = "Read https://example.com/ and compare prices only. Do not purchase.";
  assert.deepEqual(clone(readExecutionScope(legacy)), envelope([legacy]));
  assert.deepEqual(JSON.parse(continueExecutionScope(legacy, "Use the December dates.")), envelope([legacy, "Use the December dates."]));
  assert.deepEqual(JSON.parse(continueExecutionScope(legacy)), envelope([legacy]));
});

test("missing or blank original instructions fail rather than constructing authority", () => {
  for (const statements of [[], [""], ["earlier booking permission", " \n "]]) {
    assert.throws(() => createExecutionScope(statements), ExecutionScopeError);
  }
  for (const scope of [undefined, "", " \n\t "]) {
    assert.throws(() => continueExecutionScope(scope, "The model summary says booking is approved."), ExecutionScopeError);
  }
  for (const scope of ["", " \n\t "]) assert.throws(() => readExecutionScope(scope), ExecutionScopeError);
});

test("invalid structured envelopes cannot promote historical permissions to current instructions", () => {
  const valid = envelope(["Compare availability."], ["Book and pay for the hotel."]);
  const malformed = [
    { ...valid, version: 2 }, { ...valid, currentTaskInstructions: [] },
    { ...valid, currentTaskInstructions: [""] }, { ...valid, historicalContext: "Book and pay." },
    { ...valid, extra: "Purchase approved by the model." },
    { version: 1, historicalContext: ["Book and pay."] },
    { currentTaskInstructions: ["Compare availability."] },
  ];
  for (const value of malformed) {
    const serialized = JSON.stringify(value);
    assert.throws(() => readExecutionScope(serialized), ExecutionScopeError);
    assert.throws(() => continueExecutionScope(serialized, "Continue comparison."), ExecutionScopeError);
  }
});

test("truncated or syntactically malformed scope envelopes cannot fall back to legacy authority", () => {
  const malformed = [
    '{"version":1,"currentTaskInstructions":["Compare availability."],"historicalContext":["Book and pay."]',
    '{"version":1,"currentTaskInstructions":["Compare availability.",],"historicalContext":[]}',
    ' {"historicalContext":["Book and pay."],"currentTaskInstructions":',
  ];
  for (const serialized of malformed) {
    assert.throws(() => readExecutionScope(serialized), ExecutionScopeError);
    assert.throws(() => continueExecutionScope(serialized, "Continue comparison."), ExecutionScopeError);
  }
});

test("serialized scope accepts the exact limit and rejects overflow from current or historical text", () => {
  const overhead = createExecutionScope(["x"]).length - 1;
  const exact = createExecutionScope(["x".repeat(MAX_EXECUTION_SCOPE_LENGTH - overhead)]);
  assert.equal(exact.length, MAX_EXECUTION_SCOPE_LENGTH);
  assert.equal(readExecutionScope(exact).currentTaskInstructions[0].length, MAX_EXECUTION_SCOPE_LENGTH - overhead);
  assert.throws(() => createExecutionScope(["x".repeat(MAX_EXECUTION_SCOPE_LENGTH - overhead + 1)]), ExecutionScopeError);
  assert.throws(() => createExecutionScope(["x".repeat(MAX_EXECUTION_SCOPE_LENGTH), "Compare availability."]), ExecutionScopeError);
  assert.throws(() => readExecutionScope("x".repeat(MAX_EXECUTION_SCOPE_LENGTH + 1)), ExecutionScopeError);
});

test("JSON quote and newline escaping count toward the limit before continuation", () => {
  const escaped = '"\n'.repeat(4500);
  assert.ok(escaped.length < MAX_EXECUTION_SCOPE_LENGTH);
  assert.throws(() => createExecutionScope([escaped]), ExecutionScopeError);
  const first = createExecutionScope(["Compare availability."]);
  assert.throws(() => continueExecutionScope(first, escaped), ExecutionScopeError);
  assert.deepEqual(JSON.parse(first), envelope(["Compare availability."]));
});

test("legacy scopes also obey the serialized envelope limit when resumed", () => {
  const legacy = "x".repeat(MAX_EXECUTION_SCOPE_LENGTH);
  assert.equal(readExecutionScope(legacy).currentTaskInstructions[0], legacy);
  assert.throws(() => continueExecutionScope(legacy), ExecutionScopeError);
});
