import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { browserProviderSchema, BROWSER_IDLE_SECONDS } = loadModule("lib/browser-types.ts");
const { parseBrowserSession } = loadModule("lib/browser-client.ts");
const { parseExecutionChoice, parseExecutionTask } = loadModule("lib/agent-execution-choice.ts");
const { parseBrowserLoginChallenge } = loadModule("lib/browser-login-types.ts");
const { validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const { parseChatHistorySnapshot, resolveConversationExecutionPreference, getFailedExecutionSelection } = loadModule("lib/agent-chat-history.ts");
const plain = value => value == null ? value : JSON.parse(JSON.stringify(value));
const agentId = randomUUID(), choiceId = randomUUID();
const legacyChoiceFor = provider => ({ id: choiceId, summary: "Read portal attendance", options: [
  { id: "automatic", label: "Act automatically", description: "Choose suitable tools", available: true },
  { id: "playwright", label: "Local Playwright", description: "Use local browser", available: true },
  { id: provider, label: provider === "firecrawl" ? "Cloud Firecrawl" : "Cloud Browserbase", description: "Use cloud browser", available: true },
] });
const legacyTaskFor = provider => ({ mode: provider, summary: "Read portal attendance", scope: "Read attendance only; do not modify records." });
const legacyLoginFor = provider => ({ id: randomUUID(), provider, origin: "https://portal.example.invalid", siteLabel: "Saved portal", captcha: { kind: "image" } });
const message = (id, role, extra = {}) => ({ id, role, text: role === "user" ? "Read portal attendance" : "Saved Browserbase result", example: false, createdAt: new Date().toISOString(), ...extra });
const snapshot = messages => ({ revision: randomUUID(), messages, pending: false, error: "", retryable: true });

test("current provider and input contracts accept Steel and reject both retired cloud providers", () => {
  assert.equal(browserProviderSchema.safeParse("steel").success, true);
  assert.equal(validateAgentChatInput({ agentId, executionChoiceId: choiceId, executionMode: "steel" })?.executionMode, "steel");
  for (const provider of ["firecrawl", "browserbase"]) {
    assert.equal(browserProviderSchema.safeParse(provider).success, false);
    assert.equal(validateAgentChatInput({ agentId, executionChoiceId: choiceId, executionMode: provider }), null);
    assert.equal(parseExecutionChoice(legacyChoiceFor(provider)), null);
    assert.equal(parseExecutionTask(legacyTaskFor(provider)), null);
    assert.equal(parseBrowserLoginChallenge(legacyLoginFor(provider)), null);
  }
});

for (const provider of ["firecrawl", "browserbase"]) test(`${provider} saved metadata round trips as retired display data without dropping turns`, () => {
  const legacyChoice = legacyChoiceFor(provider), legacyTask = legacyTaskFor(provider), legacyLogin = legacyLoginFor(provider);
  const value = snapshot([
    message(1, "user"), message(2, "assistant", { executionChoice: legacyChoice }),
    message(3, "user", { executionContext: legacyTask }),
    message(4, "assistant", { executionTask: legacyTask, executionPreference: provider, browserLogin: legacyLogin }),
    message(5, "assistant", { source: { type: "routine", runId: randomUUID(), name: "Old Browserbase output" }, text: "Historical result: https://portal.example.invalid/report" }),
  ]);
  const restored = parseChatHistorySnapshot(value);
  assert.ok(restored, "An old provider must not invalidate its whole conversation");
  assert.equal(restored.messages.length, 5);
  assert.deepEqual(plain(restored.messages[1].executionChoice), { ...legacyChoice, retired: true });
  assert.deepEqual(plain(restored.messages[2].executionContext), { ...legacyTask, retired: true });
  assert.deepEqual(plain(restored.messages[3].executionTask), { ...legacyTask, retired: true });
  assert.deepEqual(plain(restored.messages[3].browserLogin), { ...legacyLogin, retired: true });
  assert.equal(restored.messages[3].executionPreference, provider);
  assert.equal(restored.messages[4].text, value.messages[4].text);
  assert.deepEqual(plain(parseChatHistorySnapshot(plain(restored))), plain(restored), "Saving restored history must retain its original metadata");
});

for (const provider of ["firecrawl", "browserbase"]) test(`${provider} remembered metadata cannot revive older preferences or failed chooser authority`, () => {
  const legacyChoice = legacyChoiceFor(provider), legacyTask = legacyTaskFor(provider);
  const messages = [message(1, "user"), message(2, "assistant", { executionPreference: "playwright" }),
    message(3, "user"), message(4, "assistant", { executionPreference: provider, executionTask: legacyTask })];
  assert.equal(resolveConversationExecutionPreference(messages), null);
  const failed = { ...snapshot([message(1, "user"), message(2, "assistant", { executionChoice: legacyChoice }),
    message(3, "user", { automatic: true, text: "Use act automatically for my previous task." })]), error: "Selection failed safely", retryable: true };
  assert.equal(getFailedExecutionSelection(failed), null, "Even the automatic option on an old chooser is retired");
});

test("retired live sessions cannot become current Steel browser authority", () => {
  const session = { provider: "steel", status: "running", sessionId: "session-1", viewerUrl: null, startedAt: null, lastActivityAt: null,
    idleTimeoutSeconds: BROWSER_IDLE_SECONDS, message: "Running", capabilities: [] };
  assert.ok(parseBrowserSession(session));
  for (const provider of ["firecrawl", "browserbase"]) assert.equal(parseBrowserSession({ ...session, provider }), null);
  for (const viewerUrl of ["https://browserbase.com/session", "https://hangar.firecrawl.dev/live#token=abc", "https://evil.example/live#token=abc"])
    assert.equal(parseBrowserSession({ ...session, viewerUrl }), null, viewerUrl);
});
