import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createAgentChatSession } = loadModule("hooks/use-agent-chat.ts");
const { createAgentChatHandler } = loadModule("lib/agent-chat-api.ts");
const { createAgentExecutor } = loadModule("lib/agent-sdk.ts");
const { createAgentRoutinesHandlers } = loadModule("lib/agent-routines-api.ts");
const { createAgentRoutinesController } = loadModule("lib/agent-routines-client.ts");
const { formatInteractionAnswers } = loadModule("lib/agent-interaction.ts");

function settled(session) {
  if (!session.getSnapshot().pending) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { unsubscribe(); reject(new Error("The local edit flow did not settle.")); }, 5000);
    const unsubscribe = session.subscribe(() => {
      if (!session.getSnapshot().pending) { clearTimeout(timeout); unsubscribe(); resolve(); }
    });
  });
}

test("guided rename flows through the real chat SDK and update API without losing the recipient or rescheduling", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const routineId = "22222222-2222-4222-8222-222222222222";
  const recipient = "Sujal.Campaign+Attri@example.test";
  const catalog = [{ slug: "gmail", name: "Gmail", description: "Read and organize email", category: "Communication", isActive: true }];
  const agent = { agentId, name: "Marketing Agent", description: "Help with marketing work.", tools: ["gmail"], composioSessionId: null };
  const original = { routineId, agentId, name: "Send Attri branding quotation request to Sujal", goal: "Request an Attri ad quotation.",
    instructions: `Send exactly one email to ${recipient}. Ask Sujal to quote an aesthetic Attri shoe ad highlighting comfort, durability, and a broad category. Do not follow up.`,
    schedule: { frequency: "once", startDate: "2026-11-29", time: "17:22", timezone: "Asia/Kolkata", days: [], monthDay: null },
    tools: ["gmail"], isActive: false, nextRunAt: null, createdAt: new Date("2026-11-29T10:00:00Z"), version: "42" };
  let stored = structuredClone(original);
  let modelRequests = 0;
  let updates = 0;
  const getSession = async () => ({ user: { email: "owner@example.test" } });
  const execute = createAgentExecutor({ getApiKey: () => "fixture-server-key",
    getModelConfig: () => ({ model: "hy4", baseURL: "https://api.hcnsec.cn/v1", api: "chat_completions" }),
    fetch: async (url, init) => {
    assert.equal(new URL(url).href, "https://api.hcnsec.cn/v1/chat/completions");
    modelRequests++;
    const payload = await new Request(url, init).json();
    assert.equal(payload.model, "hy4");
    const system = payload.messages[0].content;
    assert.ok(!JSON.stringify(payload).includes(recipient), "Private routing values stay out of model input.");
    const alias = system.match(/AEVLO_EMAIL_\d+/)?.[0];
    assert.ok(alias, "The saved recipient has server-owned routing authority in a new edit history.");
    assert.match(JSON.stringify(payload.messages), /Name changed to Garvit/);
    assert.deepEqual(payload.tools.map(({ function: item }) => item.name).sort(), ["propose_routine", "request_user_input", "suggest_tools"]);
    const revised = { name: "Garvit", goal: original.goal, instructions: original.instructions.replace(recipient, alias),
      schedule: original.schedule, tools: [{ slug: "gmail", reason: "Send the quotation request." }] };
    return Response.json({ id: "chatcmpl-edit-fixture", object: "chat.completion", created: 1, model: "hy4",
      choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "rename", type: "function",
        function: { name: "propose_routine", arguments: JSON.stringify(revised) } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
  } });
  const chatHandler = createAgentChatHandler({ getSession, get: async () => agent, getRoutine: async () => stored,
    getCatalog: async () => catalog, getTools: async () => assert.fail("Editing must not load external executables."), execute });
  const routinesHandlers = createAgentRoutinesHandlers({ getSession, getAgent: async () => agent, catalog: async () => catalog,
    list: async () => [stored], get: async () => stored, readiness: async () => [{ slug: "gmail", enabled: true, connection: "ready" }],
    create: async () => assert.fail("A rename cannot create a second routine."), delete: async () => assert.fail("A rename cannot delete a routine."),
    nextRun: () => assert.fail("An unchanged elapsed schedule must not be recomputed."), now: () => new Date("2026-11-29T12:30:00Z"),
    update: async (input, owner, nextRunAt) => {
      updates++;
      assert.equal(owner, "owner@example.test");
      assert.equal(input.routineId, routineId);
      assert.equal(input.expectedVersion, "42");
      assert.equal(nextRunAt, undefined, "Keep the persisted next-run state.");
      stored = { ...stored, ...input.routine, version: "43" };
      return stored;
    } });
  const fetcher = async (url, init) => {
    const request = new Request(`https://workspace.test${url}`, init);
    if (new URL(request.url).pathname === "/api/agent/chat") return chatHandler(request);
    assert.equal(new URL(request.url).pathname, "/api/agent/routines");
    return routinesHandlers[request.method](request);
  };
  const chat = createAgentChatSession(agentId, fetcher);
  const records = createAgentRoutinesController(agentId, fetcher);
  assert.equal(chat.editRoutine(routineId), true);
  await settled(chat);
  assert.equal(modelRequests, 0, "Opening the guided editor is local and immediate.");
  const interaction = chat.getSnapshot().messages.at(-1).interaction;
  const answers = formatInteractionAnswers(interaction, [{ questionId: "routine_changes", optionIds: ["name_goal"], customText: "Name changed to Garvit" }]);
  assert.ok(answers);
  assert.equal(chat.send(answers), true);
  await settled(chat);
  const proposal = chat.getSnapshot().messages.at(-1).routine;
  assert.equal(chat.getSnapshot().error, "");
  assert.equal(proposal.name, "Garvit");
  assert.equal(proposal.instructions, original.instructions);
  assert.deepEqual(JSON.parse(JSON.stringify(proposal.schedule)), original.schedule);
  assert.deepEqual(JSON.parse(JSON.stringify(proposal.edit)), { routineId, expectedVersion: "42" });
  assert.equal(updates, 0, "Reviewing a draft cannot save it.");
  await records.refresh();
  assert.equal(await records.save(proposal), true, records.getSnapshot().error);
  assert.equal(updates, 1);
  assert.equal(stored.name, "Garvit");
  assert.equal(stored.instructions, original.instructions);
  assert.equal(stored.goal, original.goal);
  assert.equal(stored.isActive, original.isActive);
  assert.equal(stored.nextRunAt, original.nextRunAt);
  assert.equal(modelRequests, 1);
  assert.equal(await records.save(proposal), true);
  assert.equal(updates, 1, "A repeated Save cannot repeat the update.");
  chat.cancel(); records.dispose();
});
