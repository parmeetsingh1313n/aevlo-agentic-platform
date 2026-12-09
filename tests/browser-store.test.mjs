import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { PgDialect } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";
const filename = resolve("db/agent-browsers.ts"), nativeRequire = createRequire(filename), target = { exports: {} };
const schema = loadModule("db/schema.ts");
runInNewContext(ts.transpileModule(readFileSync(filename,"utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module: target, exports: target.exports, require: name => name === "server-only" ? {} : name === "@/db" ? { db: {}, ...schema } : name.startsWith("@/lib/") ? loadModule(`${name.slice(2)}.ts`) : nativeRequire(name), process, Error }, { filename });
const timestamp = new Date("2026-12-06T10:00:00Z"), email = "owner@example.test", agent = "12345678-1234-4234-8234-123456789abc";
function database(results = [{ agentId: agent }]) {
  const calls = [], dialect = new PgDialect();
  return { calls, update: table => ({ set: patch => ({ where: condition => { calls.push({ table, patch, query: dialect.sqlToQuery(condition) }); return { returning: async () => results }; } }) }) };
}
test("lease renewal fences owner agent provider token and unexpired deadline in the database", async () => {
  const db = database(), store = target.exports.createAgentBrowserStore(db, () => timestamp);
  assert.equal(typeof store.renew, "function"); await store.renew(` ${email.toUpperCase()} `, agent, "steel", "owned-lease");
  const call = db.calls[0]; assert.equal(call.patch.leaseExpiresAt.getTime(), timestamp.getTime() + 180_000);
  assert.deepEqual(call.query.params.map(value => value instanceof Date ? value.toISOString() : value), [email, agent, "steel", "owned-lease", timestamp.toISOString()]);
  assert.match(call.query.sql, /"leaseExpiresAt" > /);
});
test("expired or replaced operation leases cannot be renewed", async () => {
  const store = target.exports.createAgentBrowserStore(database([]), () => timestamp);
  assert.equal(typeof store.renew, "function"); await assert.rejects(store.renew(email, agent, "steel", "lost-lease"), error => error.message === "BROWSER_LEASE_LOST");
});

test("closure storage selects durable identity and reason on owner-scoped reads", async () => {
  const record = { agentId: agent, provider: "steel", userEmail: email, sessionId: null, status: "stopped", closedSessionId: "closed-browser", closeReason: "inactivity" };
  const selections = [];
  const database = { select: selection => ({ from: () => ({ where: () => ({ limit: async () => { selections.push(selection); return selection.closedSessionId ? [record] : [{ agentId: agent }]; } }) }) }) };
  const result = await target.exports.createAgentBrowserStore(database).read(email, agent, "steel");
  assert.ok(selections.at(-1).closedSessionId); assert.ok(selections.at(-1).closeReason);
  assert.equal(result.closedSessionId, "closed-browser"); assert.equal(result.closeReason, "inactivity");
});
test("durable registry cleanup query excludes finished rows and bounds expiry/idle work", async () => {
  assert.equal(typeof target.exports.createSteelBrowserRegistry, "function");
  const calls = []; const db = { select: () => ({ from: table => ({ where: condition => ({ orderBy: () => ({ limit: async limit => { calls.push({ table, query: new PgDialect().sqlToQuery(condition), limit }); return []; } }) }) }) }) };
  const registry = target.exports.createSteelBrowserRegistry(db); await registry.pendingCleanup(timestamp, 20);
  assert.equal(calls[0].limit, 20); assert.ok(calls[0].query.params.includes("closed") && calls[0].query.params.includes("rejected")); assert.ok(calls[0].query.params.some(value => String(value) === "2026-12-06T09:50:00.000Z"));
});


test("cleanup does not let quarantined creates starve known sessions before their expiry", async () => {
  const calls = []; const db = { select: () => ({ from: () => ({ where: condition => ({ orderBy: () => ({ limit: async () => { calls.push(new PgDialect().sqlToQuery(condition)); return []; } }) }) }) }) };
  await target.exports.createSteelBrowserRegistry(db).pendingCleanup(timestamp, 2); assert.match(calls[0].sql, /"sessionId" is not null/);
});

test("cleanup selects deleted agent owners immediately and exposes the correlated orphan status", async () => {
  const calls = [];
  const database = { select: selection => ({ from: () => ({ where: condition => ({ orderBy: () => ({ limit: async () => { calls.push({ selection, query: new PgDialect().sqlToQuery(condition) }); return []; } }) }) }) }) };
  await target.exports.createSteelBrowserRegistry(database).pendingCleanup(timestamp, 2);
  assert.ok(calls[0].selection?.orphaned, "Cleanup rows expose orphan ownership to the closing adapter.");
  const orphanSql = new PgDialect().sqlToQuery(calls[0].selection.orphaned).sql;
  assert.match(orphanSql, /not exists \(select 1 from "agentConfig"/);
  assert.match(orphanSql, /"agentConfig"\."agentId" = "steelBrowserSessions"\."agentId"/);
  assert.match(orphanSql, /"agentConfig"\."userEmail" = "steelBrowserSessions"\."userEmail"/);
  assert.match(calls[0].query.sql, / or not exists /);
});

test("cleanup selects acknowledged sessions three minutes before remote expiry", async () => {
  const calls = [];
  const database = { select: () => ({ from: () => ({ where: condition => ({ orderBy: () => ({ limit: async () => { calls.push(new PgDialect().sqlToQuery(condition)); return []; } }) }) }) }) };
  await target.exports.createSteelBrowserRegistry(database).pendingCleanup(timestamp, 2);
  assert.ok(calls[0].params.some(value => String(value) === "2026-12-06T10:03:00.000Z"), "Early cleanup leaves a margin for cron cadence and provider close.");
});

test("retired provider arguments never enter browser ownership storage", async () => {
  const store = target.exports.createAgentBrowserStore({}, () => timestamp);
  for (const provider of ["firecrawl", "browserbase"]) {
    for (const operation of [() => store.read(email, agent, provider), () => store.acquire(email, agent, provider),
      () => store.save(email, agent, provider, "lease", { sessionId: "old-provider-session" }),
      () => store.renew(email, agent, provider, "lease"), () => store.release(email, agent, provider, "lease")]) {
      await assert.rejects(operation, error => error.message === "BROWSER_PROVIDER_INVALID");
    }
  }
});

test("profile ownership lookup prioritizes quarantined writers before deterministic newest Steel records", async () => {
  const calls = [], record = { creationKey: "latest-create", profileId: "profile-uuid", userEmail: email, agentId: agent };
  const database = { select: () => ({ from: table => ({ where: condition => ({ orderBy: (...ordering) => ({ limit: async limit => {
    calls.push({ table, condition: new PgDialect().sqlToQuery(condition), ordering: ordering.map(value => new PgDialect().sqlToQuery(value)), limit }); return [record];
  } }) }) }) }) };
  assert.equal(typeof target.exports.createSteelBrowserRegistry, "function");
  const registry = target.exports.createSteelBrowserRegistry(database);
  assert.equal(typeof registry.byProfile, "function");
  assert.equal(await registry.byProfile("profile-uuid"), record);
  assert.match(calls[0].condition.sql, /"steelBrowserSessions"\."profileId" = /);
  assert.deepEqual(calls[0].condition.params, ["profile-uuid"]);
  assert.match(calls[0].ordering[0].sql, /"steelBrowserSessions"\."state" not in .* desc/);
  assert.deepEqual(calls[0].ordering[0].params, ["closed", "rejected"]);
  assert.match(calls[0].ordering[1].sql, /"steelBrowserSessions"\."updatedAt" desc/);
  assert.match(calls[0].ordering[2].sql, /"steelBrowserSessions"\."createdAt" desc/);
  assert.match(calls[0].ordering[3].sql, /"steelBrowserSessions"\."creationKey" desc/);
  assert.equal(calls[0].limit, 1);
});

test("concurrent creation-key claims cannot return or overwrite another owner's registry row", async () => {
  const rows = new Map();
  const database = { insert: table => ({ values: record => ({ onConflictDoNothing: () => ({ returning: async () => {
    assert.equal(table, schema.steelBrowserSessions);
    if (rows.has(record.creationKey)) return [];
    rows.set(record.creationKey, structuredClone(record)); return [structuredClone(record)];
  } }) }) }) };
  const registry = target.exports.createSteelBrowserRegistry(database);
  const original = { creationKey: "same-creation", userEmail: email, agentId: agent, ownerKey: "owner-one", profileId: null,
    sessionId: null, state: "pending", createdAt: timestamp, expiresAt: null, lastActivityAt: null, updatedAt: timestamp };
  const competing = { ...original, userEmail: "other@example.test", ownerKey: "owner-two" };
  const result = await Promise.allSettled([registry.begin(original), registry.begin(competing)]);
  assert.equal(result[0].status, "fulfilled");
  assert.equal(result[0].value.userEmail, email);
  assert.equal(result[1].status, "rejected");
  assert.equal(result[1].reason.message, "BROWSER_CREATE_ALREADY_REGISTERED");
  assert.equal(rows.size, 1);
  assert.equal(rows.get("same-creation").ownerKey, "owner-one");
});
