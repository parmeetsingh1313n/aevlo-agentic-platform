import assert from "node:assert/strict";
import { loadModule } from "../tests/helpers/load-ts-module.mjs";
import { startLocalAi } from "./ai-local.mjs";

const local = await startLocalAi({ smoke: true });
try {
  process.env.AI_SERVICE_URL = local.url;
  process.env.AEVLO_AI_TOKEN = local.token;
  const { assessAgentTask } = loadModule("lib/agent-task-assessment.ts");
  const { evaluateMonitorWithAI } = loadModule("lib/website-monitor-model.ts");
  const signal = AbortSignal.timeout(20000);
  const { parseKnowledge } = loadModule("lib/knowledge-parser.ts");
  const upload = { filename: "handbook.md", mediaType: "text/markdown",
    data: Buffer.from("  Ａttendance  policy\r\n\r\nपरीक्षा\n" + "A long sentence. ".repeat(150)).toString("base64") };
  const parsed = await parseKnowledge(upload, signal);
  assert.equal(parsed.sourceType, "markdown");
  assert.ok(parsed.chunks.length > 1);
  assert.ok(parsed.chunks[0].content.startsWith("Attendance policy\n\nपरीक्षा"));
  assert.equal((await parseKnowledge(upload, signal)).contentHash, parsed.contentHash);
  await assert.rejects(parseKnowledge({ ...upload, filename: "file.pdf", mediaType: "application/pdf" }, signal), { status: 422 });
  const { answerKnowledge } = loadModule("lib/knowledge-answer.ts");
  const evidence = await answerKnowledge("Attendance?", parsed.chunks.map((chunk, i) => ({
    ...chunk, documentId: "11111111-1111-4111-8111-111111111111", title: upload.filename,
    chunkIndex: i, score: 1,
  })), signal);
  assert.equal(evidence.answer, "Evidence found.");
  assert.ok(evidence.citations[0].startChar >= parsed.chunks[0].metadata.startChar);
  console.log("Passed: Python ingestion, Unicode normalization, duplicate hashing and invalid PDF rejection.");
  const result = await assessAgentTask([{ role: "user", content: "Continue in Steel and email the table." }], {
    tools: [{ type: "function", name: "send_mail", description: "Send email" }],
    catalog: [{ slug: "gmail", name: "Gmail", category: "Email", description: "Mail", isActive: true }],
    readiness: [{ slug: "gmail", enabled: true, connection: "ready" }],
    liveBrowser: "steel", activeTask: { mode: "steel", summary: "Read the table" }, steering: true,
    savedMemories: [{ category: "preference", text: "Use a table.", pinned: true }],
    browserAvailability: { steel: true, playwright: false },
  }, signal);
  assert.deepEqual(structuredClone(result), { kind: "task", matchingTools: ["send_mail"], summary: "Collect and send",
    requestedMode: "steel", requiresBrowser: true, prefersConnectedTools: true, continuesTask: true });
  const baseline = { observedAt: "2026-01-01T00:00:00Z", complete: true, authenticationVerified: true,
    records: [], emptyConfirmed: true, url: "https://example.test" };
  const current = { ...baseline, observedAt: "2026-01-03T00:00:00Z", emptyConfirmed: undefined,
    records: [{ id: "text:A", values: { name: "A", status: "open", price: 25, due: "2026-01-02T00:00:00Z" } }] };
  for (const watch of [{ type: "new-records" }, { type: "threshold", field: "price", operator: "lte", value: 30 },
    { type: "status-transition", field: "status", from: "closed", to: "open" },
    { type: "section-change", fields: ["name"] }, { type: "overdue", field: "due", graceMinutes: 5 }]) {
    const config = { watch, evaluation: { mode: "ai", instructions: "Report changes" }, notification: { tools: ["gmail"] } };
    const evaluation = await evaluateMonitorWithAI(config, baseline, current, signal);
    assert.equal(evaluation.message, watch.type);
    assert.equal(evaluation.matched, true);
    assert.equal((await evaluateMonitorWithAI(config, null, current, signal)).matched, false);
  }
  console.log("Passed: TypeScript callers → FastAPI → synthetic Responses, mixed routing, five rules and silent baselines.");
} finally {
  local.stop();
  assert.equal(await local.closed, 0);
}
