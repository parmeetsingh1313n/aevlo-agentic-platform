import assert from 'node:assert/strict';
import test from 'node:test';
import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { loadModule } from './helpers/load-ts-module.mjs';

const schema = loadModule('db/schema.ts');
const crud = loadModule('db/routines.ts');
const runs = loadModule('db/routine-runs.ts');
const agentId = '11111111-1111-4111-8111-111111111111';
const routineId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const executionId = '44444444-4444-4444-8444-444444444444';
const email = 'owner@example.test';
const now = new Date('2030-01-07T09:00:00Z');
// routines stores timestamp without time zone; its driver strings have no Z
// suffix. routineRuns uses timestamptz and retains the ISO receipt values below.
const routineTimestamp = now.toISOString().replace('T', ' ').replace(/Z$/, '');
const browser = { provider: 'playwright', maxActions: 40, timeoutSeconds: 300 };
const definition = { name: 'Submit fixture form', goal: 'Submit and verify the fixture receipt', instructions: 'Submit status Available at https://example.test/status. Return the confirmation.',
  schedule: { frequency: 'weekly', startDate: '2030-01-01', time: '09:00', timezone: 'UTC', days: [1], monthDay: null }, tools: [], browser };
const plain = value => JSON.parse(JSON.stringify(value));
const routineRunRow = (value = browser, active = false) => [routineId, agentId, email, definition.name, definition.goal, definition.instructions, definition.schedule, [], active, routineTimestamp, routineTimestamp, '43', value];
const receipt = { runId, routineId, agentId, userEmail: email, trigger: 'manual', scheduledFor: now.toISOString(), schedule: definition.schedule,
  status: 'running', definition, cancelRequested: false, createdAt: now.toISOString(), executionId,
  executionLeaseExpiresAt: new Date(now.getTime() + 1_200_000).toISOString() };
const receiptRow = record => Object.keys(getTableColumns(schema.routineRuns)).map(key => record[key] ?? null);
const fixture = respond => {
  const queries = [];
  const database = drizzle(async (query, params) => { queries.push({ query, params }); return { rows: await respond(query, params) }; });
  database.transaction = operation => operation(database);
  return { database, queries };
};

test('owned browser CRUD stores and clears optional JSONB while new routines remain inactive', async () => {
  let savedBrowser = browser;
  const f = fixture(query => {
    if (query.includes('from "agentConfig"')) return [[agentId]];
    if (query.startsWith('update "routineRuns"')) return [];
    if (query.startsWith('update "routines"')) return [[routineId, agentId, definition.name, definition.goal, false, definition.instructions, definition.schedule, [], false, routineTimestamp, routineTimestamp, '44', savedBrowser]];
    assert.match(query, /^insert into "routines"/);
    return [[routineId, agentId, definition.name, definition.goal, false, definition.instructions, definition.schedule, [], false, routineTimestamp, routineTimestamp, '43', browser]];
  });
  const created = await crud.createRoutineForUser({ ...definition, agentId, routineId }, email, now, f.database);
  assert.equal(created.routine.isActive, false);
  assert.deepEqual(plain(created.routine.browser), browser);
  const insert = f.queries.find(({ query }) => query.startsWith('insert'));
  assert.match(insert.query, /"browser"/);
  assert.ok(insert.params.some(value => typeof value === 'string' && value === JSON.stringify(browser)));
  savedBrowser = null;
  const { browser: omitted, ...legacy } = definition;
  assert.equal(omitted.provider, 'playwright');
  const updated = await crud.updateRoutineForUser({ agentId, routineId, expectedVersion: '43', routine: legacy }, email, undefined, f.database);
  assert.equal(updated.browser, null);
  const update = f.queries.find(({ query }) => query.startsWith('update "routines"'));
  assert.match(update.query, /"browser" = \$\d+/);
  assert.ok(update.params.includes(null), 'Removing the browser clears the SQL column rather than leaving a former provider configured.');
});

test('saving a browser workflow pauses its active schedule until reactivation', async () => {
  const f = fixture(query => {
    if (query.startsWith('update "routineRuns"')) return [];
    return [[routineId, agentId, definition.name, definition.goal, false, definition.instructions, definition.schedule, [], false, routineTimestamp, routineTimestamp, '44', browser]];
  });
  await crud.updateRoutineForUser({ agentId, routineId, expectedVersion: '43', routine: definition }, email, now, f.database);
  const update = f.queries.find(({ query }) => query.startsWith('update "routines"'));
  assert.match(update.query, /"isActive" = \$\d+/);
  assert.ok(update.params.includes(false), 'The browser edit must persist a paused routine in the same write.');
});

test('manual and scheduled occurrence snapshots retain reviewed browser settings before dispatch', async () => {
  for (const manual of [true, false]) {
    const f = fixture(query => {
      if (query.startsWith('select') && query.includes('from "routines"')) return [routineRunRow(browser, true)];
      if (query.startsWith('select') || query.startsWith('update')) return [];
      assert.match(query, /^insert into "routineRuns"/);
      return [[runId, manual ? 'queued' : routineId]];
    });
    if (manual) await runs.enqueueManualRoutineRun({ runId, routineId, agentId, expectedVersion: '43' }, email, now, f.database);
    else await runs.enqueueDueRoutineRuns(now, 50, f.database);
    const insert = f.queries.find(({ query }) => query.startsWith('insert'));
    const snapshot = insert.params.map(value => { try { return JSON.parse(value); } catch { return null; } }).find(value => value?.instructions);
    assert.deepEqual(snapshot.browser, browser);
    assert.equal(snapshot.instructions, definition.instructions);
  }
});

test('provider or limit changes stop a captured occurrence before external dispatch', async () => {
  for (const changed of [{ ...browser, provider: 'steel' }, { ...browser, maxActions: 28 }, { ...browser, timeoutSeconds: 180 }, null]) {
    const f = fixture(query => {
      if (query.includes('from "routineRuns"')) return [receiptRow(receipt)];
      if (query.includes('from "routines"')) return [[...routineRunRow(changed), []]];
      assert.fail('A changed definition must not mark an external action as dispatched.');
    });
    assert.equal(await runs.authorizeRoutineRunDispatch(runId, now, 'external', executionId, f.database), false);
    assert.equal(f.queries.filter(({ query }) => query.startsWith('update')).length, 0);
  }
});
