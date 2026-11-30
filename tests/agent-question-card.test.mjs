import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { AgentQuestionCard } = loadModule("components/custom/agent-space/agent-question-card.tsx");
const { MAX_AGENT_ANSWER_CUSTOM_LENGTH } = loadModule("lib/agent-interaction.ts");
const interaction = {
  id: "clarification-fixture",
  questions: [
    { id: "audience", prompt: "Who will read this?", mode: "single", options: [{ id: "team", label: "My team", description: "Include implementation details." }, { id: "customer", label: "A customer", description: "Use a concise explanation." }] },
    { id: "details", prompt: "What should the brief include?", mode: "multiple", options: [{ id: "risk", label: "Risks" }, { id: "steps", label: "Next steps" }] },
  ],
};
const render = (props = {}) => renderToStaticMarkup(React.createElement(AgentQuestionCard, { interaction, onSubmit: () => false, ...props }));

test("choice questions expose native controls and a keyboard-accessible own-answer disclosure", () => {
  const html = render();
  assert.equal((html.match(/<fieldset/g) || []).length, 2);
  assert.equal((html.match(/type="radio"/g) || []).length, 2);
  assert.equal((html.match(/type="checkbox"/g) || []).length, 2);
  assert.equal((html.match(/<textarea/g) || []).length, 0);
  assert.match(html, /<legend[^>]*>Who will read this\?<\/legend>/);
  assert.match(html, /Include implementation details\./);
  assert.match(html, /Choose any that apply\./);
  assert.equal((html.match(/Write my own answer/g) || []).length, 2);
  assert.match(html, /0 of 2 answered/);
  assert.match(html, /type="submit"[^>]*disabled|disabled[^>]*type="submit"/);
  assert.equal((html.match(/type="submit"/g) || []).length, 1);
});

test("exact-detail questions show a required multiline answer immediately with a useful placeholder", () => {
  const html = render({ interaction: { id: "freeform-fixture", questions: [{ id: "repo", prompt: "Which GitHub repository should I use?", mode: "single", options: [], inputPlaceholder: "owner/repository" }] } });
  assert.equal((html.match(/<textarea/g) || []).length, 1);
  assert.doesNotMatch(html, /type="radio"|type="checkbox"|Choose one|Write my own answer/);
  assert.match(html, /<textarea[^>]*required/);
  assert.match(html, /placeholder="owner\/repository"/);
  assert.match(html, new RegExp(`maxLength="${MAX_AGENT_ANSWER_CUSTOM_LENGTH}"`, "i"));
  assert.match(html, /aria-labelledby="[^\"]*-legend"/);
  assert.match(html, /type="submit"[^>]*disabled|disabled[^>]*type="submit"/);
});

test("choices that require facts tell the user inline details will follow selection", () => {
  const html = render({ interaction: { id: "required-fixture", questions: [{ id: "content", prompt: "What should I include?", mode: "single", options: [{ id: "points", label: "Provide key points", requiresText: true }, { id: "draft", label: "Help me draft" }] }] } });
  assert.match(html, /Provide key points/);
  assert.match(html, /Add details after selecting\./);
  assert.doesNotMatch(html, /<textarea/);
});

test("guided exact values use the matching native control and format help", () => {
  const scenarios = [
    ["text", "Which GitHub repository?", "owner/repository", null],
    ["email", "Who should receive the email?", "recipient@example.invalid", "Enter one complete email address."],
    ["url", "Which document should I update?", "https://docs.example.invalid/document", "Use a full https:// or http:// link."],
    ["date", "Which date should I use?", "", "Use YYYY-MM-DD."],
    ["time", "When should the meeting start?", "", "Use HH:mm in 24-hour time."],
    ["datetime-local", "When should the event begin?", "", "Use local date and time: YYYY-MM-DDTHH:mm."],
  ];
  for (const [inputType, prompt, inputPlaceholder, help] of scenarios) {
    const html = render({ interaction: { id: `typed-${inputType}`, questions: [{ id: "destination", prompt, mode: "single", options: [], inputType, inputPlaceholder }] } });
    assert.equal((html.match(/<input/g) || []).length, 1);
    assert.doesNotMatch(html, /<textarea|type="radio"|type="checkbox"/);
    assert.match(html, new RegExp(`<input[^>]*type="${inputType}"`));
    assert.match(html, /<input[^>]*required/);
    assert.match(html, /aria-labelledby="[^\"]*-legend"/);
    assert.match(html, /aria-invalid="false"/);
    if (help) assert.ok(html.includes(help));
    if (inputType === "time" || inputType === "datetime-local") assert.match(html, /step="60"/);
    assert.match(html, /type="submit"[^>]*disabled|disabled[^>]*type="submit"/);
  }
});

test("an answered question card is read-only and a paused card disables its question groups", () => {
  const answered = render({ answered: true });
  assert.match(answered, /Details provided/);
  assert.match(answered, /Your answers are included in the conversation\./);
  assert.doesNotMatch(answered, /<form|<textarea|<input|type="submit"/);
  const paused = render({ disabled: true });
  assert.equal((paused.match(/<fieldset[^>]*disabled/g) || []).length, 2);
  assert.match(paused, /Continue when the conversation is ready\./);
});

test("question and option text render as inert text rather than model-authored markup", () => {
  const unsafeText = '<img src="x" onerror="alert(1)">';
  const html = render({ interaction: { id: "escaped-fixture", questions: [{ id: "safety", prompt: unsafeText, mode: "single", options: [{ id: "first", label: unsafeText, description: '<script>alert(1)</script>' }, { id: "second", label: "Safe alternative" }] }] } });
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<img|<script|onerror="alert/);
});
