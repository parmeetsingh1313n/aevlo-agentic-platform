import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { buildAgentInstructions } = loadModule("lib/agent-behavior.ts");
const {
  questionToolInputSchema,
  parseQuestionRequest,
  parseAgentInteraction,
  formatInteractionPrompt,
  formatInteractionAnswers,
  MAX_AGENT_ANSWER_CUSTOM_LENGTH,
  MAX_AGENT_INTERACTION_ANSWER_LENGTH,
  getInteractionAnswerTextLimit,
  getAgentQuestionInputError,
  getAgentQuestionInputHint,
} = loadModule("lib/agent-interaction.ts");

function question(overrides = {}) {
  return {
    id: "scope",
    prompt: " What should the review focus on? ",
    mode: "single",
    options: [{ id: "bugs", label: " Correctness ", description: " Find behavior defects. " }, { id: "design", label: "Design" }],
    ...overrides,
  };
}
function interaction(questions = [question()]) { return { id: "interaction-1", questions }; }
function answer(overrides = {}) { return { questionId: "scope", optionIds: ["bugs"], customText: "", ...overrides }; }

test("interaction parser normalizes model text without retaining unknown metadata or shared mutable objects", () => {
  const source = interaction();
  const parsed = parseAgentInteraction(source);
  assert.ok(parsed);
  assert.equal(parsed.questions[0].prompt, "What should the review focus on?");
  assert.equal(parsed.questions[0].options[0].label, "Correctness");
  assert.equal(parsed.questions[0].options[0].description, "Find behavior defects.");
  parsed.questions[0].options[0].label = "Changed";
  assert.equal(source.questions[0].options[0].label, " Correctness ");
  assert.equal(parseAgentInteraction({ ...source, execute: "forged-action" }), null);
  assert.equal(parseQuestionRequest({ id: "model-chosen-id", questions: source.questions }), null);
});

test("malformed, excessive, duplicate, or empty question content cannot become actionable UI", () => {
  const invalid = [
    null, [], {}, { id: "bad id", questions: [question()] }, interaction([]),
    interaction([question(), question({ id: "b" }), question({ id: "c" }), question({ id: "d" })]),
    interaction([question(), question()]),
    interaction([question({ prompt: " " })]), interaction([question({ prompt: "x".repeat(301) })]),
    interaction([question({ mode: "approval" })]), interaction([question({ options: [{ id: "a", label: "Only one" }] })]),
    interaction([question({ mode: "multiple", options: [] })]),
    interaction([question({ options: [{ id: "a", label: "A" }, { id: "a", label: "B" }] })]),
    interaction([question({ options: [{ id: "a", label: "A" }, { id: "b", label: " a " }] })]),
    interaction([question({ options: [{ id: "a", label: " " }, { id: "b", label: "B" }] })]),
    interaction([question({ options: [{ id: "a", label: "A".repeat(81) }, { id: "b", label: "B" }] })]),
    interaction([question({ options: [{ id: "a", label: "A", description: "x".repeat(201) }, { id: "b", label: "B" }] })]),
    interaction([question({ options: [{ id: "a", label: "A", requiresText: "yes" }, { id: "b", label: "B" }] })]),
    interaction([question({ inputPlaceholder: "x".repeat(201) })]),
    interaction([question({ tool: "forged" })]),
  ];
  for (const value of invalid) assert.equal(parseAgentInteraction(value), null);
});

test("question request schema excludes trusted IDs and readable prompts retain choice context for text history", () => {
  const request = parseQuestionRequest({ questions: [question(), question({ id: "areas", prompt: "Which areas matter?", mode: "multiple" })] });
  assert.ok(request);
  assert.equal(questionToolInputSchema.safeParse({ questions: request.questions }).success, true);
  const text = formatInteractionPrompt(request.questions);
  assert.match(text, /What should the review focus on\?/);
  assert.match(text, /Correctness: Find behavior defects\./);
  assert.match(text, /Choose one, or write your own answer\./);
  assert.match(text, /Choose any that apply, or write your own answer\./);
  assert.throws(() => formatInteractionPrompt([]), /Invalid agent questions/);
});

test("single, multiple, and custom answers become one readable user turn in question and option order", () => {
  const source = interaction([question(), question({ id: "areas", prompt: "Which areas?", mode: "multiple" })]);
  const text = formatInteractionAnswers(source, [
    answer({ questionId: "areas", optionIds: ["design", "bugs"], customText: " Keep mobile in scope. " }),
    answer({ optionIds: [], customText: "Security first." }),
  ]);
  assert.equal(text, "Answers to your questions:\n\n1. What should the review focus on?\nMy answer: Security first.\n\n2. Which areas?\nSelected: Correctness; Design\nMy answer: Keep mobile in scope.");
  assert.equal(formatInteractionAnswers(interaction(), [answer()]), "Answers to your questions:\n\n1. What should the review focus on?\nSelected: Correctness");
});

test("answer validation rejects forged choices, repeated or missing answers, blank text, and overlong custom input", () => {
  const invalid = [
    null, [], [answer(), answer()], [answer({ questionId: "unknown" })],
    [answer({ optionIds: ["unknown"] })], [answer({ optionIds: ["bugs", "bugs"] })],
    [answer({ optionIds: ["bugs", "design"] })], [answer({ optionIds: [], customText: " \n " })],
    [answer({ optionIds: [17] })], [answer({ customText: "x".repeat(MAX_AGENT_ANSWER_CUSTOM_LENGTH + 1) })],
    [answer({ customText: null })], [answer({ execute: "forged-action" })],
  ];
  for (const answers of invalid) assert.equal(formatInteractionAnswers(interaction(), answers), null);
  assert.equal(formatInteractionAnswers(interaction([question(), question({ id: "areas" })]), [answer(), answer()]), null);
});

test("multi-question answers fit the current user-message bound", () => {
  const questions = Array.from({ length: 3 }, (_, index) => question({
    id: `q${index}`, prompt: "p".repeat(300), mode: "multiple",
    options: Array.from({ length: 5 }, (_, option) => ({ id: `o${option}`, label: `${option}${"l".repeat(79)}` })),
  }));
  const answers = questions.map((value) => ({ questionId: value.id, optionIds: value.options.map((option) => option.id), customText: "t".repeat(500) }));
  const text = formatInteractionAnswers(interaction(questions), answers);
  assert.ok(text);
  assert.ok(text.length <= 4000);
});

test("free-text-only questions accept actual destinations without invented choice options", () => {
  const source = interaction([question({ prompt: "Which GitHub repository should I use?", options: [], inputPlaceholder: " owner/repository " })]);
  const parsed = parseAgentInteraction(source);
  assert.equal(parsed.questions[0].inputPlaceholder, "owner/repository");
  assert.equal(parsed.questions[0].options.length, 0);
  assert.match(formatInteractionPrompt(parsed.questions), /Write your answer\./);
  assert.doesNotMatch(formatInteractionPrompt(parsed.questions), /Choose one|^- /m);
  assert.equal(formatInteractionAnswers(parsed, [answer({ optionIds: [], customText: "acme/marketing" })]), "Answers to your questions:\n\n1. Which GitHub repository should I use?\nMy answer: acme/marketing");
  assert.equal(formatInteractionAnswers(parsed, [answer({ optionIds: [], customText: " " })]), null);
  assert.equal(formatInteractionAnswers(parsed, [answer()]), null);
});

test("an option requiring details cannot submit only its intention label", () => {
  const source = interaction([question({ options: [
    { id: "key_points", label: "Provide key points", requiresText: true },
    { id: "draft", label: "Help me draft" },
  ] })]);
  const parsed = parseAgentInteraction(source);
  assert.equal(parsed.questions[0].options[0].requiresText, true);
  assert.match(formatInteractionPrompt(parsed.questions), /Add details in your answer/);
  assert.equal(formatInteractionAnswers(parsed, [answer({ optionIds: ["key_points"], customText: "" })]), null);
  assert.equal(formatInteractionAnswers(parsed, [answer({ optionIds: ["key_points"], customText: " \n " })]), null);
  const text = formatInteractionAnswers(parsed, [answer({ optionIds: ["key_points"], customText: "20% annual-plan offer; Instagram; small businesses." })]);
  assert.match(text, /Selected: Provide key points\nMy answer: 20% annual-plan offer/);
  assert.ok(formatInteractionAnswers(parsed, [answer({ optionIds: ["draft"], customText: "" })]));
  const multiple = interaction([question({ mode: "multiple", options: parsed.questions[0].options })]);
  assert.equal(formatInteractionAnswers(multiple, [answer({ optionIds: ["draft", "key_points"], customText: "" })]), null);
});

test("long inline briefs share a dynamic budget without exceeding the normal chat-turn limit", () => {
  const source = interaction([
    question({ id: "brief", prompt: "What should the strategy include?", options: [] }),
    question({ id: "destination", prompt: "Where should it go?", options: [] }),
  ]);
  const answers = [answer({ questionId: "brief", optionIds: [], customText: "b".repeat(MAX_AGENT_ANSWER_CUSTOM_LENGTH) }), answer({ questionId: "destination", optionIds: [], customText: "" })];
  const limit = getInteractionAnswerTextLimit(source, answers, "destination");
  assert.ok(limit > 0 && limit < MAX_AGENT_ANSWER_CUSTOM_LENGTH);
  answers[1].customText = "d".repeat(limit);
  const text = formatInteractionAnswers(source, answers);
  assert.equal(text.length, MAX_AGENT_INTERACTION_ANSWER_LENGTH);
  answers[1].customText += "x";
  assert.equal(formatInteractionAnswers(source, answers), null);
  assert.equal(getInteractionAnswerTextLimit(source, answers, "unknown"), 0);
});

test("typed question fields survive protocol parsing and reject invalid values before answer serialization", () => {
  const cases = [
    ["text", "attri/campaigns", ""],
    ["textarea", "Comfort, durability, and a wide shoe collection.\nPlease quote your price.", ""],
    ["email", "agency+quotes@example.test", "masked-address"],
    ["url", "https://github.com/attri/campaigns/issues/7", "javascript:alert(1)"],
    ["date", "2028-02-29", "2026-02-29"],
    ["time", "16:30", "24:00"],
    ["datetime-local", "2026-12-01T16:30", "2026-02-30T16:30"],
  ];
  for (const [inputType, valid, invalid] of cases) {
    const source = interaction([question({ options: [], inputType, inputPlaceholder: " Enter a value " })]);
    const parsed = parseAgentInteraction(source);
    assert.equal(parsed.questions[0].inputType, inputType);
    assert.equal(parsed.questions[0].inputPlaceholder, "Enter a value");
    assert.equal(questionToolInputSchema.safeParse({ questions: parsed.questions }).success, true);
    assert.equal(getAgentQuestionInputError(parsed.questions[0], valid), null);
    assert.ok(formatInteractionAnswers(parsed, [answer({ optionIds: [], customText: valid })]));
    if (invalid) {
      assert.ok(getAgentQuestionInputError(parsed.questions[0], invalid));
      assert.equal(formatInteractionAnswers(parsed, [answer({ optionIds: [], customText: invalid })]), null);
    }
  }
  for (const invalid of ["password", "file", "hidden", "select", 7]) {
    assert.equal(parseAgentInteraction(interaction([question({ options: [], inputType: invalid })])), null);
  }
});

test("date, time, address and link controls retain their format context in the assistant history", () => {
  for (const inputType of ["date", "time", "datetime-local", "email", "url"]) {
    const questions = [question({ options: [], inputType })];
    assert.ok(getAgentQuestionInputHint(questions[0]));
    assert.ok(formatInteractionPrompt(questions).includes(getAgentQuestionInputHint(questions[0])));
  }
  for (const invalid of ["2026-13-01", "2026-11-31", "0000-01-01", "2026-1-1"]) {
    assert.ok(getAgentQuestionInputError(question({ inputType: "date" }), invalid));
  }
  for (const invalid of ["4:30", "16:60", "16:30 PM", "16:30:00"]) {
    assert.ok(getAgentQuestionInputError(question({ inputType: "time" }), invalid));
  }
  for (const invalid of ["one@example.test; two@example.test", "Person <one@example.test>", "[REDACTED]"]) {
    assert.ok(getAgentQuestionInputError(question({ inputType: "email" }), invalid));
  }
});

test("assigned-agent instructions preserve the mission and accurately describe unavailable capabilities", () => {
  const text = buildAgentInstructions({ name: "PR Reviewer", description: "Review supplied changes for correctness, regressions, and test coverage." });
  assert.match(text, /PR Reviewer/);
  assert.match(text, /Review supplied changes for correctness, regressions, and test coverage\./);
  assert.match(text, /without rigidly refusing useful adjacent work/);
  assert.match(text, /missing information would materially change/);
  assert.match(text, /No external executable tools are available/);
  assert.match(text, /Never claim to have read, searched, edited, sent/);
  assert.match(text, /JSON text envelope/);
  assert.ok(!text.includes("call request_user_input"));
});

test("capability instructions use only supplied executable names and native clarification support is explicit", () => {
  const text = buildAgentInstructions({ name: "Researcher", description: null }, {
    availableTools: [" fetch_issue ", "fetch_issue"], unavailableTools: ["Gmail"], nativeQuestionTool: true,
  });
  assert.match(text, /Server-verified executable tools available for this request: \["fetch_issue"\]/);
  assert.match(text, /currently unavailable for execution: \["Gmail"\]/);
  assert.match(text, /call request_user_input/);
  assert.match(text, /No specific assignment has been saved/);
  assert.ok(!text.includes("No external executable tools are available"));
});
