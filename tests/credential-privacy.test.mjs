import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const privacy = loadModule("lib/credential-privacy.ts");
const { routineDraftSchema } = loadModule("lib/agent-routine.ts");
const { validateAgentChatInput } = loadModule("lib/agent-chat-validation.ts");
const agentId = "11111111-1111-4111-8111-111111111111";

test("labelled chat credentials are removed locally before the task can be sent", () => {
  const result = privacy.prepareCredentialSafeMessage(
    "Go to the GLA portal and fetch attendance. Username: private-user Password: private-password",
  );
  assert.equal(result.safe, true);
  assert.equal(result.redacted, true);
  assert.match(result.text, /Go to the GLA portal and fetch attendance\./);
  assert.match(result.text, /secure browser sign-in card/i);
  assert.doesNotMatch(result.text, /private-user|private-password/);
});

test("ambiguous credential text is held locally and clear prompts remain usable", () => {
  const ambiguous = privacy.prepareCredentialSafeMessage("My username is parmeet and my password is secret");
  assert.equal(ambiguous.safe, false);
  assert.match(ambiguous.reason, /not sent/i);
  assert.equal(privacy.prepareCredentialSafeMessage("Reset my password").safe, true);
});

test("one labelled pair is extracted locally and only one explicit HTTPS origin may be suggested", () => {
  for (const line of [
    "Mera student ID hai 123987 aur mera password hai s!2#xyz",
    "user_id=123987, passwd=s!2#xyz",
    "Roll No: 123987\nPwd: s!2#xyz",
    "My credentials: Roll No.: 123987\nPwd: s!2#xyz",
    "ID: 123987 aur pass s!2#xyz",
    "passcode: s!2#xyz; Login ID: 123987",
  ]) {
    const result = privacy.prepareCredentialSafeMessage("Check attendance on https://Student.example.com/login. " + line);
    assert.equal(result.safe && result.redacted, true);
    assert.equal(result.credentials.username, "123987");
    assert.equal(result.credentials.password, "s!2#xyz");
    assert.equal(result.credentials.origin, "https://student.example.com");
    assert.doesNotMatch(result.text, /123987|s!2#xyz/);
    assert.equal(privacy.containsCredentialAssignment(result.text), false);
    assert.equal(privacy.extractCredentialTask("Check attendance. " + line).task, "Check attendance.");
  }
  for (const task of ["Check GLA", "Check http://example.com", "Check https://one.example.com and https://two.example.com"]) {
    const result = privacy.prepareCredentialSafeMessage(task + ' Email: learner@example.com Password: "abc def"');
    assert.equal(result.credentials.origin, "");
    assert.equal(result.credentials.password, "abc def");
    assert.doesNotMatch(result.text, /learner|abc def/);
  }
});

test("a credentials-only reply can fill an existing card without a chat turn", () => {
  const text = "My username is private-user and my password is private-password";
  assert.equal(privacy.prepareCredentialSafeMessage(text).safe, false);
  const pair = privacy.extractBrowserCredentials(text);
  assert.equal(pair.username, "private-user");
  assert.equal(pair.password, "private-password");
  assert.equal(pair.origin, "");
});

test("ambiguous, repeated or unsupported secrets never become tasks or autofill", () => {
  for (const text of [
    "Check GLA Username: private Password: hidden and then report attendance",
    "Check GLA Username: private Password: hidden OTP: 765432",
    "Check GLA Username: private Password: hidden Username: private2 Password: hidden2",
    "Check GLA Username: private Password: " + "x".repeat(1025),
    "GLA my password is private",
    'Use {"username":"private","password":"hidden"}',
    "GLA OTP 924872",
    "Check GLA API_key=private",
  ]) {
    assert.equal(privacy.prepareCredentialSafeMessage(text).safe, false);
    assert.equal(privacy.extractBrowserCredentials(text), undefined);
    const messages = [{ role: "user", content: "Hi" }, { role: "assistant", content: text }, { role: "user", content: "Continue" }];
    assert.equal(validateAgentChatInput({ agentId, messages }), null);
  }
  for (const text of ["If login is required, pause.", "Email me the boarding pass tomorrow", "Reset my password"]) {
    assert.equal(privacy.prepareCredentialSafeMessage(text).redacted, false);
  }
});

test("private URL fields are removed before chat history and task context are validated", () => {
  const text = "Read the report at https://learner:secret@portal.example.com/reports?%74oken=private&term=current#sessionid=hidden.";
  const safe = privacy.prepareCredentialSafeMessage(text);
  assert.equal(safe.safe, true);
  assert.equal(safe.redacted, true);
  assert.match(safe.text, /https:\/\/portal\.example\.com\/reports\?term=current/);
  assert.doesNotMatch(safe.text, /learner|secret|token|private|sessionid|hidden/i);
  const validated = validateAgentChatInput({ agentId, messages: [{ role: "user", content: text }] });
  assert.equal(validated?.messages[0].content, safe.text);
});

test("server chat validation rejects raw labelled credentials before execution", () => {
  const body = { agentId, messages: [{ role: "user", content: "Check attendance. Password: private-value" }] };
  assert.equal(validateAgentChatInput(body), null);
  assert.ok(validateAgentChatInput({ ...body,
    messages: [{ role: "user", content: "Check attendance using the secure sign-in card." }] }));
});

test("the optional routine sign-in note persists with instructions and rejects credential values", () => {
  const instructions = "Fetch the daily attendance and verify the current term.";
  const note = "Use the agent's saved profile and pause for the sign-in card if required.";
  const saved = privacy.withRoutineSignInNote(instructions, note);
  assert.equal(privacy.routineSignInNote(saved), note);
  assert.equal(privacy.routineSignInNote(privacy.withRoutineSignInNote(saved, "")), "");
  const base = { name: "Attendance", goal: "Read attendance", instructions: saved,
    schedule: { frequency: "daily", startDate: "2030-12-01", time: "09:30", timezone: "Asia/Kolkata", days: [1], monthDay: null },
    tools: [], browser: { provider: "steel", maxActions: 28, timeoutSeconds: 300 } };
  assert.equal(routineDraftSchema.safeParse(base).success, true);
  assert.equal(routineDraftSchema.safeParse({ ...base,
    instructions: privacy.withRoutineSignInNote(instructions, "password: private-value") }).success, false);
  const binding = { scope: "Read attendance", websiteUrl: "https://portal.example.com", confirmation: { text: "Attendance" } };
  for (const input of [{ name: "student_id", value: "123987" }, { name: "password", value: "private" },
    { name: "details", value: "Username: private, password: private" }]) {
    assert.equal(routineDraftSchema.safeParse({ ...base, browser: { ...base.browser,
      binding: { ...binding, inputs: [{ ...input, source: "fixed" }] } } }).success, false);
  }
});
