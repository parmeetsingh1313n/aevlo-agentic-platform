import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadModule } from './helpers/load-ts-module.mjs';

test('the database upsert atomically rejects older captures and gives equal-time tombstones priority', async () => {
  const before = process.env.BROWSER_SESSION_ENCRYPTION_KEY;
  process.env.BROWSER_SESSION_ENCRYPTION_KEY = '42'.repeat(32);
  const conflicts = [];
  const database = {
    delete: () => ({ where: async () => {} }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async options => { conflicts.push(options); } }) }),
  };
  try {
    const { createDatabaseSessionCookieSnapshotStore } = loadModule('db/browser-session-cookies.ts');
    const store = createDatabaseSessionCookieSnapshotStore(database);
    await store.write('a'.repeat(64), '11111111-1111-4111-8111-111111111111', [{ name: 'session', value: 'synthetic', domain: 'example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }]);
    assert.ok(conflicts[0].setWhere, 'an unconditional upsert can replay older authentication');
    const condition = new PgDialect().sqlToQuery(conflicts[0].setWhere);
    assert.match(condition.sql, /"capturedAt" < /);
    assert.match(condition.sql, /"capturedAt" = /);
    assert.match(condition.sql, / or /i);
    assert.ok(condition.params.includes('deleted-v1'), 'reset/logout must win a timestamp tie');
  } finally {
    if (before === undefined) delete process.env.BROWSER_SESSION_ENCRYPTION_KEY;
    else process.env.BROWSER_SESSION_ENCRYPTION_KEY = before;
  }
});

test('expired snapshot cleanup scopes its deletion to the observed expiry', async () => {
  const before = process.env.BROWSER_SESSION_ENCRYPTION_KEY;
  process.env.BROWSER_SESSION_ENCRYPTION_KEY = '42'.repeat(32);
  const owner = 'a'.repeat(64), profile = '11111111-1111-4111-8111-111111111111';
  const expiredAt = new Date(Date.now() - 1000);
  const row = { ciphertext: 'deleted-v1', capturedAt: new Date(expiredAt.getTime() - 604_800_000), expiresAt: expiredAt };
  const deletions = [];
  const database = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
    delete: () => ({ where: async condition => { deletions.push(condition); } }),
  };
  try {
    const { createDatabaseSessionCookieSnapshotStore } = loadModule('db/browser-session-cookies.ts');
    assert.equal(await createDatabaseSessionCookieSnapshotStore(database).read(owner, profile), null);
    const condition = new PgDialect().sqlToQuery(deletions[0]);
    assert.match(condition.sql, /"expiresAt" = /);
    assert.ok(condition.params.includes(owner));
    assert.ok(condition.params.includes(profile));
    assert.ok(condition.params.includes(expiredAt.toISOString()));
  } finally {
    if (before === undefined) delete process.env.BROWSER_SESSION_ENCRYPTION_KEY;
    else process.env.BROWSER_SESSION_ENCRYPTION_KEY = before;
  }
});
