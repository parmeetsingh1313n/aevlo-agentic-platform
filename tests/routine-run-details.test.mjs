import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const plain = value => JSON.parse(JSON.stringify(value));
const valid = () => ({ version: 1, steps: [{ name: "SLACK_SEND_MESSAGE", phase: "tool", status: "succeeded" }],
  evidence: [{ url: "https://example.com/receipt", detail: "Receipt 123 is visible." }],
  usage: { requests: 2, inputTokens: 20, outputTokens: 10, totalTokens: 30, coverage: "integration-model" },
  recovery: { status: "receipt-restored", reason: "The recorded browser receipt was restored." } });

test("run details accept measured steps and usage while rejecting unchecked nested data", () => {
  const { parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  assert.deepEqual(plain(parseRoutineRunDetails(valid())), valid());
  for (const bad of [{ ...valid(), version: 2 }, { ...valid(), privatePayload: "secret" },
    { ...valid(), steps: [{ ...valid().steps[0], arguments: "private" }] },
    { ...valid(), usage: { ...valid().usage, requests: -1 } },
    { ...valid(), usage: { ...valid().usage, inputTokens: 1.5 } },
    { ...valid(), usage: { ...valid().usage, coverage: "all-models" } },
    { ...valid(), recovery: { status: "retrying", reason: "Repeating the action." } }]) {
    assert.equal(parseRoutineRunDetails(bad), null);
  }
});

test("run details reject secret-bearing URLs and descriptions before client storage", () => {
  const { parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  for (const evidence of [{ url: "https://example.com/receipt?access_token=secret", detail: "Receipt is visible." },
    { url: "https://user:password@example.com/receipt", detail: "Receipt is visible." },
    { url: "javascript:alert(1)", detail: "Receipt is visible." },
    { url: "https://example.com/receipt", detail: "Authorization: Bearer private-token" }]) {
    assert.equal(parseRoutineRunDetails({ ...valid(), evidence: [evidence] }), null);
  }
});

test("detail builder redacts recognizable credentials and omits raw execution payloads", () => {
  const { buildRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  const result = buildRoutineRunDetails({ ...valid(), privatePayload: "not retained", steps: [{ ...valid().steps[0], arguments: "private" }],
    evidence: [{ url: "https://example.com/receipt?access_token=private#secret", detail: "Receipt shown; password=hunter2; Authorization: Bearer private-token" }],
    recovery: { status: "interrupted", reason: "Worker stopped; api_key=private-key" } });
  assert.equal(result.evidence[0].url, "https://example.com/receipt");
  assert.equal(result.steps[0].arguments, undefined);
  assert.equal(result.privatePayload, undefined);
  assert.doesNotMatch(JSON.stringify(result), /hunter2|private-token|private-key|access_token|not retained/);
  assert.match(result.evidence[0].detail, /redacted/i);
});

test("history metadata rejects natural-language secrets and redacts credential URL paths", () => {
  const { buildRoutineRunDetails, parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  for (const detail of ["Your password is hunter2 and OTP is 123456.", "Sign in with username alice and password hunter2.",
    "API key sk-private was used."]) {
    assert.equal(parseRoutineRunDetails({ ...valid(), evidence: [{ url: "https://example.com/receipt", detail }] }), null);
    assert.equal(parseRoutineRunDetails({ ...valid(), recovery: { status: "interrupted", reason: detail } }), null);
    const result = buildRoutineRunDetails({ ...valid(), evidence: [{ url: "https://example.com/receipt", detail }],
      recovery: { status: "interrupted", reason: detail } });
    assert.ok(parseRoutineRunDetails(result));
    assert.doesNotMatch(JSON.stringify(result), /hunter2|123456|alice|sk-private/);
  }
  for (const url of ["https://example.com/reset/hunter2", "https://example.com/%72eset/hunter2", "https://example.com/auth/token/hunter2"]) {
    assert.equal(parseRoutineRunDetails({ ...valid(), evidence: [{ url, detail: "Receipt is visible." }] }), null);
    const result = buildRoutineRunDetails({ ...valid(), evidence: [{ url, detail: `Receipt is visible at ${url}` }] });
    assert.equal(result.evidence[0].url, "https://example.com/");
    assert.doesNotMatch(JSON.stringify(result), /hunter2|%72eset/);
  }
});

test("history rejects bare credentials", () => {
  const { buildRoutineRunDetails, parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  for (const detail of ["Sign in with session abc123 and read the report.", "Sign in with token abc123 and read the report."]) {
    assert.equal(parseRoutineRunDetails({ ...valid(), evidence: [{ url: "https://example.com/receipt", detail }] }), null);
    assert.doesNotMatch(JSON.stringify(buildRoutineRunDetails({ ...valid(), evidence: [{ url: "https://example.com/receipt", detail }] })), /abc123/);
  }
});

test("history rejects deeply encoded reset URLs", () => {
  const { buildRoutineRunDetails, parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  const url = "https://example.com/%25252572eset/abc123";
  assert.equal(parseRoutineRunDetails({ ...valid(), evidence: [{ url, detail: "Receipt is visible." }] }), null);
  const result = buildRoutineRunDetails({ ...valid(), evidence: [{ url, detail: `Receipt is visible at ${url}` }] });
  assert.equal(result.evidence[0].url, "https://example.com/");
  assert.doesNotMatch(JSON.stringify(result), /abc123|2525/);
});

test("detail builder keeps bounded step results and reports omitted steps", () => {
  const { buildRoutineRunDetails, parseRoutineRunDetails } = loadModule("lib/routine-run-details.ts");
  const steps = Array.from({ length: 40 }, (_, index) => ({ name: `SLACK_STEP_${index}`, phase: "tool", status: "succeeded" }));
  const result = buildRoutineRunDetails({ steps, evidence: Array.from({ length: 12 }, () => valid().evidence[0]) });
  assert.equal(result.steps.length, 32);
  assert.equal(result.omittedSteps, 8);
  assert.equal(result.evidence.length, 8);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 65_536);
  assert.equal(parseRoutineRunDetails({ ...valid(), steps }), null);
  assert.equal(parseRoutineRunDetails({ ...valid(), evidence: Array.from({ length: 9 }, () => valid().evidence[0]) }), null);
});

const run = () => ({ runId: "11111111-1111-4111-8111-111111111111", routineId: "22222222-2222-4222-8222-222222222222",
  agentId: "33333333-3333-4333-8333-333333333333", status: "succeeded", trigger: "manual", name: "Daily note",
  scheduledFor: "2030-01-07T09:00:00.000Z", createdAt: "2030-01-07T09:00:00.000Z", startedAt: null, finishedAt: null,
  response: "Delivered.", error: null, code: null });

test("run summaries preserve legacy receipts and expose only checked detail fields", () => {
  const { parseRoutineRun } = loadModule("lib/routine-run-validation.ts");
  assert.ok(parseRoutineRun(run()));
  assert.equal(parseRoutineRun({ ...run(), details: null }).details, null);
  const checked = parseRoutineRun({ ...run(), details: valid(), definition: { instructions: "private" }, userEmail: "private@example.com" });
  assert.deepEqual(plain(checked.details), valid());
  assert.equal(checked.definition, undefined);
  assert.equal(checked.userEmail, undefined);
  assert.equal(parseRoutineRun({ ...run(), details: { ...valid(), privatePayload: "secret" } }), null);
});

test("malformed nested run details preserve the last verified history snapshot", async () => {
  const { createRoutineRunsController } = loadModule("lib/routine-runs-client.ts");
  let rows = [{ ...run(), details: valid() }];
  const controller = createRoutineRunsController(run().agentId, { now: () => Date.parse("2030-01-07T10:00:00.000Z"),
    fetcher: async () => Response.json({ runs: rows }) });
  await controller.refresh();
  rows = [{ ...run(), details: { ...valid(), steps: [{ name: "bad", phase: "tool", status: "completed" }] } }];
  await controller.refresh();
  assert.match(controller.getSnapshot().error, /verified/);
  assert.deepEqual(plain(controller.getSnapshot().runs[0].details), valid());
  controller.dispose();
});
