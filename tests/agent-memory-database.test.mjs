import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("owner-only profile, late suggestions, recap edits and cascade on disposable PostgreSQL", {
  skip: process.env.AEVLO_CHAT_HISTORY_DATABASE_TEST !== "1" && "Set AEVLO_CHAT_HISTORY_DATABASE_TEST=1 for PostgreSQL.",
  timeout: 150_000,
}, async t => {
  assert.ok(process.env.DATABASE_URL);
  const { db, users, agentConfig, agentMemoryProfiles, agentChatHistory, agentChatCheckpoints, agentChatArchive } = loadModule("db/index.ts");
  t.after(() => db.$client.end());
  const { readAgentMemory, readMemoryHistory, changeAgentMemory, storeMemorySuggestions } = loadModule("db/agent-memories.ts");
  const { readCheckpointChain } = loadModule("db/chat-checkpoints.ts");
  const { listAgentChatSessions } = loadModule("db/chat-sessions.ts");
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
  const namespace = "ae_memory_" + randomUUID().replaceAll("-", "");
  const rollback = new Error("Rollback isolated memory fixture.");
  const agentId = randomUUID(), other = randomUUID(), sessionId = randomUUID(), email = "test@example.invalid";
  const stranger = "stranger@example.invalid";
  await assert.rejects(db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await tx.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    await tx.execute(sql.raw("SET LOCAL statement_timeout TO '15s'"));
    for (const migration of migrations) for (const statement of migration.sql) {
      const scoped = statement.trim().replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
      if (!scoped) continue;
      assert.match(scoped, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i);
      assert.doesNotMatch(scoped, /"public"\s*\./);
      await tx.execute(sql.raw(scoped));
    }
    await tx.insert(users).values([{ email }, { email: stranger }]);
    await tx.insert(agentConfig).values([agentId, other].map(id => ({
      agentId: id, userEmail: email, name: "Memory test", agentImage: "fixture",
    })));
    const read = (user = email, id = agentId) => readAgentMemory(user, id, tx);
    const change = (rev, action, owner = email) => changeAgentMemory(owner, agentId, rev, action, tx);
    const text = "I prefer short answers.";
    const suggestion = { text, category: "preference" };
    const manual = { action: "add", ...suggestion, pinned: true };
    await assert.rejects(read(stranger), { status: 404 });
    await assert.rejects(change(0, manual, stranger), { status: 404 });
    assert.equal((await read()).revision, 0);
    assert.equal((await tx.select().from(agentMemoryProfiles)).length, 0);
    const first = await change(0, manual);
    assert.equal(first.revision, 1);
    const id = first.data.items[0].id;
    assert.equal((await read(email.toUpperCase())).data.items[0].id, id);
    assert.equal((await read(email, other)).data.items.length, 0);
    await assert.rejects(change(0, { action: "delete", id }), { status: 409 });
    const checkpoint = async () => {
      const [row] = await tx.insert(agentChatCheckpoints).values({
        agentId, userEmail: email, sessionId, requestId: randomUUID(), throughMessageId: 2,
        summary: "Old itinerary.", title: "My trip",
      }).returning();
      return { ...row, delta: [{ role: "user", content: text }] };
    };
    const row = await checkpoint();
    const suggest = (item, owner = email) => storeMemorySuggestions(owner, agentId, item, [suggestion], tx);
    await suggest(row);
    assert.equal((await read()).revision, 1);
    const edited = await change(1, { ...manual, action: "edit", id, text: "I prefer detailed answers." });
    await suggest(row);
    assert.equal((await read()).data.items.length, 1);
    assert.equal(edited.revision, 2);
    await change(2, { action: "delete", id });
    await suggest(row);
    assert.equal((await read()).data.items.length, 0, "A delayed checkpoint cannot restore a removed item");
    const later = await checkpoint();
    await assert.rejects(suggest(later, stranger), { status: 404 });
    await suggest(later);
    const review = await read();
    assert.equal(review.data.items[0].status, "pending");
    assert.equal(review.revision, 4);
    await tx.insert(agentChatHistory).values({ agentId, userEmail: email, sessionId, revision: randomUUID(), memoryHead: later.id });
    const list = await listAgentChatSessions(email, agentId, undefined, tx);
    assert.equal(list.memoryReview, true);
    assert.doesNotMatch(JSON.stringify(list), /short answers/);
    const approved = await change(4, { action: "approve", id: review.data.items[0].id });
    assert.equal(approved.data.items[0].status, "saved");
    assert.equal((await listAgentChatSessions(email, agentId, undefined, tx)).memoryReview, undefined);
    await change(5, { action: "clear" });
    await change(6, { action: "settings", suggestionsEnabled: false, enabled: false, historyEnabled: false });
    const paused = await checkpoint();
    await suggest(paused);
    await change(7, { action: "settings", suggestionsEnabled: true });
    await suggest(paused);
    assert.equal((await read()).data.items.length, 0);
    assert.equal((await read()).data.historyEnabled, false);
    const editRecap = { action: "recap", head: later.id, text: "The new itinerary." };
    await assert.rejects(change(8, { ...editRecap, head: row.id }), { status: 409 });
    await assert.rejects(change(8, { ...editRecap, text: "Private OTP 123456" }), { status: 400 });
    await change(8, editRecap);
    assert.equal((await readMemoryHistory(email, agentId, tx)).recap.text, editRecap.text);
    assert.equal((await readMemoryHistory(stranger, agentId, tx)).recap, null);
    assert.equal((await readCheckpointChain(email, agentId, later.id, undefined, tx))[0].summary, editRecap.text);
    await change(9, { ...editRecap, text: "" });
    assert.doesNotMatch((await readCheckpointChain(email, agentId, later.id, undefined, tx))[0].summary, /itinerary/);
    assert.equal((await readCheckpointChain(email, agentId, row.id, undefined, tx))[0].summary, "Old itinerary.");
    const item = await change(10, manual);
    const forget = { action: "forget", id: item.data.items[0].id, aliases: ["compact responses"] };
    const original = [{ id: 1, role: "user", text, createdAt: new Date().toISOString() }];
    const pendingRequestId = randomUUID();
    await tx.update(agentChatHistory).set({ messages: original, pendingRequestId, pendingStartedAt: new Date() })
      .where(eq(agentChatHistory.agentId, agentId));
    await tx.insert(agentChatArchive).values({ agentId, sessionId, userEmail: email, role: "user", content: text, createdAt: new Date() });
    await tx.update(agentChatCheckpoints).set({ summary: text }).where(eq(agentChatCheckpoints.id, later.id));
    await assert.rejects(change(10, forget), { status: 409 });
    await assert.rejects(change(11, forget, stranger), { status: 404 });
    await change(11, forget);
    const removed = await read();
    assert.equal(removed.data.items.length, 0);
    assert.equal(removed.data.exclusions.rules.length, 2);
    assert.equal(removed.data.ignoreRequestId, pendingRequestId);
    assert.doesNotMatch(JSON.stringify(removed.data), /short answers|compact responses/i);
    assert.equal((await read(email, other)).data.exclusions, undefined);
    await suggest(row);
    await suggest(await checkpoint());
    assert.equal((await read()).revision, removed.revision);
    await change(12, { action: "settings", enabled: true, historyEnabled: true });
    await change(13, { action: "clear" });
    await suggest(await checkpoint());
    assert.deepEqual((await read()).data.exclusions, removed.data.exclusions);
    assert.equal((await read()).revision, 14);
    assert.deepEqual((await tx.select().from(agentChatHistory))[0].messages, original);
    assert.equal((await tx.select().from(agentChatArchive))[0].content, text);
    assert.equal((await readMemoryHistory(email, agentId, tx)).recap.text, text);
    await tx.delete(agentConfig).where(eq(agentConfig.agentId, agentId));
    assert.equal((await tx.select().from(agentMemoryProfiles)).length, 0);
    throw rollback;
  }), error => error === rollback);
});
