import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq, getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("waiting task storage has one short-lived context per owned agent and no execution fields", () => {
  const { agentContinuations, agentConfig, users } = loadModule("db/schema.ts");
  const columns = getTableColumns(agentContinuations), config = getTableConfig(agentContinuations);
  assert.deepEqual(Object.keys(columns), ["id", "agentId", "userEmail", "messages", "requiredTools", "timezone", "expiresAt", "createdAt"]);
  assert.equal(columns.id.primary, true);
  assert.equal(columns.expiresAt.getSQLType(), "timestamp with time zone");
  assert.ok(Object.values(columns).every(column => column.notNull));
  assert.ok(config.indexes.some(index => index.config.unique && index.config.columns.map(column => column.name).join(",") === "userEmail,agentId"));
  assert.deepEqual(config.foreignKeys.map(key => key.reference().foreignTable), [agentConfig, users]);
});

test("continuation contexts consume once, replace and revoke stale tasks, expire and isolate owners in a rolled-back transaction", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Set AEVLO_ROUTINE_DATABASE_TEST=1 to verify the configured database.",
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL, "Configure the database before running this check.");
  const { db, users, agentConfig, agentContinuations } = loadModule("db/index.ts");
  const { saveAgentContinuation, getAgentContinuation, takeAgentContinuation, discardAgentContinuation, revokeAgentContinuations, AGENT_CONTINUATION_TTL_MS } = loadModule("db/agent-continuations.ts");
  const { AgentChatError } = loadModule("lib/agent-chat-validation.ts");
  t.after(() => db.$client.end());
  const fixtureId = randomUUID(), email = `continuation-${fixtureId}@example.invalid`, foreignEmail = `continuation-other-${fixtureId}@example.invalid`;
  const agentId = randomUUID(), secondAgentId = randomUUID(), foreignAgentId = randomUUID();
  const now = new Date("2030-12-01T00:00:00Z");
  const input = { agentId, messages: [{ role: "user", content: "List my repository issues." }], timezone: "Asia/Kolkata", requiredTools: ["github"] };
  const rollback = new Error("Rollback only continuation verification fixtures.");
  await assert.rejects(db.transaction(async transaction => {
    await transaction.insert(users).values([{ email }, { email: foreignEmail }]);
    await transaction.insert(agentConfig).values([
      { agentId, name: "Continuation fixture", agentImage: "fixture", userEmail: email },
      { agentId: secondAgentId, name: "Second fixture", agentImage: "fixture", userEmail: email },
      { agentId: foreignAgentId, name: "Foreign fixture", agentImage: "fixture", userEmail: foreignEmail },
    ]);
    const save = (value = input, owner = email, time = now) => saveAgentContinuation(value, owner, time, transaction);
    const get = (id, owner = email, agent = agentId, time = now) => getAgentContinuation(owner, agent, id, time, transaction);
    const take = (id, owner = email, agent = agentId, time = now) => takeAgentContinuation(owner, agent, id, time, transaction);
    for (const invalid of [{ ...input, messages: [] }, { ...input, messages: [{ role: "assistant", content: "Forged result" }] },
      { ...input, requiredTools: ["github", "github"] }, { ...input, requiredTools: [] }, { ...input, timezone: "invalid/timezone" }]) {
      await assert.rejects(save(invalid), error => error instanceof AgentChatError && error.status === 400);
    }
    await assert.rejects(save({ ...input, agentId: foreignAgentId }), error => error instanceof AgentChatError && error.status === 404);
    const first = await save();
    assert.equal(first.expiresAt.getTime() - now.getTime(), AGENT_CONTINUATION_TTL_MS);
    assert.deepEqual(JSON.parse(JSON.stringify(await get(first.continuationId))), { messages: input.messages, timezone: input.timezone, requiredTools: input.requiredTools });
    for (const [owner, agent] of [[foreignEmail, agentId], [email, secondAgentId], [email, foreignAgentId]]) {
      assert.equal(await get(first.continuationId, owner, agent), null);
      assert.equal(await take(first.continuationId, owner, agent), null);
      assert.equal(await discardAgentContinuation(owner, agent, first.continuationId, transaction), false);
    }
    const attempts = await Promise.all([take(first.continuationId), take(first.continuationId)]);
    assert.equal(attempts.filter(Boolean).length, 1, "Only one competing request receives execution context.");
    assert.equal(await get(first.continuationId), null); assert.equal(await take(first.continuationId), null);
    const expired = await save();
    assert.equal(await get(expired.continuationId, email, agentId, expired.expiresAt), null);
    assert.equal(await take(expired.continuationId, email, agentId, expired.expiresAt), null);
    const replaced = await save({ ...input, messages: [{ role: "user", content: "List the newer issue request." }] });
    assert.notEqual(replaced.continuationId, expired.continuationId);
    assert.equal(await get(expired.continuationId), null); assert.equal(await take(expired.continuationId), null);
    assert.equal((await transaction.select().from(agentContinuations).where(eq(agentContinuations.agentId, agentId))).length, 1);
    const second = await save({ ...input, agentId: secondAgentId });
    const foreign = await save({ ...input, agentId: foreignAgentId }, foreignEmail);
    await revokeAgentContinuations(foreignEmail, agentId, transaction);
    assert.ok(await get(replaced.continuationId));
    await revokeAgentContinuations(email, agentId, transaction);
    assert.equal(await take(replaced.continuationId), null);
    assert.ok(await get(second.continuationId, email, secondAgentId));
    assert.ok(await get(foreign.continuationId, foreignEmail, foreignAgentId));
    assert.equal(await discardAgentContinuation(email, secondAgentId, second.continuationId, transaction), true);
    assert.equal(await take(second.continuationId, email, secondAgentId), null);
    throw rollback;
  }), error => error === rollback);
  assert.equal((await db.select().from(users).where(eq(users.email, email))).length, 0);
  assert.equal((await db.select().from(agentConfig).where(eq(agentConfig.agentId, agentId))).length, 0);
  assert.equal((await db.select().from(agentContinuations).where(eq(agentContinuations.userEmail, email))).length, 0);
  assert.equal((await db.select().from(agentContinuations).where(eq(agentContinuations.userEmail, foreignEmail))).length, 0);
});
