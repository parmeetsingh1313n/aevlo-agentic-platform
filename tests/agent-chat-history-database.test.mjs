import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";
import { exerciseBrowserSummaries } from "./helpers/browser-summary-database.mjs";

const enabled = process.env.AEVLO_CHAT_HISTORY_DATABASE_TEST === "1";
if (enabled) { const { default: env } = await import("@next/env"); env.loadEnvConfig(process.cwd(), true); }
const schema = loadModule("db/schema.ts"), history = loadModule("db/agent-chat-history.ts");
const continuations = loadModule("db/agent-continuations.ts");
const { parseChatHistorySnapshot, CHAT_PENDING_TIMEOUT_MS, EXECUTION_CHOICE_TIMEOUT_MS, EXECUTION_CHOICE_UNAVAILABLE_MESSAGE } = loadModule("lib/agent-chat-history.ts");
const { getPreviewMessageContent } = loadModule("lib/agent-preview.ts");
const { executionLabels, executionSelectionText } = loadModule("lib/agent-execution-choice.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

test("installed chat migration preserves ownership, cancellation fences, reloads, revision locks, routine results and retention", {
  skip: !enabled && "Set AEVLO_CHAT_HISTORY_DATABASE_TEST=1 to verify the configured PostgreSQL database.",
  // The isolated migration chain and summary lifecycle make hundreds of
  // sequential round trips on remote PostgreSQL. Individual SQL stays bounded.
  timeout: 420_000,
}, async (t) => {
  assert.ok(process.env.DATABASE_URL);
  const diagnostic = process.env.AEVLO_CHAT_HISTORY_DATABASE_DIAGNOSTICS === "1";
  const startedAt = Date.now();
  let phase = "connect", queryCount = 0, queryTimeMs = 0, longestQueryMs = 0;
  const receipt = () => ({ phase, elapsedMs: Date.now() - startedAt, queryCount, queryTimeMs, longestQueryMs });
  const mark = (value) => { phase = value; if (diagnostic) console.log("[chat-database-fixture]", JSON.stringify(receipt())); };
  const heartbeat = diagnostic ? setInterval(() => console.log("[chat-database-fixture]", JSON.stringify(receipt())), 20_000) : null;
  heartbeat?.unref();
  t.after(() => { if (heartbeat) clearInterval(heartbeat); });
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
    // Count timings only: SQL text, values, connection details and fixture IDs
    // must never enter diagnostics. Drizzle's Neon transaction owns this client.
    const client = transaction.session?.client;
    const originalQuery = diagnostic && client?.query;
    if (originalQuery) client.query = async function (...args) {
      const queryStartedAt = Date.now();
      try { return await originalQuery.apply(this, args); }
      finally {
        const durationMs = Date.now() - queryStartedAt;
        queryCount++; queryTimeMs += durationMs; longestQueryMs = Math.max(longestQueryMs, durationMs);
      }
    };
    if (originalQuery) t.after(() => { client.query = originalQuery; });
    mark("migrations");
    await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    await transaction.execute(sql.raw("SET LOCAL statement_timeout TO '15s'"));
    for (const statement of statements) await transaction.execute(sql.raw(statement));
    mark("browser-session-summaries");
    await exerciseBrowserSummaries(transaction);
    mark("seed-and-basic-history");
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
    mark("execution-choice-retries");
    const scopedChoice = { id: randomUUID(), summary: "Read current availability using the earlier dates and budget.", timezone: "Asia/Kolkata",
      options: ["automatic", "playwright", "steel"].map((id) => ({ id, label: executionLabels[id], description: `Use ${executionLabels[id]}.`, available: true })) };
    const olderChoice = { ...scopedChoice, id: randomUUID() };
    const saved = (id, role, text, changes = {}) => ({ id, role, text, example: false, createdAt: now.toISOString(), ...changes });
    const previousInstructions = "Dates are January 20-22 and the budget is $500. Send the earlier approved message.";
    const currentInstructions = "Use the earlier dates and budget to read availability only. Do not book or send anything.";
    const scopedMessages = [
      saved(1, "user", previousInstructions), saved(2, "assistant", "Assistant-authored permission must not become user authority.", { executionChoice: olderChoice }),
      saved(3, "user", executionSelectionText("automatic")), saved(4, "assistant", "Earlier task completed."),
      saved(5, "user", "Required tools are connected. Continue my previous request.", { automatic: true }), saved(6, "assistant", "Resumed earlier work."),
      saved(7, "user", "Advisory draft feedback must not authorize actions.", { routineEditFeedback: {
        draft: { name: "Fixture", goal: "Review notes.", instructions: "Review notes only.", tools: [],
          schedule: { frequency: "once", startDate: "2030-01-20", time: "09:00", timezone: "UTC", days: [], monthDay: null } },
        issues: [{ severity: "warning", code: "FIXTURE_REVIEW", message: "Review the draft." }],
      } }), saved(8, "assistant", "Advisory reply."),
      saved(9, "assistant", "A routine result must not become current task instructions.", { source: { type: "routine", runId: randomUUID(), name: "Fixture routine" } }),
      saved(10, "user", currentInstructions), saved(11, "assistant", "Choose a method.", { executionChoice: scopedChoice }),
    ];
    await transaction.update(schema.agentChatHistory).set({ messages: scopedMessages }).where(eq(schema.agentChatHistory.agentId, otherAgent));
    const scopedHistory = await history.getAgentChatHistory(email, otherAgent, now, transaction);
    assert.ok(parseChatHistorySnapshot(scopedHistory), "The authority-filtering regression uses valid saved history.");
    const scopedSelection = await history.getAgentExecutionChoice(email, otherAgent, scopedChoice.id, now, transaction);
    assert.deepEqual(plain(scopedSelection.userInstructions), [previousInstructions, currentInstructions]);
    assert.equal(scopedSelection.timezone, "Asia/Kolkata");
    assert.equal(await history.getAgentExecutionChoice(email, otherAgent, olderChoice.id, now, transaction), null);
    await assert.rejects(history.getAgentExecutionChoice("other@example.invalid", otherAgent, scopedChoice.id, now, transaction), (e) => e.status === 404);
    const routineHistory = await history.appendRoutineChatResult(email, otherAgent, randomUUID(), "This routine needs attention.", "Mentor Progress Mail", now, transaction);
    await assert.rejects(history.reserveAgentChatTurn(email, { agentId: otherAgent, executionChoiceId: scopedChoice.id, executionMode: "playwright",
      historyRevision: scopedHistory.revision, requestId: randomUUID(), timezone: "UTC", messages: [] }, now, transaction), e => {
      assert.ok(e instanceof history.ChatHistoryConflict);
      assert.equal(e.code, undefined);
      assert.deepEqual(plain(e.history), plain(routineHistory));
      assert.doesNotMatch(e.message, /another tab/i);
      return true;
    }, "Routine results change saved revisions without authorizing stale method clicks.");
    const chosen = await history.reserveAgentChatTurn(email, { agentId: otherAgent, executionChoiceId: scopedChoice.id, executionMode: "playwright",
      historyRevision: routineHistory.revision, requestId: randomUUID(), timezone: "UTC", messages: [] }, now, transaction);
    assert.equal(chosen.history.messages.at(-1).automatic, true, "Trusted method clicks remain synthetic in saved history.");
    assert.equal(await history.getAgentExecutionChoice(email, otherAgent, scopedChoice.id, now, transaction), null);
    const safelyFailed = await history.failAgentChatTurn(email, otherAgent, chosen.requestId, "Provider unavailable before dispatch.", true, now, transaction);
    const retryChoice = await history.getAgentExecutionChoice(email, otherAgent, scopedChoice.id, now, transaction);
    assert.equal(retryChoice.retryMode, "playwright");
    assert.deepEqual(plain(retryChoice.userInstructions), [previousInstructions, currentInstructions]);
    const retrySelection = { agentId: otherAgent, executionChoiceId: scopedChoice.id, executionMode: "playwright", historyRevision: safelyFailed.revision,
      requestId: randomUUID(), timezone: "UTC", messages: [] };
    const choiceUnavailable = e => e instanceof history.ExecutionChoiceUnavailable && e.status === 409 && e.retryable === false &&
      e.code === "EXECUTION_CHOICE_UNAVAILABLE" && e.message === EXECUTION_CHOICE_UNAVAILABLE_MESSAGE;
    const revisionConflict = e => e instanceof history.ChatHistoryConflict && e.status === 409 && e.code === undefined;
    await assert.rejects(history.reserveAgentChatTurn(email, { ...retrySelection, executionMode: "steel" }, now, transaction), choiceUnavailable);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...retrySelection, historyRevision: chosen.history.revision }, now, transaction), revisionConflict);
    await assert.rejects(history.reserveAgentChatTurn(email, { agentId: otherAgent, timezone: "UTC", historyRevision: safelyFailed.revision, requestId: randomUUID(),
      messages: safelyFailed.messages.filter(m => !m.source).map(m => ({ role: m.role, content: getPreviewMessageContent(m) })) }, now, transaction), e => e.status === 409,
      "A trusted selection must not degrade into ordinary task text on retry.");
    const retriedSelection = await history.reserveAgentChatTurn(email, retrySelection, now, transaction);
    assert.equal(retriedSelection.history.messages.length, chosen.history.messages.length);
    assert.equal(retriedSelection.history.messages.at(-1).automatic, true);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...retrySelection, requestId: randomUUID() }, now, transaction), revisionConflict);
    const uncertainSelection = await history.failAgentChatTurn(email, otherAgent, retriedSelection.requestId, "Result unconfirmed.", false, now, transaction);
    assert.equal(await history.getAgentExecutionChoice(email, otherAgent, scopedChoice.id, now, transaction), null);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...retrySelection, historyRevision: uncertainSelection.revision, requestId: randomUUID() }, now, transaction), choiceUnavailable);
    await transaction.update(schema.agentChatHistory).set({ retryable: true }).where(eq(schema.agentChatHistory.agentId, otherAgent));
    const expiredChoiceTime = new Date(now.getTime() + EXECUTION_CHOICE_TIMEOUT_MS);
    const beforeExpiry = await history.getAgentChatHistory(email, otherAgent, expiredChoiceTime, transaction);
    assert.equal(await history.getAgentExecutionChoice(email, otherAgent, scopedChoice.id, expiredChoiceTime, transaction), null);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...retrySelection, historyRevision: uncertainSelection.revision, requestId: randomUUID() }, expiredChoiceTime, transaction), e => {
      assert.ok(choiceUnavailable(e));
      assert.deepEqual(plain(e.history), plain(beforeExpiry));
      assert.equal(e.history.pending, false);
      return true;
    });
    assert.deepEqual(plain(await history.getAgentChatHistory(email, otherAgent, expiredChoiceTime, transaction)), plain(beforeExpiry),
      "Expired choices must not reserve work or append another selection message.");
    const freshHistory = await history.clearAgentChatHistory(email, otherAgent, uncertainSelection.revision, now, transaction);
    const freshTaskId = randomUUID();
    await history.reserveAgentChatTurn(email, { agentId: otherAgent, historyRevision: freshHistory.revision, requestId: freshTaskId,
      timezone: "UTC", messages: [{ role: "user", content: currentInstructions }] }, now, transaction);
    const freshCard = await history.finishAgentChatTurn(email, otherAgent, freshTaskId, { response: "Choose a method.", executionChoice: scopedChoice }, now, transaction);
    const completedSelection = { ...retrySelection, historyRevision: freshCard.revision, requestId: randomUUID() };
    await history.reserveAgentChatTurn(email, completedSelection, now, transaction);
    const completedReply = { response: "The current requested check is complete." };
    const completedHistory = await history.finishAgentChatTurn(email, otherAgent, completedSelection.requestId, completedReply, now, transaction);
    const expiredReplay = await history.reserveAgentChatTurn(email, completedSelection, expiredChoiceTime, transaction);
    assert.deepEqual(plain(expiredReplay.replay), completedReply, "Completed request replay precedes both choice expiry and stale revision rejection.");
    assert.deepEqual(plain(expiredReplay.history), plain(completedHistory));
    const cancellationBase = await history.clearAgentChatHistory(email, otherAgent, completedHistory.revision, now, transaction);
    mark("cancellation-fences");
    const stoppedRequestId = randomUUID();
    const stoppedInput = { agentId: otherAgent, historyRevision: cancellationBase.revision, requestId: stoppedRequestId,
      timezone: "UTC", messages: [{ role: "user", content: "Check the supplied attendance fixture." }] };
    const stopping = await history.reserveAgentChatTurn(email, stoppedInput, now, transaction);
    assert.equal(stopping.history.pendingRequestId, stoppedRequestId);
    assert.ok(parseChatHistorySnapshot(stopping.history));
    const stoppingContext = { messages: stoppedInput.messages, timezone: "UTC", requiredTools: ["gmail"] };
    const stoppingContinuation = await continuations.saveAgentContinuation({ ...stoppingContext, agentId: otherAgent }, email, now, transaction);
    await assert.rejects(history.cancelAgentChatTurn("other@example.invalid", otherAgent, stoppedRequestId, now, transaction), e => e.status === 404);
    const mismatchStop = await history.cancelAgentChatTurn(email, otherAgent, randomUUID(), now, transaction);
    assert.deepEqual(plain(mismatchStop), plain(stopping.history), "An unrelated Stop must leave the pending request and revision unchanged.");
    assert.deepEqual(plain(await continuations.getAgentContinuation(email, otherAgent, stoppingContinuation.continuationId, now, transaction)), stoppingContext);
    const stopped = await history.cancelAgentChatTurn(email, otherAgent, stoppedRequestId, now, transaction);
    assert.equal(stopped.pending, false); assert.equal(stopped.pendingRequestId, undefined); assert.equal(stopped.retryable, false);
    assert.notEqual(stopped.revision, stopping.history.revision); assert.match(stopped.error, /Stopped/);
    assert.deepEqual(plain(stopped.messages), plain(stopping.history.messages)); assert.ok(parseChatHistorySnapshot(stopped));
    assert.equal(stopped.waitingForTools, undefined);
    assert.equal(await continuations.getAgentContinuation(email, otherAgent, stoppingContinuation.continuationId, now, transaction), null,
      "Stopping revokes any in-flight continuation context in the same transaction.");
    const [stoppedRow] = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, otherAgent));
    assert.equal(stoppedRow.pendingRequestId, null); assert.equal(stoppedRow.pendingStartedAt, null);
    assert.equal(stoppedRow.lastRequestId, stoppedRequestId); assert.equal(stoppedRow.lastReply, null); assert.equal(stoppedRow.lastReplyAt, null);
    assert.deepEqual(plain(await history.cancelAgentChatTurn(email, otherAgent, stoppedRequestId, now, transaction)), plain(stopped),
      "A repeated Stop is idempotent and must not replace the cancellation revision.");
    assert.deepEqual(plain(await history.finishAgentChatTurn(email, otherAgent, stoppedRequestId, { response: "Late stopped reply." }, now, transaction, stoppingContext)), plain(stopped));
    assert.deepEqual(plain(await history.failAgentChatTurn(email, otherAgent, stoppedRequestId, "Late provider failure.", true, now, transaction)), plain(stopped),
      "Late completion and failure must preserve the stopped state.");
    const correctionText = "Use the corrected attendance fixture instead.";
    const correctionMessages = [...stopped.messages.map(m => ({ role: m.role, content: getPreviewMessageContent(m) })), { role: "user", content: correctionText }];
    await assert.rejects(history.reserveAgentChatTurn(email, { ...stoppedInput, historyRevision: stopped.revision, messages: correctionMessages }, now, transaction), e => e.status === 409,
      "The stopped request identity must not be dispatched again with a fresh revision.");
    const replacementId = randomUUID();
    const replacement = await history.reserveAgentChatTurn(email, { ...stoppedInput, historyRevision: stopped.revision, requestId: replacementId,
      messages: correctionMessages }, now, transaction);
    assert.equal(replacement.history.messages.length, 2, "A fresh correction after an unanswered stopped turn appends once.");
    assert.equal(replacement.history.messages.at(-1).text, correctionText); assert.equal(replacement.history.pendingRequestId, replacementId);
    assert.ok(parseChatHistorySnapshot(replacement.history));
    assert.deepEqual(plain(await history.cancelAgentChatTurn(email, otherAgent, stoppedRequestId, now, transaction)), plain(replacement.history),
      "A delayed Stop from the old request must not stop its replacement.");
    assert.deepEqual(plain(await history.finishAgentChatTurn(email, otherAgent, stoppedRequestId, { response: "Old result." }, now, transaction, stoppingContext)), plain(replacement.history));
    assert.deepEqual(plain(await history.failAgentChatTurn(email, otherAgent, stoppedRequestId, "Old failure.", true, now, transaction)), plain(replacement.history));
    assert.equal((await transaction.select().from(schema.agentContinuations).where(eq(schema.agentContinuations.agentId, otherAgent))).length, 0,
      "A stopped worker's late reply must not recreate its revoked continuation.");
    const replacementReply = { response: "The corrected fixture is checked." };
    const replaced = await history.finishAgentChatTurn(email, otherAgent, replacementId, replacementReply, now, transaction);
    assert.equal(replaced.messages.length, 3); assert.equal(replaced.messages.at(-1).text, replacementReply.response);
    assert.equal(replaced.pendingRequestId, undefined); assert.ok(parseChatHistorySnapshot(replaced));
    assert.deepEqual(plain(await history.cancelAgentChatTurn(email, otherAgent, replacementId, now, transaction)), plain(replaced),
      "Stop arriving after completion must preserve the verified result and its replay.");
    const replacementReplay = await history.reserveAgentChatTurn(email, { ...stoppedInput, historyRevision: stopped.revision, requestId: replacementId,
      messages: correctionMessages }, now, transaction);
    assert.deepEqual(plain(replacementReplay.replay), replacementReply);
    await history.clearAgentChatHistory(email, otherAgent, replaced.revision, now, transaction);
    const model = finished.messages.filter((m) => !m.source).map((m) => ({ role: m.role, content: getPreviewMessageContent(m) }));
    const secondId = randomUUID();
    const next = await history.reserveAgentChatTurn(email, { ...input, historyRevision: finished.revision, requestId: secondId,
      messages: [...model, { role: "user", content: "Use the notes." }] }, now, transaction);
    const cleared = await history.clearAgentChatHistory(email, agentId, next.history.revision, now, transaction);
    assert.equal(cleared.messages.length, 0);
    const archived = await history.getAgentChatArchive(email, agentId, undefined, transaction);
    assert.equal(archived.messages.length, 4);
    assert.equal(archived.messages.at(-1).content, userText);
    assert.equal((await history.getAgentChatArchive("other@example.invalid", agentId, undefined, transaction)).messages.length, 0);
    assert.equal((await history.appendRoutineChatResult(email, agentId, runId, "Duplicate", "Brief", now, transaction)).messages.length, 0);
    assert.equal((await history.finishAgentChatTurn(email, agentId, secondId, { response: "Late reply" }, now, transaction)).messages.length, 0,
      "A cleared generation must never be resurrected by an old worker reply.");
    await assert.rejects(history.clearAgentChatHistory(email, agentId, next.history.revision, now, transaction), (e) => e.status === 409);
    const accessId = randomUUID(), accessContext = { messages: [{ role: "user", content: userText }], timezone: "UTC", requiredTools: ["gmail"] };
    mark("continuation-permissions");
    await history.reserveAgentChatTurn(email, { ...input, historyRevision: cleared.revision, requestId: accessId }, now, transaction);
    const executionTask = { mode: "automatic", summary: "Summarize the supplied fixture.", scope: userText };
    const accessReply = { response: "Connect Gmail to continue.", executionTask,
      suggestedTools: [{ slug: "gmail", name: "Gmail", description: "Email", reason: "Complete the request." }] };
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
    assert.deepEqual(plain(await history.getAgentActiveExecution(email, agentId, now, transaction)), executionTask);
    const staleCancel = await history.updateAgentChatContext(email, agentId, waiting.revision, { cancelContinuationId: randomUUID() }, now, transaction);
    assert.equal(staleCancel.revision, waiting.revision, "A stale cancellation ID must not change the waiting task.");
    assert.deepEqual(plain(await history.getAgentActiveExecution(email, agentId, now, transaction)), executionTask);
    assert.ok((await history.reserveAgentChatTurn(email, { ...input, requestId: accessId }, now, transaction)).replay,
      "The original waiting reply remains replayable before valid cancellation.");
    const cancelled = await history.updateAgentChatContext(email, agentId, waiting.revision, { cancelContinuationId: waiting.waitingForTools.id }, now, transaction);
    assert.ok(parseChatHistorySnapshot(cancelled)); assert.equal(cancelled.waitingForTools, undefined);
    assert.notEqual(cancelled.revision, waiting.revision); assert.equal(cancelled.messages.at(-1).text, accessReply.response);
    assert.equal(cancelled.messages.at(-1).executionTask, undefined);
    assert.equal(await history.getAgentActiveExecution(email, agentId, now, transaction), null,
      "Cancelling a waiting task must revoke its retained execution permission.");
    assert.equal(await continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction), null);
    const cancelledRows = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId));
    assert.equal(cancelledRows[0].lastReply, null); assert.equal(cancelledRows[0].lastRequestId, null); assert.equal(cancelledRows[0].lastReplyAt, null);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...input, requestId: accessId }, now, transaction), (e) => e.status === 409,
      "A cancelled request must not replay its cached execution permission.");
    const afterWaiting = await history.clearAgentChatHistory(email, agentId, cancelled.revision, now, transaction);
    assert.equal(await continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction), null,
      "Clearing revokes the waiting context in the same transaction as its history tombstone.");
    const pendingId = randomUUID();
    mark("retention-and-recovery");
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
    const cleanupTime = new Date("2040-01-10T12:00:00Z");
    assert.equal(await history.recoverStaleAgentChatRequests(cleanupTime, transaction), 1);
    const restored = await history.getAgentChatHistory(email, agentId, cleanupTime, transaction);
    assert.equal(restored.messages.length, 1); assert.equal(restored.messages[0].text, userText);
    assert.equal(restored.pending, false); assert.equal(restored.retryable, false);
    assert.ok((await history.getAgentChatArchive(email, agentId, undefined, transaction)).messages.length >= 4);
    const rows = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId));
    assert.equal(rows.length, 1); assert.equal(rows[0].lastReply, null); assert.equal(rows[0].lastRequestId, null);
    assert.notEqual(restored.revision, initial.revision);
    await transaction.delete(schema.agentConfig).where(eq(schema.agentConfig.agentId, agentId));
    assert.equal((await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId))).length, 0);
    assert.equal((await transaction.select().from(schema.agentChatArchive).where(eq(schema.agentChatArchive.agentId, agentId))).length, 0);
    throw rollback;
  }), (error) => error === rollback);
  mark("rollback-verification");
  const remaining = await db.execute(sql`select count(*)::int as count from pg_namespace where nspname = ${namespace}`);
  const remainingRows = Array.isArray(remaining) ? remaining : remaining.rows;
  assert.equal(Number(remainingRows[0].count), 0, "Every fixture and namespace was rolled back.");
  mark("complete");
});
