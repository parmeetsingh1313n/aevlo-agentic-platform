import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";

const enabled = process.env.AEVLO_CHAT_HISTORY_DATABASE_TEST === "1";
if (enabled) { const { default: env } = await import("@next/env"); env.loadEnvConfig(process.cwd(), true); }
const schema = loadModule("db/schema.ts"), history = loadModule("db/agent-chat-history.ts");
const continuations = loadModule("db/agent-continuations.ts");
const { parseChatHistorySnapshot, HISTORY_RETENTION_MS, CHAT_PENDING_TIMEOUT_MS } = loadModule("lib/agent-chat-history.ts");
const { getPreviewMessageContent } = loadModule("lib/agent-preview.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

test("installed chat migration preserves one row, ownership, reloads, revision locks, routine results and retention", {
  skip: !enabled && "Set AEVLO_CHAT_HISTORY_DATABASE_TEST=1 to verify the configured PostgreSQL database.",
  timeout: 180_000,
}, async (t) => {
  assert.ok(process.env.DATABASE_URL);
  const { db } = loadModule("db/index.ts"); t.after(() => db.$client.end());
  const namespace = "ae_chat_fixture_" + randomUUID().replaceAll("-", "");
  assert.match(namespace, /^ae_chat_fixture_[a-f0-9]{32}$/);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const statements = [];
  for (const entry of journal.entries) {
    const source = (await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8")).replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(source, /"public"\s*\./);
    for (const statement of source.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
      assert.match(statement, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i); statements.push(statement);
    }
  }
  const rollback = new Error("Rollback isolated chat fixture namespace");
  const agentId = randomUUID(), otherAgent = randomUUID(), email = `chat-${randomUUID()}@example.invalid`;
  const now = new Date("2030-01-10T12:00:00Z"), userText = "Summarize this supplied fixture.";
  await assert.rejects(db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    for (const statement of statements) await transaction.execute(sql.raw(statement));
    await transaction.insert(schema.users).values({ email });
    await transaction.insert(schema.agentConfig).values([{ agentId, userEmail: email, name: "Chat fixture", agentImage: "fixture" },
      { agentId: otherAgent, userEmail: email, name: "Other fixture", agentImage: "fixture" }]);
    const load = () => history.getAgentChatHistory(email, agentId, now, transaction);
    const initial = await load(); assert.equal(initial.messages.length, 0);
    const requestId = randomUUID(), input = { agentId, timezone: "UTC", historyRevision: initial.revision, requestId,
      messages: [{ role: "user", content: userText }] };
    const reserved = await history.reserveAgentChatTurn(email, input, now, transaction);
    assert.equal(reserved.history.pending, true); assert.equal((await load()).messages[0].text, userText);
    await assert.rejects(history.reserveAgentChatTurn(email, input, now, transaction), (e) => e.status === 409 && e.history.pending);
    const runId = randomUUID();
    const routine = await history.appendRoutineChatResult(email, agentId, runId, "Background fixture delivered to Slack and saved here.", "Morning brief", now, transaction);
    assert.equal(routine.messages.length, 2); assert.ok(parseChatHistorySnapshot(routine));
    assert.equal((await history.appendRoutineChatResult(email, agentId, runId, "Duplicate", "Morning brief", now, transaction)).messages.length, 2);
    const reply = { response: "Choose a source.", interaction: { id: randomUUID(), questions: [{ id: "source", prompt: "Which source?", mode: "single",
      options: [{ id: "notes", label: "Notes" }, { id: "report", label: "Report" }] }] } };
    const finished = await history.finishAgentChatTurn(email, agentId, requestId, reply, now, transaction);
    assert.equal(finished.pending, false); assert.ok(parseChatHistorySnapshot(finished));
    assert.deepEqual(plain((await load()).messages.at(-1).interaction), reply.interaction);
    const replay = await history.reserveAgentChatTurn(email, input, now, transaction);
    assert.deepEqual(plain(replay.replay), reply); assert.equal(replay.history.messages.length, 3);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...input, requestId: randomUUID() }, now, transaction), (e) => e.status === 409);
    await assert.rejects(history.getAgentChatHistory("other@example.invalid", agentId, now, transaction), (e) => e.status === 404);
    assert.equal((await history.getAgentChatHistory(email, otherAgent, now, transaction)).messages.length, 0);
    const model = finished.messages.filter((m) => !m.source).map((m) => ({ role: m.role, content: getPreviewMessageContent(m) }));
    const secondId = randomUUID();
    const next = await history.reserveAgentChatTurn(email, { ...input, historyRevision: finished.revision, requestId: secondId,
      messages: [...model, { role: "user", content: "Use the notes." }] }, now, transaction);
    const cleared = await history.clearAgentChatHistory(email, agentId, next.history.revision, now, transaction);
    assert.equal(cleared.messages.length, 0);
    assert.equal((await history.finishAgentChatTurn(email, agentId, secondId, { response: "Late reply" }, now, transaction)).messages.length, 0,
      "A cleared generation must never be resurrected by an old worker reply.");
    await assert.rejects(history.clearAgentChatHistory(email, agentId, next.history.revision, now, transaction), (e) => e.status === 409);
    const accessId = randomUUID(), accessContext = { messages: [{ role: "user", content: userText }], timezone: "UTC", requiredTools: ["gmail"] };
    await history.reserveAgentChatTurn(email, { ...input, historyRevision: cleared.revision, requestId: accessId }, now, transaction);
    const accessReply = { response: "Connect Gmail to continue.", suggestedTools: [{ slug: "gmail", name: "Gmail", description: "Email", reason: "Complete the request." }] };
    await assert.rejects(history.finishAgentChatTurn(email, agentId, accessId, { ...accessReply, response: "" }, now, transaction, accessContext), (e) => e.status === 502);
    assert.equal((await transaction.select().from(schema.agentContinuations).where(eq(schema.agentContinuations.agentId, agentId))).length, 0,
      "A rejected display reply must roll back its newly created continuation context.");
    const waiting = await history.finishAgentChatTurn(email, agentId, accessId, accessReply, now, transaction, accessContext);
    assert.ok(waiting.waitingForTools); assert.ok(parseChatHistorySnapshot(waiting));
    assert.deepEqual(plain(await continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction)), accessContext);
    const obsolete = await history.finishAgentChatTurn(email, agentId, secondId, accessReply, now, transaction, { ...accessContext, requiredTools: ["slack"] });
    assert.equal(obsolete.revision, waiting.revision);
    assert.deepEqual(plain(await continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction)), accessContext,
      "A cleared turn's late access reply must not overwrite the newer waiting context.");
    const accessRows = await transaction.select().from(schema.agentContinuations).where(eq(schema.agentContinuations.agentId, agentId));
    assert.equal(accessRows.length, 1); assert.equal(accessRows[0].id, waiting.waitingForTools.id);
    const afterWaiting = await history.clearAgentChatHistory(email, agentId, waiting.revision, now, transaction);
    assert.equal(await continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction), null,
      "Clearing revokes the waiting context in the same transaction as its history tombstone.");
    const pendingId = randomUUID();
    await history.reserveAgentChatTurn(email, { ...input, historyRevision: afterWaiting.revision, requestId: pendingId }, now, transaction);
    for (let i = 0; i < 12; i++) await history.appendRoutineChatResult(email, agentId, randomUUID(), "R".repeat(16000), "Busy routine", now, transaction);
    const filled = await load(); assert.ok(parseChatHistorySnapshot(filled));
    assert.equal(filled.messages.find((m) => !m.source)?.text, userText, "Bounded routine output must preserve the pending user turn.");
    const recovered = await history.getAgentChatHistory(email, agentId, new Date(now.getTime() + CHAT_PENDING_TIMEOUT_MS), transaction);
    assert.equal(recovered.pending, false); assert.equal(recovered.retryable, false); assert.match(recovered.error, /result was confirmed/);
    const fresh = await history.clearAgentChatHistory(email, agentId, recovered.revision, now, transaction);
    const retryId = randomUUID();
    await history.reserveAgentChatTurn(email, { ...input, historyRevision: fresh.revision, requestId: retryId }, now, transaction);
    const failed = await history.failAgentChatTurn(email, agentId, retryId, "Provider unavailable before dispatch.", true, now, transaction);
    const retry = await history.reserveAgentChatTurn(email, { ...input, historyRevision: failed.revision, requestId: randomUUID() }, now, transaction);
    assert.equal(retry.history.messages.length, 1, "A safe retry preserves one user message.");
    const cleanupTime = new Date(now.getTime() + HISTORY_RETENTION_MS + 1);
    assert.equal(await history.pruneAgentChatHistories(cleanupTime, transaction), 1, "Cleanup must execute its real timestamp query and scrub the expired payload.");
    const expired = await history.getAgentChatHistory(email, agentId, cleanupTime, transaction);
    assert.equal(expired.messages.length, 0); assert.equal(expired.error, "");
    const rows = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId));
    assert.equal(rows.length, 1); assert.equal(rows[0].lastReply, null); assert.equal(rows[0].lastRequestId, null);
    assert.notEqual(expired.revision, initial.revision);
    await transaction.delete(schema.agentConfig).where(eq(schema.agentConfig.agentId, agentId));
    assert.equal((await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId))).length, 0);
    throw rollback;
  }), (error) => error === rollback);
  const remaining = await db.execute(sql`select count(*)::int as count from pg_namespace where nspname = ${namespace}`);
  const remainingRows = Array.isArray(remaining) ? remaining : remaining.rows;
  assert.equal(Number(remainingRows[0].count), 0, "Every fixture and namespace was rolled back.");
});
