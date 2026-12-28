import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";

const schema = loadModule("db/schema.ts"), store = loadModule("db/website-monitors.ts");
const config = loadModule("lib/website-monitor.ts").parseMonitorConfig({ name: "Orders", provider: "steel", targetUrl: "https://example.com/orders", timezone: "UTC",
  extraction: { rootSelector: "main", recordSelector: ".order", fields: [{ name: "id", selector: ".id", kind: "text" }], identityField: "id", authenticationText: "Orders" },
  watch: { type: "new-records" } });
assert.ok(config);
const email = "owner@example.test", agentId = randomUUID(), monitorId = randomUUID(), version = randomUUID();
const snapshot = (ids = ["a"], observedAt = new Date(Date.now() - 1000).toISOString()) => ({ observedAt, url: config.targetUrl,
  records: ids.map(id => ({ id: `text:${id}`, values: { id } })), complete: true, authenticationVerified: true });
function monitor(overrides = {}) { return { monitorId, routineId: null, agentId, userEmail: email, version, config, isActive: false,
  nextCheckAt: null, baseline: null, previewSnapshot: null, previewVersion: null, previewedAt: null, reconnectIncidentId: null, lastCheck: null,
  createdAt: new Date(), updatedAt: new Date(), ...overrides }; }
function check(overrides = {}) { return { checkId: randomUUID(), monitorId, agentId, userEmail: email, version, scheduledFor: new Date(), trigger: "manual", status: "running",
  executionId: randomUUID(), leaseExpiresAt: new Date(Date.now() + 300000), snapshot: null, message: null, code: null, matched: false,
  createdAt: new Date(), startedAt: new Date(), finishedAt: null, ...overrides }; }
function claim(row, definition = monitor()) { return { checkId: row.checkId, monitorId, agentId, userEmail: email, version, executionId: row.executionId,
  scheduledFor: row.scheduledFor, config, baseline: definition.baseline }; }

// Actual Drizzle emits and maps every query; this isolated driver persists its
// parameters and exposes resulting rows. No configured database is contacted.
function fixture(initial = {}) {
  const tables = Object.values(schema).filter(value => { try { return Boolean(getTableName(value)); } catch { return false; } });
  const columns = Object.fromEntries(tables.map(table => [getTableName(table), Object.values(getTableColumns(table))]));
  const state = Object.fromEntries(tables.map(table => [getTableName(table), structuredClone(initial[getTableName(table)] ?? [])]));
  const queries = [], transactions = [];
  const convert = (name, field, value) => {
    const type = columns[name].find(column => column.name === field)?.getSQLType();
    if (value == null) return value;
    if (type === "jsonb" && typeof value === "string") return JSON.parse(value);
    if (type?.startsWith("timestamp")) return new Date(value);
    return value;
  };
  const matches = (name, row, query, parameters) => {
    const where = query.split(/\bwhere\b/i)[1]?.split(/\border by\b|\blimit\b|\breturning\b/i)[0] ?? "";
    for (const match of where.matchAll(/(?:"([^"]+)"\.)?"([^"]+)" = \$(\d+)/g)) {
      if (match[1] && match[1] !== name) continue;
      if (row[match[2]] !== parameters[Number(match[3]) - 1]) return false;
    }
    for (const match of where.matchAll(/"([^"]+)" in \(([^)]+)\)/g)) {
      if (!match[2].split(",").map(value => value.trim().replaceAll("'", "")).includes(row[match[1]])) return false;
    }
    for (const match of where.matchAll(/(?:"([^"]+)"\.)?"([^"]+)" <= \$(\d+)/g)) {
      if (match[1] && match[1] !== name) continue;
      if (row[match[2]] == null && where.includes(`"${match[2]}" is null`)) continue;
      if (!(row[match[2]] instanceof Date && row[match[2]].getTime() <= new Date(parameters[Number(match[3]) - 1]).getTime())) return false;
    }
    return true;
  };
  const output = (name, rows, query) => {
    const selected = query.includes(" returning ") ? query.split(" returning ")[1] : query.match(/^select (.+?) from /)?.[1];
    if (!selected) return [];
    const fields = [...selected.matchAll(/(?:"[^"]+"\.)?"([^"]+)"/g)].map(match => match[1]);
    return rows.map(row => fields.map(field => row[field] instanceof Date ? row[field].toISOString() : row[field]));
  };
  const database = drizzle(async (query, parameters) => {
    queries.push({ query, parameters });
    const name = query.match(/^(?:update|insert into) "([^"]+)"/)?.[1] ?? query.match(/ from "([^"]+)"/)?.[1];
    assert.ok(name && state[name], query);
    let rows = state[name].filter(row => matches(name, row, query, parameters));
    if (query.startsWith("select ")) {
      if (query.includes(" inner join ") && name === "websiteMonitorEvents") rows = rows.map(row => ({ ...row,
        ...state.websiteMonitorDeliveries.find(delivery => delivery.eventId === row.eventId) })).filter(row => row.status);
      return { rows: output(name, rows, query) };
    }
    if (query.startsWith("update ")) {
      const set = query.split(" set ")[1].split(" where ")[0];
      for (const match of set.matchAll(/"([^"]+)" = (\$(\d+)|null)/g)) {
        for (const row of rows) row[match[1]] = match[2] === "null" ? null : convert(name, match[1], parameters[Number(match[3]) - 1]);
      }
      return { rows: output(name, rows, query) };
    }
    if (query.startsWith("insert ")) {
      const fields = query.match(/\(([^)]+)\) values /)[1].split(",").map(field => field.trim().replaceAll('"', ''));
      const values = query.match(/ values \(([^)]+)\)/)[1].split(",").map(value => value.trim());
      const row = Object.fromEntries(fields.map((field, index) => {
        const value = values[index];
        const column = columns[name].find(column => column.name === field);
        const supplied = value === "default" ? Array.isArray(column.default) ? [...column.default] : typeof column.default === "object" ? new Date() : column.default ?? null : parameters[Number(value.slice(1)) - 1];
        return [field, convert(name, field, supplied)];
      }));
      const identity = columns[name].find(column => column.primary)?.name;
      const duplicate = state[name].some(existing => identity && existing[identity] === row[identity] || name === "websiteMonitorChecks" &&
        existing.monitorId === row.monitorId && existing.version === row.version && existing.scheduledFor.getTime() === row.scheduledFor.getTime() ||
        name === "websiteMonitorEvents" && existing.checkId === row.checkId);
      if (duplicate) return { rows: [] };
      state[name].push(row);
      return { rows: output(name, [row], query) };
    }
    if (query.startsWith("delete ")) state[name] = state[name].filter(row => !rows.includes(row));
    return { rows: [] };
  });
  database.transaction = async operation => {
    const before = structuredClone(state);
    const transaction = { start: queries.length, end: null }; transactions.push(transaction);
    try { return await operation(database); } catch (error) { Object.assign(state, before); throw error; }
    finally { transaction.end = queries.length; }
  };
  return { database, state, queries, transactions };
}

test("a single server observation cannot activate; two fresh equivalent reads create a silent baseline", async () => {
  const f = fixture({ websiteMonitors: [monitor()] });
  await assert.rejects(store.saveMonitorPreview(email, agentId, monitorId, version, [snapshot()], f.database), error => error.code === "MONITOR_PREVIEW_REQUIRED");
  await assert.rejects(store.setMonitorActive(email, agentId, monitorId, version, true, f.database), error => error.code === "MONITOR_PREVIEW_REQUIRED");
  const first = snapshot(["a"], new Date(Date.now() - 2000).toISOString()), second = snapshot(["a"], new Date(Date.now() - 1000).toISOString());
  const ready = await store.saveMonitorPreview(email, agentId, monitorId, version, [first, second], f.database);
  assert.equal(ready.previewReady, true);
  const active = await store.setMonitorActive(email, agentId, monitorId, version, true, f.database);
  assert.equal(active.isActive, true); assert.deepEqual(JSON.stringify(active.baseline.records), JSON.stringify(second.records));
  assert.equal(f.state.websiteMonitorEvents.length, 0); assert.equal(f.state.agentChatHistory.length, 0);
});

test("owned version locks reject foreign access and stale definition updates", async () => {
  const f = fixture({ websiteMonitors: [monitor()] });
  assert.equal(await store.getMonitorForUser("foreign@example.test", agentId, monitorId, f.database), null);
  await assert.rejects(store.setMonitorActive("foreign@example.test", agentId, monitorId, version, false, f.database), error => error.code === "MONITOR_NOT_FOUND");
  await assert.rejects(store.updateMonitorForUser(email, agentId, monitorId, randomUUID(), config, f.database), error => error.code === "MONITOR_CONFLICT");
  assert.ok(f.queries.filter(({ query }) => query.includes("for update")).every(({ query, parameters }) =>
    query.includes('"websiteMonitors"."userEmail" =') && parameters.includes(email) || parameters.includes("foreign@example.test")));
});

test("owned check history exposes bounded delivery explanations without leaking another owner's receipt", async () => {
  const failed = check({ status: "changed", finishedAt: new Date() }), pending = check(), unrelated = check();
  const failedEvent = randomUUID(), pendingEvent = randomUUID(), foreignEvent = randomUUID();
  const explanation = "Delivery could not be confirmed. ".repeat(1000);
  const f = fixture({ websiteMonitors: [monitor()], websiteMonitorChecks: [failed, pending, unrelated], websiteMonitorEvents: [
    { eventId: failedEvent, checkId: failed.checkId, monitorId, agentId, userEmail: email },
    { eventId: pendingEvent, checkId: pending.checkId, monitorId, agentId, userEmail: email },
    { eventId: foreignEvent, checkId: unrelated.checkId, monitorId, agentId, userEmail: "foreign@example.test" },
  ], websiteMonitorDeliveries: [
    { eventId: failedEvent, status: "failed", result: explanation },
    { eventId: pendingEvent, status: "pending", result: null },
    { eventId: foreignEvent, status: "failed", result: "Another owner's private delivery explanation." },
  ] });
  const result = await store.listMonitorChecksForUser(email, agentId, monitorId, f.database);
  const failedSummary = result.find(row => row.checkId === failed.checkId), pendingSummary = result.find(row => row.checkId === pending.checkId);
  assert.equal(failedSummary.deliveryStatus, "failed");
  assert.equal(failedSummary.deliveryMessage?.length, 16_000);
  assert.ok(failedSummary.deliveryMessage === explanation.slice(0, 16_000), "Expose the stored receipt explanation with its existing storage bound.");
  assert.equal(pendingSummary.deliveryStatus, "pending");
  assert.equal(pendingSummary.deliveryMessage, null);
  assert.equal(Object.hasOwn(result.find(row => row.checkId === unrelated.checkId), "deliveryMessage"), false);
  await assert.rejects(store.listMonitorChecksForUser("foreign@example.test", agentId, monitorId, f.database), error => error.code === "MONITOR_NOT_FOUND");
});

test("editing pauses scheduling, invalidates preview and fences queued/running checks and pending delivery", async () => {
  const running = check(), queued = check({ status: "queued" }), old = monitor({ isActive: true, baseline: snapshot(), previewSnapshot: snapshot(), previewVersion: version,
    previewedAt: new Date(), nextCheckAt: new Date() });
  const f = fixture({ websiteMonitors: [old], websiteMonitorChecks: [running, queued], websiteMonitorDeliveries: [{ eventId: randomUUID(), monitorId, agentId, userEmail: email, version, status: "pending" }] });
  const result = await store.updateMonitorForUser(email, agentId, monitorId, version, { ...config, name: "Updated orders" }, f.database);
  assert.notEqual(result.version, version); assert.equal(result.isActive, false); assert.equal(result.nextCheckAt, null); assert.equal(result.previewReady, false);
  assert.equal(result.baseline, null); assert.ok(f.state.websiteMonitorChecks.every(row => row.status === "cancelled" && row.executionId === null));
  assert.equal(f.state.websiteMonitorDeliveries[0].status, "cancelled");
  assert.equal(await store.finishMonitorCheck(claim(running), { status: "changed", snapshot: snapshot(["a", "b"]), message: "new", matched: true }, new Date(), f.database), false);
});

test("paused definitions and stale execution identities cannot advance baseline or emit events", async () => {
  for (const overrides of [{ isActive: false }, { version: randomUUID() }]) {
    const row = check(), old = monitor({ baseline: snapshot(), isActive: true, ...overrides });
    const f = fixture({ websiteMonitors: [old], websiteMonitorChecks: [row] });
    assert.equal(await store.finishMonitorCheck(claim(row), { status: "changed", snapshot: snapshot(["a", "b"]), message: "new", matched: true }, new Date(), f.database), false);
    assert.equal(f.state.websiteMonitors[0].baseline.records.length, 1); assert.equal(f.state.websiteMonitorEvents.length, 0);
  }
  for (const overrides of [{ executionId: randomUUID() }, { leaseExpiresAt: new Date(Date.now() - 1) }]) {
    const row = check(), f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })], websiteMonitorChecks: [{ ...row, ...overrides }] });
    assert.equal(await store.finishMonitorCheck(claim(row), { status: "changed", snapshot: snapshot(["b"]), message: "new", matched: true }, new Date(), f.database), false);
    assert.equal(f.state.websiteMonitorEvents.length, 0);
  }
});

test("invalid checks retain the active baseline, while valid initial and unchanged checks stay silent", async () => {
  for (const outcome of [{ status: "could-not-check", message: "missing record" }, { status: "changed", message: "incomplete", snapshot: { ...snapshot(), complete: false }, matched: true }]) {
    const row = check(), f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })], websiteMonitorChecks: [row] });
    assert.equal(await store.finishMonitorCheck(claim(row), outcome, new Date(), f.database), true);
    assert.equal(f.state.websiteMonitors[0].baseline.records.length, 1); assert.equal(f.state.websiteMonitorChecks[0].status, "could-not-check");
    assert.equal(f.state.websiteMonitorEvents.length, 0);
  }
  for (const baseline of [null, snapshot()]) {
    const row = check(), f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline })], websiteMonitorChecks: [row] });
    assert.equal(await store.finishMonitorCheck(claim(row), { status: baseline ? "unchanged" : "changed", message: "Valid read", snapshot: snapshot(), matched: !baseline }, new Date(), f.database), true);
    assert.equal(f.state.websiteMonitorChecks[0].status, "unchanged"); assert.equal(f.state.websiteMonitorEvents.length, 0); assert.equal(f.state.agentChatHistory.length, 0);
  }
});

test("matched completion atomically writes one event, display-only chat and delivery intent, and a duplicate finish is inert", async () => {
  const row = check(), f = fixture({ agentConfig: [{ agentId, userEmail: email, tools: ["slack"] }], websiteMonitors: [monitor({ isActive: true, baseline: snapshot(), config: { ...config, notification: { tools: ["slack"] } } })], websiteMonitorChecks: [row] });
  const outcome = { status: "changed", snapshot: snapshot(["a", "b"]), message: "New order b", matched: true };
  assert.equal(await store.finishMonitorCheck(claim(row), outcome, new Date(), f.database), true);
  assert.equal(f.state.websiteMonitors[0].baseline.records.length, 2); assert.equal(f.state.websiteMonitorEvents.length, 1);
  assert.equal(f.state.websiteMonitorDeliveries.length, 1); assert.equal(f.state.agentChatHistory[0].messages.length, 1);
  assert.equal(f.state.agentChatHistory[0].messages[0].source.runId, f.state.websiteMonitorEvents[0].eventId);
  assert.equal(await store.finishMonitorCheck(claim(row), outcome, new Date(), f.database), false);
  assert.equal(f.state.websiteMonitorEvents.length, 1); assert.equal(f.state.agentChatHistory[0].messages.length, 1);
});

test("one reconnect notice persists until a valid read clears the incident", async () => {
  const f = fixture({ agentConfig: [{ agentId, userEmail: email, tools: [] }], websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })] });
  const finish = async outcome => { const row = check(); f.state.websiteMonitorChecks.push(row); return store.finishMonitorCheck(claim(row), outcome, new Date(), f.database); };
  await finish({ status: "reconnection-required", message: "Reconnect website" });
  const incident = f.state.websiteMonitors[0].reconnectIncidentId;
  assert.ok(incident); await finish({ status: "reconnection-required", message: "Still needs access" });
  assert.equal(f.state.websiteMonitorEvents.length, 1); assert.equal(f.state.agentChatHistory[0].messages.length, 1);
  await finish({ status: "unchanged", snapshot: snapshot(), message: "valid", matched: false });
  assert.equal(f.state.websiteMonitors[0].reconnectIncidentId, null);
  await finish({ status: "reconnection-required", message: "New access interruption" });
  assert.equal(f.state.websiteMonitorEvents.length, 2); assert.equal(f.state.agentChatHistory[0].messages.length, 2);
});

test("duplicate recovery preserves a live check and its original execution can finish once", async () => {
  const row = check(), f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })], websiteMonitorChecks: [row] });
  assert.equal(await store.claimMonitorCheck(row.checkId, new Date(), f.database), null);
  assert.equal(await store.recoverInterruptedMonitorCheck(row.checkId, "Duplicate invocation", new Date(), f.database), false);
  assert.equal(await store.recoverMonitorCheckFailure(row.checkId, "Another duplicate", new Date(), f.database), false);
  assert.equal(f.state.websiteMonitorChecks[0].status, "running");
  const outcome = { status: "unchanged", snapshot: snapshot(), message: "Original current execution completed", matched: false };
  assert.equal(await store.finishMonitorCheck(claim(row), outcome, new Date(), f.database), true);
  assert.equal(await store.finishMonitorCheck(claim(row), outcome, new Date(), f.database), false);
  assert.equal(f.state.websiteMonitorChecks[0].message, outcome.message);
});

test("only an expired, absent or malformed check lease can recover without replacing its baseline", async () => {
  for (const leaseExpiresAt of [new Date(Date.now() - 1), null, "invalid"]) {
    const row = check({ leaseExpiresAt }), f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })], websiteMonitorChecks: [row] });
    assert.equal(await store.recoverInterruptedMonitorCheck(row.checkId, "Execution expired", new Date(), f.database), true);
    assert.equal(f.state.websiteMonitorChecks[0].status, "could-not-check");
    assert.equal(f.state.websiteMonitors[0].baseline.records.length, 1);
    assert.equal(await store.recoverInterruptedMonitorCheck(row.checkId, "Duplicate recovery", new Date(), f.database), false);
    assert.equal(await store.finishMonitorCheck(claim(row), { status: "changed", snapshot: snapshot(["a", "b"]), message: "Too late", matched: true }, new Date(), f.database), false);
  }
});

test("duplicate delivery recovery preserves a live dispatch and its confirmed outcome", async () => {
  const eventId = randomUUID(), f = fixture({ agentConfig: [{ agentId, userEmail: email, tools: ["slack"] }], websiteMonitors: [monitor({ isActive: true })],
    websiteMonitorDeliveries: [{ eventId, monitorId, agentId, userEmail: email, version, tools: ["slack"], message: "new", status: "pending", createdAt: new Date() }] });
  const dispatch = await store.claimMonitorDelivery(eventId, f.database);
  assert.ok(dispatch); assert.equal(await store.claimMonitorDelivery(eventId, f.database), null);
  assert.equal(await store.recoverInterruptedMonitorDelivery(eventId, "Duplicate invocation", new Date(), f.database), false);
  assert.equal(f.state.websiteMonitorDeliveries[0].status, "dispatched");
  assert.equal(await store.finishMonitorDelivery(eventId, dispatch.executionId, { status: "delivered", message: "Confirmed" }, f.database), true);
  assert.equal(await store.recoverInterruptedMonitorDelivery(eventId, "Late duplicate", new Date(Date.now() + 600000), f.database), false);
  assert.equal(await store.finishMonitorDelivery(eventId, dispatch.executionId, { status: "uncertain" }, f.database), false);
  assert.equal(f.state.websiteMonitorDeliveries[0].status, "delivered");
  assert.equal(f.state.websiteMonitorDeliveries[0].result, "Confirmed");
});

test("delivery recovery accepts the exact expiry boundary and missing dispatch time", async () => {
  const now = new Date("2030-01-01T00:05:00.000Z");
  for (const dispatchedAt of [new Date("2030-01-01T00:00:00.001Z"), new Date("2030-01-01T00:00:00.000Z"), null]) {
    const eventId = randomUUID(), executionId = randomUUID(), f = fixture({ websiteMonitorDeliveries: [
      { eventId, monitorId, agentId, userEmail: email, version, executionId, status: "dispatched", dispatchedAt, createdAt: new Date() },
    ] });
    const expired = dispatchedAt == null || dispatchedAt.getTime() <= now.getTime() - 300000;
    assert.equal(await store.recoverInterruptedMonitorDelivery(eventId, "Expired dispatch", now, f.database), expired);
    assert.equal(f.state.websiteMonitorDeliveries[0].status, expired ? "uncertain" : "dispatched");
    if (expired) {
      assert.equal(await store.claimMonitorDelivery(eventId, f.database), null);
      assert.equal(await store.finishMonitorDelivery(eventId, executionId, { status: "delivered" }, f.database), false);
    }
  }
});

test("pending discovery reconciles expired dispatches before selecting without republishing them", async () => {
  const pending = randomUUID(), live = randomUUID(), expired = randomUUID(), absent = randomUUID(), confirmed = randomUUID();
  const f = fixture({ websiteMonitorDeliveries: [
    { eventId: pending, monitorId, status: "pending", createdAt: new Date() },
    { eventId: live, monitorId, status: "dispatched", dispatchedAt: new Date(), createdAt: new Date() },
    { eventId: expired, monitorId, status: "dispatched", dispatchedAt: new Date(Date.now() - 300001), createdAt: new Date() },
    { eventId: absent, monitorId, status: "dispatched", dispatchedAt: null, createdAt: new Date() },
    { eventId: confirmed, monitorId, status: "delivered", dispatchedAt: new Date(Date.now() - 600000), createdAt: new Date() },
  ].map(row => ({ ...row, agentId, userEmail: email, version })) });
  const result = await store.listPendingMonitorDeliveries(f.database);
  assert.deepEqual(JSON.stringify(result), JSON.stringify([{ eventId: pending, monitorId }]));
  assert.equal(f.state.websiteMonitorDeliveries.find(row => row.eventId === live).status, "dispatched");
  assert.ok([expired, absent].every(eventId => f.state.websiteMonitorDeliveries.find(row => row.eventId === eventId).status === "uncertain"));
  assert.equal(store.MONITOR_DELIVERY_LEASE_MS, 300000);
  assert.equal(f.state.websiteMonitorDeliveries.find(row => row.eventId === confirmed).status, "delivered");
  assert.match(f.queries[0].query, /^update "websiteMonitorDeliveries"/);
  assert.match(f.queries[1].query, /^select /);
  assert.equal(f.transactions.length, 0, "Commit expired reconciliation before pending discovery.");
  assert.equal(await store.claimMonitorDelivery(expired, f.database), null);
  assert.equal(await store.claimMonitorDelivery(absent, f.database), null);
});

test("external delivery is committed once before dispatch, fenced after pause, and interrupted delivery cannot replay", async () => {
  const eventId = randomUUID(), delivery = { eventId, monitorId, agentId, userEmail: email, version, tools: ["slack"], message: "new", status: "pending", executionId: null, createdAt: new Date() };
  const f = fixture({ agentConfig: [{ agentId, userEmail: email, tools: ["slack"] }], websiteMonitors: [monitor({ isActive: true })], websiteMonitorDeliveries: [delivery] });
  const dispatch = await store.claimMonitorDelivery(eventId, f.database);
  assert.ok(dispatch); assert.equal(f.state.websiteMonitorDeliveries[0].status, "dispatched");
  assert.equal(await store.claimMonitorDelivery(eventId, f.database), null);
  assert.equal(await store.authorizeMonitorDelivery(dispatch, f.database), true);
  f.state.websiteMonitors[0].isActive = false;
  assert.equal(await store.authorizeMonitorDelivery(dispatch, f.database), false);
  assert.equal(await store.recoverInterruptedMonitorDelivery(eventId, "Execution was lost", new Date(), f.database), false);
  assert.equal(await store.recoverInterruptedMonitorDelivery(eventId, "Execution was lost", new Date(Date.now() + 300001), f.database), true);
  assert.equal(f.state.websiteMonitorDeliveries[0].status, "uncertain");
  assert.equal(await store.claimMonitorDelivery(eventId, f.database), null);
  assert.equal(await store.finishMonitorDelivery(eventId, dispatch.executionId, { status: "delivered" }, f.database), false);
});

test("occurrence uniqueness includes monitor, definition UUID and scheduled time; retention preserves baseline and unresolved delivery", async () => {
  const table = schema.websiteMonitorChecks;
  const { getTableConfig } = await import("drizzle-orm/pg-core");
  const unique = getTableConfig(table).indexes.find(index => index.config.name === "website_monitor_checks_occurrence_unique");
  assert.equal(unique.config.unique, true); assert.deepEqual(unique.config.columns.map(column => column.name), ["monitorId", "version", "scheduledFor"]);
  const source = await readFile(new URL("../db/website-monitors.ts", import.meta.url), "utf8");
  const retention = source.slice(source.indexOf("export async function pruneMonitorHistory"));
  assert.doesNotMatch(retention, /baseline\s*:/); assert.match(retention, /'pending','dispatched','uncertain'/);
  const f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })] });
  await store.pruneMonitorHistory(new Date(Date.now() + 31 * 86400000), f.database);
  assert.equal(f.state.websiteMonitors[0].baseline.records.length, 1);
});

test("stale reconciliation locks monitor before check and commits before discovery; pruning never acquires a monitor after receipt locks", async () => {
  const expired = check({ leaseExpiresAt: new Date(Date.now() - 1000) });
  const f = fixture({ websiteMonitors: [monitor({ isActive: true, baseline: snapshot() })], websiteMonitorChecks: [expired] });
  await store.enqueueDueMonitorChecks(new Date(), f.database);
  assert.equal(f.state.websiteMonitorChecks[0].status, "could-not-check");
  assert.equal(f.state.websiteMonitors[0].baseline.records.length, 1);
  assert.equal(f.transactions.length, 2);
  const reconciliation = f.queries.slice(f.transactions[0].start, f.transactions[0].end).map(row => row.query);
  const acquired = reconciliation.filter(query => query.includes("for update"));
  assert.match(acquired[0], /from "websiteMonitors"/); assert.match(acquired[1], /from "websiteMonitorChecks"/);
  const discovery = f.queries.slice(f.transactions[1].start, f.transactions[1].end).map(row => row.query);
  assert.ok(discovery.every(query => !query.startsWith('update "websiteMonitorChecks"')));
  const before = f.transactions.length;
  await store.pruneMonitorHistory(new Date(Date.now() + 31 * 86400000), f.database);
  for (const transaction of f.transactions.slice(before)) {
    assert.ok(f.queries.slice(transaction.start, transaction.end).every(({ query }) => !query.startsWith('update "websiteMonitors"')),
      "Definition metadata cleanup must commit before child receipt retention starts.");
  }
});

test("converting a browser routine fences an already-running manual execution", () => {
  const runs = loadModule("db/routine-runs.ts");
  const definition = { name: "Reviewed routine", goal: "Read records", instructions: "Read records", tools: [],
    schedule: { frequency: "daily", timezone: "UTC", time: "09:00", startDate: "2030-01-01", days: [], monthDay: null },
    browser: { provider: "steel", timeoutSeconds: 180, maxActions: 28 } };
  assert.equal(runs.routineRunDefinitionAuthorized({ definition, trigger: "manual", cancelRequested: false },
    { ...definition, mode: "monitor", isActive: false, agentTools: [] }), false,
  "Manual runs must not retain authority after in-place monitor conversion");
});

test("the scoped installer rejects altered migration source before any storage call", async () => {
  const { installWebsiteMonitorsSchema } = await import("../scripts/website-monitors-schema.mjs");
  const source = await readFile(new URL("../drizzle/0013_website_monitors.sql", import.meta.url), "utf8");
  let calls = 0;
  await assert.rejects(installWebsiteMonitorsSchema(async () => { calls++; return []; }, source.replace("DEFAULT 'routine'", "DEFAULT 'monitor'")), /differs from the reviewed additive migration/);
  assert.equal(calls, 0);
  await assert.rejects(installWebsiteMonitorsSchema(async query => { calls++; return query.includes("pg_advisory") ? [] : [{ table_name: "routines" }]; }, source), /requires existing owned routine/);
  assert.equal(calls, 2);
  await assert.rejects(installWebsiteMonitorsSchema(async query => query.includes("pg_advisory") ? [] : [], source.replace(/\r?\n/g, "\r\n")), /requires existing owned routine/);
});
test("the scoped installer accepts existing catalog references visible without a schema qualifier", async () => {
  const { installWebsiteMonitorsSchema } = await import("../scripts/website-monitors-schema.mjs");
  const source = await readFile(new URL("../drizzle/0013_website_monitors.sql", import.meta.url), "utf8");
  const tables = [schema.websiteMonitors, schema.websiteMonitorChecks, schema.websiteMonitorEvents, schema.websiteMonitorDeliveries];
  const columnCatalog = table => Object.values(getTableColumns(table)).map(column => ({ name: column.name,
    type: column.getSQLType().replace("varchar", "character varying"), required: column.notNull,
    default_value: column.default === undefined ? null : typeof column.default === "boolean" ? String(column.default)
      : typeof column.default === "string" ? `'${column.default}'::character varying` : "now()",
  }));
  const quotedColumns = columns => columns.map(column => `"${column.name}"`).join(", ");
  const constraints = [], indexes = [];
  for (const table of tables) {
    const name = getTableName(table), config = getTableConfig(table);
    for (const column of Object.values(getTableColumns(table))) {
      if (column.primary) constraints.push({ table_name: name, name: `${name}_pkey`, definition: `PRIMARY KEY ("${column.name}")` });
      if (column.isUnique) constraints.push({ table_name: name, name: column.uniqueName, definition: `UNIQUE ("${column.name}")` });
    }
    for (const key of config.foreignKeys) {
      const reference = key.reference();
      // pg_get_constraintdef omits a target schema visible in search_path and
      // prints update/delete actions in catalog order rather than SQL order.
      constraints.push({ table_name: name, name: key.getName(), definition:
        `FOREIGN KEY (${quotedColumns(reference.columns)}) REFERENCES "${getTableName(reference.foreignTable)}"(${quotedColumns(reference.foreignColumns)})`
          + (key.onUpdate === "no action" ? "" : ` ON UPDATE ${key.onUpdate.toUpperCase()}`)
          + (key.onDelete === "no action" ? "" : ` ON DELETE ${key.onDelete.toUpperCase()}`) });
    }
    for (const index of config.indexes) indexes.push({ table_name: name, name: index.config.name,
      definition: `CREATE ${index.config.unique ? "UNIQUE " : ""}INDEX "${index.config.name}" ON public."${name}" USING btree (${quotedColumns(index.config.columns)})` });
  }
  const calls = [];
  const query = async (text, parameters = []) => {
    calls.push(text);
    if (text.includes("pg_advisory_xact_lock")) return [];
    if (text.includes("table_name IN ('routines'")) return ["routines", "routineRuns", "agentConfig"].map(table_name => ({ table_name }));
    if (text.includes("information_schema.tables")) return tables.map(table => ({ table_name: getTableName(table) }));
    if (text.includes("FROM pg_attribute attribute")) return columnCatalog(parameters[0] === "routines" ? schema.routines : tables.find(table => getTableName(table) === parameters[0]));
    if (text.includes("FROM pg_constraint")) return constraints;
    if (text.includes("FROM pg_indexes")) return indexes;
    assert.fail(`An equivalent existing schema must not run DDL: ${text}`);
  };
  assert.equal(await installWebsiteMonitorsSchema(query, source), "existing");
  assert.ok(calls.every(text => /^SELECT /i.test(text)), "An equivalent catalog requires no storage changes.");
});

test("migration identity constraint names match Drizzle's complete schema manifest", async () => {
  const source = await readFile(new URL("../drizzle/0013_website_monitors.sql", import.meta.url), "utf8");
  for (const table of [schema.websiteMonitors, schema.websiteMonitorEvents]) {
    for (const column of Object.values(getTableColumns(table)).filter(column => column.isUnique)) {
      assert.ok(source.includes(`CONSTRAINT "${column.uniqueName}"`), `${getTableName(table)}.${column.name} requires its schema identity name`);
    }
  }
});

test("fresh PostgreSQL migrations preserve conversion history and enforce monitor events and delivery fences in a rolled-back namespace", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Disposable PostgreSQL verification is enabled by database CI.",
}, async t => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  const { db } = loadModule("db/index.ts"), { sql, eq } = await import("drizzle-orm");
  t.after(() => db.$client.end());
  const namespace = `ae_monitor_fixture_${randomUUID().replaceAll("-", "")}`;
  assert.match(namespace, /^ae_monitor_fixture_[a-f0-9]{32}$/);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  const statements = [];
  for (const entry of journal.entries) {
    const source = (await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"))
      .replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(source, /"public"\s*\./);
    statements.push(...source.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean));
  }
  const rollback = new Error("Rollback only the generated monitoring fixture namespace.");
  await assert.rejects(db.transaction(async transaction => {
    await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    for (const statement of statements) await transaction.execute(sql.raw(statement));
    const { installWebsiteMonitorsSchema } = await import("../scripts/website-monitors-schema.mjs");
    const originalSource = await readFile(new URL("../drizzle/0013_website_monitors.sql", import.meta.url), "utf8");
    const scopedQuery = async (text, parameters = []) => {
      const query = text.replaceAll("'public'", `'${namespace}'`).replace(/\bpublic\./g, `"${namespace}".`);
      const result = await transaction.execute(sql.raw(query.replace(/\$(\d+)/g, (_, position) => {
        const value = parameters[Number(position) - 1];
        // Test-only catalog parameters contain generated names; no user data.
        if (Array.isArray(value)) return `ARRAY[${value.map(item => `'${item}'`).join(",")}]`;
        assert.match(value, /^(?:routines|websiteMonitor(?:s|Checks|Events|Deliveries))$/);
        return `'${value}'`;
      })));
      const rows = Array.isArray(result) ? result : result.rows;
      return rows.map(row => row.definition ? { ...row, definition: row.definition.replaceAll(`"${namespace}".`, "public.").replaceAll(`${namespace}.`, "public.") } : row);
    };
    assert.equal(await installWebsiteMonitorsSchema(scopedQuery, originalSource), "existing");
    const fixtureEmail = `monitor-${randomUUID()}@example.invalid`, fixtureAgent = randomUUID(), routineId = randomUUID();
    await transaction.insert(schema.users).values({ email: fixtureEmail });
    await transaction.insert(schema.agentConfig).values({ agentId: fixtureAgent, userEmail: fixtureEmail, name: "Monitor fixture", agentImage: "fixture", tools: ["slack"] });
    const schedule = { frequency: "weekly", startDate: "2030-01-01", time: "09:00", timezone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], monthDay: null };
    const definition = { name: "Fixture", goal: "Read fixture", instructions: "Read records", schedule, tools: [], browser: { provider: "steel", timeoutSeconds: 180, maxActions: 28 } };
    await transaction.insert(schema.routines).values({ ...definition, routineId, agentId: fixtureAgent, userEmail: fixtureEmail, isActive: true, nextRunAt: new Date() });
    const runs = loadModule("db/routine-runs.ts"), crud = loadModule("db/routines.ts");
    const saved = await crud.getRoutineForUser(fixtureEmail, fixtureAgent, routineId, transaction);
    const oldScheduled = randomUUID(), oldManual = randomUUID(), pastReceipt = randomUUID();
    await transaction.insert(schema.routineRuns).values([
      { runId: oldScheduled, routineId, agentId: fixtureAgent, userEmail: fixtureEmail, schedule, definition, scheduledFor: new Date(Date.now() - 1000), status: "queued" },
      { runId: oldManual, routineId, agentId: fixtureAgent, userEmail: fixtureEmail, schedule, definition, scheduledFor: new Date(), trigger: "manual", status: "queued" },
      { runId: pastReceipt, routineId, agentId: fixtureAgent, userEmail: fixtureEmail, schedule, definition, scheduledFor: new Date(Date.now() - 86400000), status: "succeeded", response: "Retained past result" },
    ]);
    const manualClaim = await runs.claimRoutineRun(oldManual, new Date(), transaction);
    assert.ok(manualClaim);
    const created = await store.createMonitorForUser(fixtureEmail, fixtureAgent, { ...config, notification: { tools: ["slack"] } }, { routineId, expectedVersion: saved.version }, transaction);
    assert.equal(created.routineId, routineId); assert.equal(created.isActive, false);
    assert.equal(await crud.getRoutineForUser(fixtureEmail, fixtureAgent, routineId, transaction), null);
    assert.equal(await runs.authorizeRoutineRunDispatch(oldManual, new Date(), "external", manualClaim.executionId, transaction), false);
    const [converted] = await transaction.select().from(schema.routines).where(eq(schema.routines.routineId, routineId));
    assert.equal(converted.mode, "monitor"); assert.equal(converted.isActive, false); assert.equal(converted.nextRunAt, null);
    const receipts = await transaction.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId));
    assert.equal(receipts.length, 3); assert.equal(receipts.find(row => row.runId === pastReceipt).response, "Retained past result");
    assert.ok(receipts.filter(row => row.runId !== pastReceipt).every(row => row.status === "cancelled" && row.cancelRequested));
    const first = snapshot(["a"], new Date(Date.now() - 2000).toISOString()), second = snapshot(["a"], new Date(Date.now() - 1000).toISOString());
    await assert.rejects(store.saveMonitorPreview(fixtureEmail, fixtureAgent, created.monitorId, created.version, [first], transaction), error => error.code === "MONITOR_PREVIEW_REQUIRED");
    await store.saveMonitorPreview(fixtureEmail, fixtureAgent, created.monitorId, created.version, [first, second], transaction);
    await store.setMonitorActive(fixtureEmail, fixtureAgent, created.monitorId, created.version, true, transaction);
    const queued = await store.enqueueManualMonitorCheck(fixtureEmail, fixtureAgent, created.monitorId, created.version, transaction);
    const currentClaim = await store.claimMonitorCheck(queued.checkId, new Date(), transaction);
    assert.ok(currentClaim); assert.equal(await store.claimMonitorCheck(queued.checkId, new Date(), transaction), null);
    assert.equal(await store.recoverInterruptedMonitorCheck(queued.checkId, "Duplicate live invocation", new Date(), transaction), false);
    assert.equal(await store.finishMonitorCheck(currentClaim, { status: "changed", message: "New order b", snapshot: snapshot(["a", "b"]), matched: true }, new Date(), transaction), true);
    assert.equal(await store.finishMonitorCheck(currentClaim, { status: "changed", message: "Repeat", snapshot: snapshot(["a", "b"]), matched: true }, new Date(), transaction), false);
    const interruptedCheck = await store.enqueueManualMonitorCheck(fixtureEmail, fixtureAgent, created.monitorId, created.version, transaction);
    const interruptedClaim = await store.claimMonitorCheck(interruptedCheck.checkId, new Date(), transaction);
    assert.ok(interruptedClaim);
    assert.equal(await store.recoverInterruptedMonitorCheck(interruptedCheck.checkId, "Duplicate live invocation", new Date(), transaction), false);
    await transaction.update(schema.websiteMonitorChecks).set({ leaseExpiresAt: new Date(Date.now() - 1) }).where(eq(schema.websiteMonitorChecks.checkId, interruptedCheck.checkId));
    assert.equal(await store.recoverInterruptedMonitorCheck(interruptedCheck.checkId, "Expired invocation", new Date(), transaction), true);
    assert.equal(await store.finishMonitorCheck(interruptedClaim, { status: "unchanged", message: "Late completion", snapshot: snapshot(["a", "b"]) }, new Date(), transaction), false);
    const [event] = await transaction.select().from(schema.websiteMonitorEvents).where(eq(schema.websiteMonitorEvents.checkId, queued.checkId));
    assert.ok(event); const delivery = await store.claimMonitorDelivery(event.eventId, transaction); assert.ok(delivery);
    assert.equal(await store.claimMonitorDelivery(event.eventId, transaction), null);
    assert.equal(await store.recoverInterruptedMonitorDelivery(event.eventId, "Duplicate live invocation", new Date(), transaction), false);
    await store.setMonitorActive(fixtureEmail, fixtureAgent, created.monitorId, created.version, false, transaction);
    assert.equal(await store.authorizeMonitorDelivery(delivery, transaction), false);
    await transaction.update(schema.websiteMonitorDeliveries).set({ dispatchedAt: new Date(Date.now() - store.MONITOR_DELIVERY_LEASE_MS) }).where(eq(schema.websiteMonitorDeliveries.eventId, event.eventId));
    assert.equal(await store.recoverInterruptedMonitorDelivery(event.eventId, "Fixture interruption", new Date(), transaction), true);
    assert.equal(await store.claimMonitorDelivery(event.eventId, transaction), null);
    assert.equal(await store.finishMonitorDelivery(event.eventId, delivery.executionId, { status: "delivered" }, transaction), false);
    const [history] = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.agentId, fixtureAgent));
    assert.equal(history.messages.filter(message => message.source?.runId === event.eventId).length, 1);
    await store.pruneMonitorHistory(new Date(Date.now() + 31 * 86400000), transaction);
    const after = await store.getMonitorForUser(fixtureEmail, fixtureAgent, created.monitorId, transaction);
    assert.equal(after.baseline.records.length, 2);
    const [uncertain] = await transaction.select().from(schema.websiteMonitorDeliveries).where(eq(schema.websiteMonitorDeliveries.eventId, event.eventId));
    assert.equal(uncertain.status, "uncertain"); assert.equal(uncertain.message, "New order b");
    throw rollback;
  }), error => error === rollback);
});
