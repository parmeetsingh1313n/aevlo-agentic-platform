import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { routineScheduleSchema, nativeRoutineDraftSchema, resolveToolSuggestions, parseRoutineProposal, parseDisplaySuggestions, validTimezone } = loadModule("lib/agent-routine.ts");
const { parseAgentReply } = loadModule("lib/agent-response.ts");
const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const catalog = [{ slug: "slack", name: "Slack", description: "Work with messages and channels", category: "Communication", isActive: true },
  { slug: "gmail", name: "Gmail", description: "Read email", category: "Communication", isActive: false }];
const schedule = { frequency: "weekly", startDate: "2028-02-29", time: "08:00", timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], monthDay: null };
const draft = { name: "Weekday greeting", goal: "Greet the team each weekday", instructions: "Send Good morning to Slack channel #team.", schedule,
  tools: [{ slug: "slack", reason: "Deliver the greeting to the team channel." }] };
const envelope = { response: "Review this routine draft.", routine: draft };

test("schedule contract accepts the four supported local-time frequencies and real leap dates", () => {
  for (const candidate of [schedule, { ...schedule, frequency: "daily", days: [0, 1, 2, 3, 4, 5, 6] },
    { ...schedule, frequency: "once", days: [] }, { ...schedule, frequency: "monthly", days: [], monthDay: 31 }]) {
    assert.equal(routineScheduleSchema.safeParse(candidate).success, true);
  }
  assert.equal(validTimezone("UTC"), true);
  assert.equal(validTimezone("America/New_York"), true);
});

test("schedule contract rejects impossible dates, times, zones, duplicate days and conflicting frequency fields", () => {
  const invalid = [
    { startDate: "2027-02-29" }, { startDate: "2028-02-30" }, { startDate: "2028-13-01" }, { startDate: "2028-01-00" },
    { startDate: "28-02-29" }, { time: "24:00" }, { time: "08:60" }, { time: "8:00" }, { timezone: "Invalid/Zone" },
    { days: [] }, { days: [1, 1] }, { days: [7] }, { days: [1.5] }, { monthDay: 1 },
    { frequency: "once" }, { frequency: "monthly", days: [], monthDay: null }, { frequency: "monthly", days: [], monthDay: 32 },
    { isActive: true },
  ];
  for (const fields of invalid) assert.equal(routineScheduleSchema.safeParse({ ...schedule, ...fields }).success, false, JSON.stringify(fields));
  for (const zone of ["", "Invalid/Zone", "x".repeat(101)]) assert.equal(validTimezone(zone), false);
});

test("server resolves only unique active catalog suggestions and supplies their identity metadata", () => {
  const expected = [{ ...draft.tools[0], name: catalog[0].name, description: catalog[0].description }];
  assert.deepEqual(plain(resolveToolSuggestions(draft.tools, catalog)), expected);
  for (const suggestions of [[...draft.tools, ...draft.tools], [{ slug: "gmail", reason: "Read email" }],
    [{ slug: "unknown", reason: "Invented tool" }], [{ ...draft.tools[0], name: "Forged name", connected: true }]]) {
    assert.equal(resolveToolSuggestions(suggestions, catalog), null);
  }
});

test("routine and direct suggestion envelopes receive server IDs and catalog metadata, with no execution or persistence claims", () => {
  const reply = parseAgentReply(JSON.stringify(envelope), catalog);
  assert.match(reply.routine.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(plain(reply.routine.tools), [{ ...draft.tools[0], name: "Slack", description: catalog[0].description }]);
  assert.equal(parseRoutineProposal(reply.routine)?.name, draft.name);
  assert.deepEqual(Object.keys(reply).sort(), ["response", "routine"]);
  const tools = parseAgentReply(JSON.stringify({ response: "Connect Slack to continue.", suggestedTools: draft.tools }), catalog);
  assert.deepEqual(plain(tools.suggestedTools), plain(reply.routine.tools));
  assert.deepEqual(plain(parseDisplaySuggestions(tools.suggestedTools)), plain(reply.routine.tools));
});

test("invalid model drafts and forged integration access fail without returning controls", () => {
  const invalid = [
    { ...envelope, routine: { ...draft, id: "model-invented-id" } },
    { ...envelope, routine: { ...draft, name: "x".repeat(121) } },
    { ...envelope, routine: { ...draft, goal: "x".repeat(1001) } },
    { ...envelope, routine: { ...draft, instructions: "x".repeat(4001) } },
    { ...envelope, routine: { ...draft, schedule: { ...schedule, startDate: "2027-02-29" } } },
    { ...envelope, routine: { ...draft, tools: [...draft.tools, ...draft.tools] } },
    { ...envelope, routine: { ...draft, tools: [{ slug: "gmail", reason: "Inactive" }] } },
    { response: "Connect Slack", suggestedTools: [] },
    { response: "Connect Slack", suggestedTools: [{ ...draft.tools[0], redirectUrl: "https://attacker.test" }] },
    { ...envelope, isActive: true }, { ...envelope, response: " " },
  ];
  for (const value of invalid) assert.throws(() => parseAgentReply(JSON.stringify(value), catalog), (error) => error instanceof AgentChatError && error.status === 502);
  const good = parseAgentReply(JSON.stringify(envelope), catalog).routine;
  for (const changed of [{ ...good, isActive: true }, { ...good, tools: [{ ...good.tools[0], connected: true }] },
    { ...good, schedule: { ...schedule, days: [1, 1] } }]) assert.equal(parseRoutineProposal(changed), null);
});

test("native parsing supplies only empty defaults and still rejects missing meaningful schedule choices", () => {
  const withoutTools = { ...draft };
  delete withoutTools.tools;
  const withoutMonthDay = { ...schedule };
  delete withoutMonthDay.monthDay;
  const parsed = nativeRoutineDraftSchema.parse({ ...withoutTools, schedule: withoutMonthDay });
  assert.deepEqual(plain(parsed.tools), []);
  assert.equal(parsed.schedule.monthDay, null);
  const once = nativeRoutineDraftSchema.parse({ ...withoutTools, schedule: { frequency: "once", startDate: schedule.startDate, time: schedule.time, timezone: schedule.timezone } });
  assert.deepEqual(plain(once.schedule.days), []);
  for (const candidate of [{ ...withoutTools, schedule: { ...withoutMonthDay, frequency: "monthly", days: [] } },
    { ...withoutTools, schedule: { frequency: "weekly", startDate: schedule.startDate, time: schedule.time, timezone: schedule.timezone } },
    { ...withoutTools, schedule: { frequency: "once", time: schedule.time, timezone: schedule.timezone } }]) {
    assert.equal(nativeRoutineDraftSchema.safeParse(candidate).success, false);
  }
  assert.throws(() => parseAgentReply(JSON.stringify({ response: envelope.response, routine: { ...withoutTools, schedule: withoutMonthDay } }), catalog), (error) => error instanceof AgentChatError);
});

test("only access suggestions can request continuation and model-authored authority is rejected", () => {
  const pending = { response: "Connect Slack to send the confirmed message.", suggestedTools: draft.tools, resumeAfterConnection: true };
  assert.equal(parseAgentReply(JSON.stringify(pending), catalog).resumeAfterConnection, true);
  for (const invalid of [{ ...envelope, resumeAfterConnection: true }, { ...pending, resumeAfterConnection: "true" },
    { ...pending, continuation: { id: "invented", requiredTools: ["slack"] } },
    { response: "Continue", resumeAfterConnection: true, routine: draft }]) {
    assert.throws(() => parseAgentReply(JSON.stringify(invalid), catalog), (error) => error instanceof AgentChatError && error.status === 502);
  }
});
