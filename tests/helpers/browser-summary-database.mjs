import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { loadModule } from "./load-ts-module.mjs";

/** The caller owns a temporary, migration-backed PostgreSQL schema. */
export async function exerciseBrowserSummaries(transaction) {
  const schema = loadModule("db/schema.ts");
  const history = loadModule("db/agent-chat-history.ts");
  const { createAgentBrowserStore } = loadModule("db/agent-browsers.ts");
  const { appendBrowserSessionNote, listBrowserSessionSummaries } = loadModule("db/browser-session-summaries.ts");
  const { createAgentChatMemoryLoader } = loadModule("lib/agent-chat-memory.ts");
  const agentId = randomUUID(), email = `browser-summary-${randomUUID()}@example.invalid`;
  const now = new Date("2030-01-10T13:00:00Z");
  await transaction.insert(schema.users).values({ email });
  await transaction.insert(schema.agentConfig).values({ agentId, userEmail: email, name: "Summary fixture", agentImage: "fixture" });
  const store = createAgentBrowserStore(transaction, () => now);
  const historyBefore = await history.getAgentChatHistory(email, agentId, now, transaction);
  const list = (address = email, id = agentId) => listBrowserSessionSummaries(address, id, transaction);
  const sessionId = randomUUID();
  for (const provider of ["playwright", "steel"]) {
    const scope = [email, agentId, provider];
    const lease = await store.acquire(...scope);
    const update = patch => store.save(...scope, lease.leaseId, patch);
    await update({ sessionId, status: "running", startedAt: now });
    const note = (id, message) => appendBrowserSessionNote(...scope, id, message, transaction);
    await note(randomUUID(), "wrong occurrence");
    await note(sessionId, "Check the report.");
    await note(sessionId, "The report covers October, with 18 deliveries.");
    assert.ok(!(await list()).some(row => row.provider === provider));
    if (provider === "playwright") {
      assert.equal(await store.observeClosed(...scope, sessionId), false);
      await store.release(...scope, lease.leaseId);
      assert.equal(await store.observeClosed(...scope, sessionId), true);
      assert.equal(await store.observeClosed(...scope, sessionId), true);
    } else {
      const terminal = { sessionId: null, status: "stopped", closedSessionId: sessionId, closeReason: "closed" };
      await update(terminal);
      await update(terminal);
      await store.release(...scope, lease.leaseId);
    }
    await note(sessionId, "late note");
    const [card] = await list(email.toUpperCase());
    assert.equal(card.provider, provider);
    assert.equal(card.sessionId, sessionId);
    assert.equal(card.closeReason, provider === "playwright" ? "unknown" : "closed");
    assert.match(card.summary, /Check the report.[\s\S]*18 deliveries/);
    assert.doesNotMatch(card.summary, /wrong occurrence|late note/);
  }
  assert.equal((await list()).length, 2);
  assert.equal((await list("other@example.invalid")).length, 0);
  assert.equal((await list(email, randomUUID())).length, 0);
  assert.equal((await history.getAgentChatArchive(email, agentId, undefined, transaction)).messages.length, 0);
  const beforeCompact = await history.getAgentChatMemoryBatch(email, agentId, 0, transaction);
  assert.equal(beforeCompact.length, 2);
  assert.match(beforeCompact[0].content, /Local Playwright/);
  assert.match(beforeCompact[1].content, /Cloud Steel/);
  await history.clearAgentChatHistory(email, agentId, historyBefore.revision, now, transaction);
  assert.equal((await list()).length, 0);
  assert.equal((await history.getAgentChatArchive(email, agentId, undefined, transaction)).messages.length, 2);
  await transaction.insert(schema.agentChatArchive).values({
    userEmail: email, agentId, role: "assistant", createdAt: now, contextEligible: true, content: "discussion ".repeat(1300),
  });
  const load = createAgentChatMemoryLoader({
    repository: {
      readState: (...args) => history.getAgentChatMemoryState(...args, transaction),
      readBatch: (...args) => history.getAgentChatMemoryBatch(...args, transaction),
      readRecent: (...args) => history.getRecentAgentChatMemory(...args, transaction),
      save: (...args) => history.saveAgentChatMemory(...args, transaction),
    },
    // Simulate a general-purpose compactor dropping the newest result. Both
    // sessions must still be available on the next turn.
    summarize: async (_previous, rows) => rows.find(row => row.content.includes("Local Playwright")).content,
  });
  await load(email, agentId, new AbortController().signal);
  const compacted = await load(email, agentId, new AbortController().signal);
  assert.match(compacted, /Earlier conversation summary[\s\S]+Local Playwright[\s\S]+Cloud Steel[\s\S]+18 deliveries/);
  await transaction.delete(schema.agentConfig).where(eq(schema.agentConfig.agentId, agentId));
  assert.equal((await transaction.select().from(schema.browserSessionSummaries).where(eq(schema.browserSessionSummaries.agentId, agentId))).length, 0);
}
