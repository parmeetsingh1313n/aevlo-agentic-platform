import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("independent PostgreSQL chat transactions reserve once, preserve simultaneous routine output and prevent late resurrection", {
  skip: process.env.AEVLO_CHAT_HISTORY_DATABASE_TEST !== "1" && "Set AEVLO_CHAT_HISTORY_DATABASE_TEST=1 to verify the configured database.",
  timeout: 180_000,
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const schema = loadModule("db/schema.ts"), history = loadModule("db/agent-chat-history.ts");
  const continuations = loadModule("db/agent-continuations.ts");
  const { parseChatHistorySnapshot } = loadModule("lib/agent-chat-history.ts");
  const { createDatabase } = loadModule("db/connection.ts");
  const database = createDatabase(process.env.DATABASE_URL, { max: 3 });
  t.after(() => database.$client.end());
  const queryRows = async (query) => {
    const result = await database.execute(query);
    return Array.isArray(result) ? result : result.rows;
  };
  const namespace = `ae_chat_concurrency_${randomUUID().replaceAll("-", "")}`;
  assert.match(namespace, /^ae_chat_concurrency_[a-f0-9]{32}$/);
  const scope = async (operation) => database.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    return operation(transaction);
  });
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const statements = [];
  for (const entry of journal.entries) {
    const source = (await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"))
      .replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(source, /"public"\s*\./);
    for (const statement of source.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)) {
      assert.match(statement, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i); statements.push(statement);
    }
  }
  let created = false;
  const agentId = randomUUID(), email = `chat-race-${randomUUID()}@example.invalid`, now = new Date("2030-01-10T12:00:00Z");
  try {
    // Committed fixture tables permit independent database connections. Every
    // operation remains in this generated namespace; exact cleanup runs below.
    await database.transaction(async (transaction) => {
      await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
      await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
      for (const statement of statements) await transaction.execute(sql.raw(statement));
      await transaction.insert(schema.users).values({ email });
      await transaction.insert(schema.agentConfig).values({ agentId, userEmail: email, name: "Chat race fixture", agentImage: "fixture", tools: [] });
    });
    created = true;
    // Two open Memory Manager tabs can both observe revision zero. Only
    // one is allowed to create the first profile for this owner and agent.
    const memories = loadModule("db/agent-memories.ts");
    const writers = await Promise.allSettled(["Concise replies", "Detailed replies"].map(text =>
      scope(tx => memories.changeAgentMemory(email, agentId, 0, { action: "add", category: "preference", text, pinned: true }, tx))));
    assert.equal(writers.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(writers.find(result => result.status === "rejected").reason.status, 409);
    const profile = await scope(tx => memories.readAgentMemory(email, agentId, tx));
    assert.equal(profile.revision, 1);
    assert.equal(profile.data.items.length, 1);
    const initial = await scope((transaction) => history.getAgentChatHistory(email, agentId, now, transaction));
    const preference = profile.data.items[0].text;
    const input = { agentId, timezone: "UTC", historyRevision: initial.revision, messages: [{ role: "user", content: preference }] };
    const candidates = [randomUUID(), randomUUID()];
    const reserved = await Promise.allSettled(candidates.map((requestId) => scope((transaction) => history.reserveAgentChatTurn(email, { ...input, requestId }, now, transaction))));
    const successful = reserved.filter((r) => r.status === "fulfilled"), rejected = reserved.filter((r) => r.status === "rejected");
    assert.equal(successful.length, 1); assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409); assert.equal(rejected[0].reason.history.pending, true);
    const winner = successful[0].value.requestId, runId = randomUUID();
    // A user can delete a preference after sending a message but before
    // that message has a completed reply or a checkpoint ID.
    await scope(tx => memories.changeAgentMemory(email, agentId, profile.revision, {
      action: "delete", id: profile.data.items[0].id,
    }, tx));
    await Promise.all([
      scope((transaction) => history.finishAgentChatTurn(email, agentId, winner, { response: "Interactive fixture reply." }, now, transaction)),
      scope((transaction) => history.appendRoutineChatResult(email, agentId, runId, "Routine fixture output also delivered externally.", "Morning fixture", now, transaction)),
    ]);
    const combined = await scope((transaction) => history.getAgentChatHistory(email, agentId, now, transaction));
    const checkpoints = loadModule("db/chat-checkpoints.ts");
    const [checkpoint] = await scope(tx => tx.select().from(schema.agentChatCheckpoints));
    const [row] = await scope(tx => checkpoints.readCheckpointChain(email, agentId, checkpoint.id, undefined, tx));
    await scope(tx => memories.storeMemorySuggestions(email, agentId, row, [{ text: preference, category: "preference" }], tx));
    assert.equal((await scope(tx => memories.readAgentMemory(email, agentId, tx))).data.items.length, 0,
      "A reply already in flight when the memory was removed must not suggest it again");
    assert.ok(parseChatHistorySnapshot(combined)); assert.equal(combined.pending, false); assert.equal(combined.messages.length, 3);
    assert.equal(combined.messages.filter((m) => m.role === "user").length, 1);
    assert.equal(combined.messages.filter((m) => !m.source && m.role === "assistant" && m.text === "Interactive fixture reply.").length, 1);
    assert.equal(combined.messages.filter((m) => m.source?.runId === runId).length, 1);
    await Promise.all([0, 1].map(() => scope((transaction) => history.appendRoutineChatResult(email, agentId, runId, "Duplicate worker callback.", "Morning fixture", now, transaction))));
    assert.equal((await scope((transaction) => history.getAgentChatHistory(email, agentId, now, transaction))).messages.length, 3);
    const empty = await scope((transaction) => history.clearAgentChatHistory(email, agentId, combined.revision, now, transaction));
    const lateRequestId = randomUUID();
    const pending = await scope((transaction) => history.reserveAgentChatTurn(email, { ...input, historyRevision: empty.revision, requestId: lateRequestId }, now, transaction));
    let releaseClear, markCleared, markFinishStarted;
    const holdClear = new Promise((resolve) => { releaseClear = resolve; });
    const clearReady = new Promise((resolve) => { markCleared = resolve; });
    const finishStarted = new Promise((resolve) => { markFinishStarted = resolve; });
    const clearing = scope(async (transaction) => {
      const cleared = await history.clearAgentChatHistory(email, agentId, pending.history.revision, now, transaction);
      markCleared(); await holdClear; return cleared;
    });
    try {
      await Promise.race([clearReady, clearing.then(() => undefined)]);
      const finishing = scope(async (transaction) => {
        markFinishStarted(); return history.finishAgentChatTurn(email, agentId, lateRequestId, { response: "Late obsolete reply." }, now, transaction);
      });
      await finishStarted; releaseClear();
      const [cleared, late] = await Promise.all([clearing, finishing]);
      assert.equal(cleared.messages.length, 0); assert.equal(late.messages.length, 0);
      assert.equal(late.revision, cleared.revision, "The obsolete finish must observe the committed cleared generation.");
    } finally { releaseClear(); }
    const rows = await scope((transaction) => transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, agentId)));
    assert.equal(rows.length, 1); assert.equal(rows[0].messages.length, 0); assert.equal(rows[0].pendingRequestId, null);

    // A new reservation must wait for clear's atomic context revocation, and
    // an earlier model's late access reply cannot overwrite the new context.
    const oldRequestId = randomUUID(), newRequestId = randomUUID();
    const oldPending = await scope((transaction) => history.reserveAgentChatTurn(email, { ...input, historyRevision: rows[0].revision, requestId: oldRequestId }, now, transaction));
    let releaseGenerationClear, markGenerationCleared, markNewReservation;
    const holdGenerationClear = new Promise((resolve) => { releaseGenerationClear = resolve; });
    const generationCleared = new Promise((resolve) => { markGenerationCleared = resolve; });
    const newReservationStarted = new Promise((resolve) => { markNewReservation = resolve; });
    const generationClearing = scope(async (transaction) => {
      const cleared = await history.clearAgentChatHistory(email, agentId, oldPending.history.revision, now, transaction);
      markGenerationCleared(cleared); await holdGenerationClear; return cleared;
    });
    try {
      const cleared = await Promise.race([generationCleared, generationClearing]);
      const newReservation = scope(async (transaction) => {
        markNewReservation(); return history.reserveAgentChatTurn(email, { ...input, historyRevision: cleared.revision, requestId: newRequestId }, now, transaction);
      });
      await newReservationStarted; releaseGenerationClear();
      await Promise.all([generationClearing, newReservation]);
      const context = { messages: input.messages, timezone: "UTC", requiredTools: ["gmail"] };
      const reply = { response: "Connect Gmail to continue.", suggestedTools: [{ slug: "gmail", name: "Gmail", description: "Email", reason: "Complete the fixture request." }] };
      const waiting = await scope((transaction) => history.finishAgentChatTurn(email, agentId, newRequestId, reply, now, transaction, context));
      assert.ok(waiting.waitingForTools); assert.ok(parseChatHistorySnapshot(waiting));
      const obsolete = await scope((transaction) => history.finishAgentChatTurn(email, agentId, oldRequestId, reply, now, transaction, { ...context, requiredTools: ["slack"] }));
      assert.equal(obsolete.revision, waiting.revision);
      const currentContext = await scope((transaction) => continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction));
      assert.deepEqual(JSON.parse(JSON.stringify(currentContext)), context);
      const savedContexts = await scope((transaction) => transaction.select().from(schema.agentContinuations).where(eq(schema.agentContinuations.agentId, agentId)));
      assert.equal(savedContexts.length, 1); assert.equal(savedContexts[0].id, waiting.waitingForTools.id);
      const newInput = { ...input, historyRevision: waiting.revision, requestId: randomUUID(), messages: [
        ...waiting.messages.map((message) => ({ role: message.role, content: loadModule("lib/agent-preview.ts").getPreviewMessageContent(message) })),
        { role: "user", content: "Start a different task." },
      ] };
      await scope((transaction) => history.reserveAgentChatTurn(email, newInput, now, transaction));
      assert.equal(await scope((transaction) => continuations.getAgentContinuation(email, agentId, waiting.waitingForTools.id, now, transaction)), null,
        "Superseding work revokes its former access context before the new reservation commits.");
    } finally { releaseGenerationClear(); }
  } finally {
    if (created) {
      assert.match(namespace, /^ae_chat_concurrency_[a-f0-9]{32}$/);
      const [existing] = await queryRows(sql`select nspname as name from pg_namespace where nspname=${namespace}`);
      assert.equal(existing?.name, namespace, "Remove only the exact namespace created by this verification run.");
      await database.execute(sql.raw(`DROP SCHEMA "${namespace}" CASCADE`));
    }
    const [after] = await queryRows(sql`select count(*)::int as count from pg_namespace where nspname=${namespace}`);
    assert.equal(after.count, 0, "The generated namespace and every fixture table must be removed.");
  }
});
