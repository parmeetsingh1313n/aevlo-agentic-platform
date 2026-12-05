import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { checkedBrowserTaskReceipt, browserReceiptText, browserReceiptInteraction } = loadModule("lib/browser-task-receipt.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const { MAX_ASSISTANT_MESSAGE_LENGTH } = loadModule("lib/agent-preview.ts");
const clone = (value) => JSON.parse(JSON.stringify(value));
const checked = (value, name = "browser_task") => checkedBrowserTaskReceipt(JSON.stringify(value), name);
const completed = (overrides = {}) => ({ provider: "playwright", resultType: "completed", response: "Verified subject attendance is visible.", actions: 3,
  evidence: [{ url: "https://student.glauniversity.in/Main/Index?Login=", detail: "Attendance page displayed by the portal." }], ...overrides });
const websiteChoices = () => ({ response: "Which student portal should I use?", options: [
  { url: "https://student.glauniversity.in/Main/Index?Login=", label: "GLA student portal", description: "Student sign-in page" },
  { url: "https://example.com/attendance?semester=5", label: "Alternate portal", description: "Semester attendance page" },
] });
const challenge = () => ({ id: "12345678-1234-4234-8234-123456789abc", provider: "playwright", origin: "https://student.glauniversity.in", siteLabel: "student.glauniversity.in" });

test("verified receipts preserve safe login and semester source routes", () => {
  assert.deepEqual(clone(checked(completed())), completed());
  const receipt = checked(completed({ provider: "browserbase", evidence: [{ url: "https://student.glauniversity.in/Main/Attendance?semester=5", detail: "Current semester subject table" }] }), "cloud_browser_task");
  assert.match(browserReceiptText(receipt), /Main\/Attendance\?semester=5/);
  assert.equal(browserReceiptInteraction(receipt), undefined);
});

test("malformed, secret-bearing and provider-mismatched receipts never become UI controls", () => {
  for (const raw of [null, {}, "not-json", "x".repeat(32001)]) {
    assert.throws(() => checkedBrowserTaskReceipt(raw, "browser_task"), (error) => error instanceof AgentChatError && error.status === 502);
  }
  for (const receipt of [completed({ provider: "browserbase" }), completed({ evidence: [] }), completed({ actions: 29 }),
    completed({ inventedControl: true }), completed({ evidence: [{ url: "https://example.com/?token=private", detail: "Not safe" }] }),
    completed({ evidence: [{ url: "https://example.com/#private", detail: "Not safe" }] }),
    completed({ evidence: [{ url: "https://user:private@example.com/", detail: "Not safe" }] })]) {
    assert.throws(() => checked(receipt, "local_browser_task"), (error) => error instanceof AgentChatError);
  }
  assert.throws(() => checked(completed(), "cloud_browser_task"), (error) => error instanceof AgentChatError);
});

test("login, verification, completion and website-choice metadata remain mutually coherent", () => {
  const login = { provider: "playwright", resultType: "blocked", response: "Enter sign-in details.", actions: 1, needsLogin: true, browserLogin: challenge() };
  assert.deepEqual(clone(checked(login)), login);
  for (const receipt of [
    { ...login, resultType: "completed", evidence: completed().evidence },
    { ...login, needsVerification: true }, { ...login, needsLogin: false },
    { ...login, browserLogin: { ...challenge(), provider: "browserbase" } },
    { ...login, browserLogin: { ...challenge(), origin: "http://student.glauniversity.in" } },
    { ...login, websiteChoices: websiteChoices() },
    { ...completed(), canContinue: true },
    { ...completed(), needsVerification: true },
    { provider: "playwright", resultType: "uncertain", response: "Login status unknown.", actions: 1, needsLogin: true },
  ]) assert.throws(() => checked(receipt), (error) => error instanceof AgentChatError);
  assert.equal(checked({ provider: "playwright", resultType: "blocked", response: "Complete verification in the browser.", actions: 1, needsVerification: true }).needsVerification, true);
});

test("website choice controls retain ordered labels and destinations for continuation", () => {
  const choices = websiteChoices();
  const receipt = checked({ provider: "playwright", resultType: "blocked", response: "Two possible portals are visible.", actions: 1, websiteChoices: choices });
  const interaction = browserReceiptInteraction(receipt);
  assert.match(interaction.id, /^[a-f0-9-]{36}$/i);
  assert.equal(interaction.questions[0].id, "browser_website");
  assert.equal(interaction.questions[0].mode, "single");
  assert.deepEqual(clone(interaction.questions[0].options.map(({ id, label }) => ({ id, label }))), [
    { id: "website_1", label: "1. GLA student portal" }, { id: "website_2", label: "2. Alternate portal" },
  ]);
  assert.equal(interaction.questions[0].options[0].description, "student.glauniversity.in: Student sign-in page");
  for (const [index, option] of choices.options.entries()) assert.ok(browserReceiptText(receipt).includes(`Website ${index + 1}: ${option.label}\n${option.url}`));
  assert.throws(() => checked({ ...receipt, websiteChoices: { ...choices, options: [choices.options[0], choices.options[0]] } }), (error) => error instanceof AgentChatError);
});

test("evidence and website destinations cannot push assistant text over its history limit", () => {
  const longUrl = (index) => `https://example.com/${index}/` + "a".repeat(1900);
  const receipt = checked({ provider: "browserbase", resultType: "blocked", response: "r".repeat(6000), actions: 2,
    evidence: Array.from({ length: 3 }, (_, index) => ({ url: longUrl(index), detail: "d".repeat(1000) })),
    websiteChoices: { response: "Choose the attendance site", options: Array.from({ length: 5 }, (_, index) => ({ url: longUrl(index + 3), label: "l".repeat(80), description: "A public attendance site" })) } });
  const text = browserReceiptText(receipt);
  assert.ok(text.length <= MAX_ASSISTANT_MESSAGE_LENGTH);
  assert.ok(text.includes(longUrl(0)), "Whole source URLs must be retained.");
  assert.ok(!text.includes(longUrl(7)), "Extra choice lines must stop when the bounded message is full.");
  assert.doesNotMatch(text, /\.\.\.$/);
});
