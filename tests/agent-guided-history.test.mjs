import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { formatInteractionAnswers } = loadModule("lib/agent-interaction.ts");
const { createEmailRouting } = loadModule("lib/agent-email-safety.ts");

for (const scenario of [
  { name: "Gmail", request: "Send an Attri quotation request from Gmail.", prompt: "Who should receive it?", inputType: "email", destination: "Sujal.Quotations+Attri@example.test", details: "Attri shoes: comfort, long life, and a broad collection.\nAsk Sujal for the aesthetic advertisement price and timeline." },
  { name: "GitHub", request: "Create an issue to track Attri campaign work.", prompt: "Which repository should I use?", inputType: "text", destination: "Attri-Shoes/Marketing.Campaigns", details: "Title: Plan Attri launch\nDescription: Track the aesthetic ad brief, comfort claims, durable shoe range, and agency quotation." },
  { name: "Slack", request: "Post the Attri launch brief to Slack.", prompt: "Which channel should I use?", inputType: "text", destination: "#attri-brand-launch", details: "Attri launch team: please review comfort, durability, and collection coverage.\nKeep #attri-brand-launch as the campaign channel." },
]) {
  test(`${scenario.name} guided destination and inline payload survive later rounds and a retry without another intake`, async () => {
    const requests = [];
    const session = createAgentChatSession("11111111-1111-4111-8111-111111111111", (url, options) =>
      new Promise((resolve) => requests.push({ url, options, resolve })));
    assert.equal(session.send(scenario.request), true);
    const destination = { id: "destination-round", questions: [{ id: "destination", prompt: scenario.prompt, mode: "single", options: [], inputType: scenario.inputType }] };
    requests[0].resolve(Response.json({ response: "Choose the destination.", interaction: destination }));
    await setImmediate();
    const destinationAnswer = formatInteractionAnswers(destination, [{ questionId: "destination", optionIds: [], customText: scenario.destination }]);
    assert.equal(session.send(destinationAnswer), true);
    const payload = { id: "payload-round", questions: [{ id: "content", prompt: "What should the campaign content include?", mode: "single", inputType: "textarea", options: [
      { id: "points", label: "Provide key points", requiresText: true }, { id: "draft", label: "Help me draft" },
    ] }] };
    requests[1].resolve(Response.json({ response: "Add the content.", interaction: payload }));
    await setImmediate();
    assert.equal(formatInteractionAnswers(payload, [{ questionId: "content", optionIds: ["points"], customText: "" }]), null);
    const contentAnswer = formatInteractionAnswers(payload, [{ questionId: "content", optionIds: ["points"], customText: scenario.details }]);
    assert.equal(session.send(contentAnswer), true);
    const sentBody = requests[2].options.body;
    const history = JSON.parse(sentBody).messages;
    assert.deepEqual(history.map(({ role }) => role), ["user", "assistant", "user", "assistant", "user"]);
    assert.equal(history[0].content, scenario.request);
    assert.equal(history[2].content, destinationAnswer);
    assert.ok(history[2].content.endsWith(`My answer: ${scenario.destination}`));
    assert.ok(history[4].content.endsWith(`My answer: ${scenario.details}`));
    assert.match(history[3].content, /Add details in your answer/);
    if (scenario.inputType === "email") {
      const routing = createEmailRouting(history);
      assert.ok(!JSON.stringify(routing.messages).includes(scenario.destination));
      assert.match(routing.instructions, /A known alias satisfies the recipient requirement/);
      assert.equal(routing.restoreText("AEVLO_EMAIL_1"), scenario.destination);
      assert.equal(JSON.parse(routing.restoreArguments(JSON.stringify({ recipient_email: "AEVLO_EMAIL_1" }))).recipient_email, scenario.destination);
    }
    requests[2].resolve(Response.json({ error: "The model was unavailable before dispatch.", retryable: true }, { status: 503 }));
    await setImmediate();
    assert.equal(session.getSnapshot().retryable, true);
    assert.equal(session.retry(), true);
    const { requestId: originalRequestId, ...originalContext } = JSON.parse(sentBody);
    const { requestId: retryRequestId, ...retryContext } = JSON.parse(requests[3].options.body);
    assert.deepEqual(retryContext, originalContext, "A retry must preserve every guided answer and destination.");
    assert.match(retryRequestId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    assert.notEqual(retryRequestId, originalRequestId, "Each cancellable attempt needs its own request ID.");
    requests[3].resolve(Response.json({ response: "The supplied details are ready." }));
    await setImmediate();
    assert.equal(session.getSnapshot().error, "");
    assert.equal(session.getSnapshot().messages.length, 6);
    session.cancel();
  });
}

test("successive guided rounds keep the original destination, attendees, typed timing and actual brief in one conversation", async () => {
  const requests = [];
  const session = createAgentChatSession("11111111-1111-4111-8111-111111111111", (url, options) =>
    new Promise((resolve) => requests.push({ url, options, resolve })));
  const original = "Create an Attri launch review on my Marketing calendar and invite sujal@example.test. I will provide the timing and agenda.";
  assert.equal(session.send(original), true);
  const timing = { id: "timing-round", questions: [
    { id: "date", prompt: "On which date?", mode: "single", options: [], inputType: "date" },
    { id: "start", prompt: "At what local start time?", mode: "single", options: [], inputType: "time" },
  ] };
  requests[0].resolve(Response.json({ response: "Provide the timing.", interaction: timing }));
  await setImmediate();
  assert.equal(session.getSnapshot().messages.at(-1).interaction.questions[0].inputType, "date");
  const timingAnswer = formatInteractionAnswers(timing, [
    { questionId: "date", optionIds: [], customText: "2026-12-01" },
    { questionId: "start", optionIds: [], customText: "16:30" },
  ]);
  assert.equal(session.send(timingAnswer), true);
  const brief = { id: "brief-round", questions: [{
    id: "agenda", prompt: "What should the agenda include?", mode: "single", inputType: "textarea", options: [
      { id: "points", label: "Provide key points", requiresText: true }, { id: "draft", label: "Help me draft" },
    ],
  }] };
  requests[1].resolve(Response.json({ response: "Provide the agenda.", interaction: brief }));
  await setImmediate();
  assert.equal(formatInteractionAnswers(brief, [{ questionId: "agenda", optionIds: ["points"], customText: "" }]), null);
  const details = "Discuss comfort, durability, and the full shoe collection. Ask for an advertisement quotation.";
  const briefAnswer = formatInteractionAnswers(brief, [{ questionId: "agenda", optionIds: ["points"], customText: details }]);
  assert.equal(session.send(briefAnswer), true);
  const history = JSON.parse(requests[2].options.body).messages;
  assert.equal(history.length, 5);
  assert.equal(history[0].content, original);
  assert.equal(history[2].content, timingAnswer);
  assert.equal(history[4].content, briefAnswer);
  assert.match(history[1].content, /YYYY-MM-DD/);
  assert.match(history[1].content, /HH:mm/);
  assert.match(history[3].content, /Add details in your answer/);
  assert.ok(history[4].content.includes(details));
  requests[2].resolve(Response.json({ response: "The supplied details are ready." }));
  await setImmediate();
  assert.equal(session.getSnapshot().error, "");
  session.cancel();
});
