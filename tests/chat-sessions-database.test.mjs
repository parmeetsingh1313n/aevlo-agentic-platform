import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("chat checkpoints, session paging and resume preserve the selected conversation under an owner lock", {
  skip: process.env.AEVLO_CHAT_HISTORY_DATABASE_TEST !== "1" && "Set AEVLO_CHAT_HISTORY_DATABASE_TEST=1 to verify PostgreSQL.",
  timeout: 240_000,
}, async t => {
  const { default: env } = await import("@next/env");
  env.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL);
  const { db, users, agentConfig, agentChatCheckpoints, agentChatArchive } = loadModule("db/index.ts");
  t.after(() => db.$client.end());
  const history = loadModule("db/agent-chat-history.ts");
  const { readCheckpointChain, completeChatCheckpoint } = loadModule("db/chat-checkpoints.ts");
  const { listAgentChatSessions } = loadModule("db/chat-sessions.ts");
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
  const namespace = "ae_chat_sessions_" + randomUUID().replaceAll("-", "");
  const rollback = new Error("Roll back the isolated chat session fixture.");
  const agentId = randomUUID(), otherAgent = randomUUID();
  const email = `sessions-${agentId}@example.invalid`, stranger = "other@example.invalid";
  const now = new Date("2030-01-10T12:00:00Z");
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
    await tx.insert(agentConfig).values([agentId, otherAgent].map(id => ({
      agentId: id, userEmail: email, name: "Chat test", agentImage: "fixture",
    })));
    const list = before => listAgentChatSessions(email, agentId, before, tx);
    const archive = (sessionId, before) => history.getAgentChatArchive(email, agentId, before, tx, sessionId);
    const chain = (id, active) => readCheckpointChain(email, agentId, id, active, tx);
    const turn = async (snapshot, text, response) => {
      const requestId = randomUUID();
      const messages = Array.from(snapshot.messages, item => ({ role: item.role, content: item.text }));
      messages.push({ role: "user", content: text });
      const input = { agentId, timezone: "UTC", historyRevision: snapshot.revision, requestId, messages };
      const reserved = await history.reserveAgentChatTurn(email, input, now, tx);
      const committed = [];
      const finished = await history.finishAgentChatTurn(email, agentId, requestId, { response }, now, tx, undefined, id => committed.push(id));
      assert.equal(committed.length, 1);
      assert.equal(finished.sessionId, snapshot.sessionId);
      assert.equal(finished.pending, false);
      return { input, finished, head: committed[0], previous: reserved.memoryHead };
    };

    const initial = await history.getAgentChatHistory(email, agentId, now, tx);
    const a = initial.sessionId;
    const first = await turn(initial, "Plan a trip for reader@example.invalid", "Start in Jaipur.");
    const [root] = await chain(first.head);
    assert.equal(root.parentId, null);
    assert.equal(root.sessionId, a);
    assert.equal(root.throughMessageId, 2);
    assert.deepEqual(root.delta, [
      { role: "user", content: "Plan a trip for [email address removed]" },
      { role: "assistant", content: "Start in Jaipur." },
    ]);
    const replay = await history.reserveAgentChatTurn(email, first.input, now, tx);
    assert.equal(replay.replay.response, "Start in Jaipur.");
    assert.equal(replay.history.revision, first.finished.revision);
    await history.finishAgentChatTurn(email, agentId, first.input.requestId, { response: "Late reply" }, now, tx, undefined,
      () => assert.fail("A late finish must not enqueue work."));
    assert.equal((await tx.select().from(agentChatCheckpoints)).length, 1);
    const [pending] = (await list()).sessions;
    assert.equal(pending.summarizing, true);
    assert.equal(pending.hasArchive, false);
    assert.doesNotMatch(pending.title, /reader@example/);

    const second = await turn(first.finished, "What next?", "Then visit Udaipur.");
    assert.equal(second.previous, first.head);
    const [, child] = await chain(second.head);
    assert.equal(child.parentId, first.head);
    assert.equal(child.throughMessageId, 4);
    assert.deepEqual(child.delta, [{ role: "user", content: "What next?" }, { role: "assistant", content: "Then visit Udaipur." }]);
    const summary = { title: "Rajasthan trip", summary: "Internal trip notes." };
    assert.equal((await readCheckpointChain(stranger, agentId, second.head, undefined, tx)).length, 0);
    assert.equal(await completeChatCheckpoint(stranger, agentId, root, summary, tx), false);
    assert.equal(await completeChatCheckpoint(email, otherAgent, root, summary, tx), false);
    assert.equal(await completeChatCheckpoint(email, agentId, { ...root, delta: [] }, summary, tx), false);
    assert.equal(await completeChatCheckpoint(email, agentId, root, summary, tx), true);
    assert.equal(await completeChatCheckpoint(email, agentId, root, { ...summary, title: "Late summary" }, tx), false);
    const context = await chain(second.head, { sessionId: a, firstActiveMessageId: 1 });
    assert.deepEqual(Array.from(context, row => row.id), [first.head]);
    assert.equal(context[0].delta, null);
    assert.equal(context[0].title, summary.title);
    assert.equal(await completeChatCheckpoint(email, agentId, child, summary, tx), true);

    // Prepend older archived turns to force a second page without calling a model.
    await tx.insert(agentChatArchive).values(Array.from({ length: 18 }, (_, i) => ({
      agentId, userEmail: email, sessionId: a, createdAt: now, role: i % 2 ? "assistant" : "user", content: `Earlier ${i}`,
    })));
    const cleared = await history.clearAgentChatHistory(email, agentId, second.finished.revision, now, tx);
    const b = cleared.sessionId;
    assert.ok(b && b !== a);
    assert.equal(cleared.messages.length, 0);
    await assert.rejects(history.reserveAgentChatTurn(email, { ...first.input, historyRevision: cleared.revision }, now, tx), { status: 409 });
    const separate = await turn(cleared, "Plan a hike.", "Try a day hike.");
    assert.equal(separate.previous, second.head);
    assert.deepEqual(Array.from(separate.finished.messages, item => item.id), [1, 2]);
    const freshChain = await chain(separate.head);
    assert.deepEqual(Array.from(freshChain, row => row.id), [second.head, separate.head]);
    assert.equal(freshChain[1].sessionId, b);
    assert.equal(freshChain[1].parentId, second.head);
    const beforeResume = await list();
    assert.equal(beforeResume.activeId, b);
    assert.equal(beforeResume.nextCursor, null);
    assert.deepEqual(structuredClone(beforeResume.sessions[1]), {
      id: a, title: summary.title, updatedAt: now.toISOString(), hasArchive: true, summarizing: false,
    });
    await assert.rejects(listAgentChatSessions(stranger, agentId, undefined, tx), { status: 404 });
    assert.equal((await history.getAgentChatArchive(stranger, agentId, undefined, tx, a)).messages.length, 0);
    const other = await history.getAgentChatHistory(email, otherAgent, now, tx);
    await assert.rejects(history.clearAgentChatHistory(email, otherAgent, other.revision, now, tx, a), { status: 404 });
    await assert.rejects(history.clearAgentChatHistory(email, agentId, cleared.revision, now, tx, a), { status: 409 });
    const resumed = await history.clearAgentChatHistory(email, agentId, separate.finished.revision, now, tx, a);
    assert.equal(resumed.sessionId, a);
    assert.equal(resumed.messages.length, 0);
    const page = await archive(a);
    assert.equal(page.messages.length, 20);
    assert.equal(page.nextCursor, page.messages.at(-1).id);
    const older = await archive(a, page.nextCursor);
    assert.equal(older.nextCursor, null);
    const transcript = [...page.messages, ...older.messages];
    assert.equal(transcript.length, 22);
    assert.ok(transcript.every((message, i) => !i || message.id < transcript[i - 1].id));
    assert.equal(transcript[0].content, "Then visit Udaipur.");
    assert.equal(transcript.at(-1).content, "Earlier 0");
    assert.deepEqual(Array.from((await archive(b)).messages, row => row.content), ["Try a day hike.", "Plan a hike."]);

    const continued = await turn(resumed, "Continue the trip.", "Finish in Jodhpur.");
    assert.equal(continued.previous, second.head);
    assert.deepEqual(Array.from(continued.finished.messages, item => item.id), [5, 6]);
    const branch = await chain(continued.head);
    assert.deepEqual(Array.from(branch, row => row.id), [second.head, continued.head]);
    assert.equal(branch[1].parentId, second.head);
    assert.equal(branch[1].throughMessageId, 6);
    assert.deepEqual(branch[1].delta, continued.input.messages.concat({ role: "assistant", content: "Finish in Jodhpur." }));
    const refreshing = (await list()).sessions[0];
    assert.equal(refreshing.summarizing, true);
    assert.equal(refreshing.title, summary.title, "Keep the prior label visible until the next one is ready.");
    assert.deepEqual(Array.from((await list()).sessions, row => row.id), [a, b]);
    assert.equal((await tx.select().from(agentChatCheckpoints).where(eq(agentChatCheckpoints.agentId, agentId))).length, 4);

    // The active tab appears on page one only, outside the 40 archived sessions.
    const ids = Array.from({ length: 41 }, () => randomUUID());
    await tx.insert(agentChatArchive).values(ids.map(sessionId => ({
      agentId, userEmail: email, sessionId, createdAt: now, role: "user", content: "Extra conversation",
    })));
    const firstPage = await list();
    assert.equal(firstPage.activeId, a);
    assert.equal(firstPage.sessions.length, 41);
    assert.ok(Number.isSafeInteger(firstPage.nextCursor));
    const lastPage = await list(firstPage.nextCursor);
    assert.equal(lastPage.activeId, a);
    assert.equal(lastPage.nextCursor, null);
    assert.deepEqual([...firstPage.sessions, ...lastPage.sessions].map(session => session.id), [a, ...ids.reverse(), b]);
    throw rollback;
  }), error => error === rollback);
});
