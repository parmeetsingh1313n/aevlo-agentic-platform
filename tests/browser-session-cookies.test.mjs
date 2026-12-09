import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const { createSessionCookieSnapshotStore, SESSION_COOKIE_RETENTION_MS } = loadModule('lib/browser-session-cookies.ts');
const owner = 'a'.repeat(64);
const profile = '11111111-1111-4111-8111-111111111111';
const cookie = (overrides = {}) => ({ name: 'session', value: 'synthetic-secret', domain: 'example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax', ...overrides });

function fixture(env = { BROWSER_SESSION_ENCRYPTION_KEY: '42'.repeat(32) }) {
  let timestamp = new Date('2026-12-08T12:00:00Z');
  const rows = new Map();
  const operations = [];
  const key = (ownerKey, profileId) => JSON.stringify([ownerKey, profileId]);
  const repository = {
    async read(ownerKey, profileId) { operations.push('read'); return rows.get(key(ownerKey, profileId)) ?? null; },
    async write(ownerKey, profileId, snapshot) {
      operations.push('write');
      const existing = rows.get(key(ownerKey, profileId));
      if (!existing || snapshot.capturedAt.getTime() > existing.capturedAt.getTime() ||
        (snapshot.capturedAt.getTime() === existing.capturedAt.getTime() && snapshot.ciphertext === 'deleted-v1'))
        rows.set(key(ownerKey, profileId), snapshot);
    },
    async delete(ownerKey, profileId, expectedExpiresAt) {
      operations.push('delete');
      const existing = rows.get(key(ownerKey, profileId));
      if (expectedExpiresAt === undefined || existing?.expiresAt.getTime() === expectedExpiresAt.getTime())
        rows.delete(key(ownerKey, profileId));
    },
  };
  const store = createSessionCookieSnapshotStore(repository, { now: () => timestamp, environment: () => env });
  return { store, repository, rows, operations, key, env, timestamp: () => new Date(timestamp), advance: milliseconds => { timestamp = new Date(timestamp.getTime() + milliseconds); } };
}

test('encrypted session cookies restore exactly without changing their browser expiry', async () => {
  const f = fixture();
  const original = cookie();
  await f.store.write(owner, profile, [original, cookie({ name: 'persistent', expires: 2_000_000_000 })]);
  const row = f.rows.get(f.key(owner, profile));
  assert.equal(row.expiresAt.getTime() - row.capturedAt.getTime(), SESSION_COOKIE_RETENTION_MS);
  assert.equal(SESSION_COOKIE_RETENTION_MS, 7 * 24 * 60 * 60 * 1000);
  assert.doesNotMatch(row.ciphertext, /synthetic-secret|example\.com|session/);
  assert.equal(JSON.stringify(await f.store.read(owner, profile)), JSON.stringify([original]));
  f.advance(1);
  await f.store.write(owner, profile, [original]);
  assert.notEqual(f.rows.get(f.key(owner, profile)).ciphertext, row.ciphertext, 'each snapshot uses a fresh nonce');
});

test('ciphertext cannot be moved between owners or profiles', async () => {
  const f = fixture();
  await f.store.write(owner, profile, [cookie()]);
  const row = f.rows.get(f.key(owner, profile));
  const otherOwner = 'b'.repeat(64), otherProfile = '22222222-2222-4222-8222-222222222222';
  f.rows.set(f.key(otherOwner, profile), row);
  f.rows.set(f.key(owner, otherProfile), row);
  assert.equal(await f.store.read(otherOwner, profile), null);
  assert.equal(await f.store.read(owner, otherProfile), null);
  assert.ok(await f.store.read(owner, profile));
});

test('corrupt ciphertext, changed timestamps and a changed key cannot replay cookies', async () => {
  const f = fixture();
  await f.store.write(owner, profile, [cookie()]);
  const row = f.rows.get(f.key(owner, profile));
  f.rows.set(f.key(owner, profile), { ...row, ciphertext: `${row.ciphertext.slice(0, -4)}AAAA` });
  assert.equal(await f.store.read(owner, profile), null);
  f.rows.set(f.key(owner, profile), { ...row, expiresAt: new Date(row.expiresAt.getTime() + 1) });
  assert.equal(await f.store.read(owner, profile), null);
  f.rows.set(f.key(owner, profile), row);
  f.env.BROWSER_SESSION_ENCRYPTION_KEY = '43'.repeat(32);
  assert.equal(await f.store.read(owner, profile), null);
});

test('snapshots stop restoring at the seven-day boundary and expired rows are removed', async () => {
  const f = fixture();
  await f.store.write(owner, profile, [cookie()]);
  f.advance(SESSION_COOKIE_RETENTION_MS - 1);
  assert.ok(await f.store.read(owner, profile));
  f.advance(1);
  assert.equal(await f.store.read(owner, profile), null);
  assert.equal(f.rows.size, 0);
});

test('missing keys and scaffold authentication secrets preserve normal profile execution without writes', async () => {
  for (const env of [{}, { NEXTAUTH_SECRET: 'default-development-secret-change-in-env' }, { NEXTAUTH_SECRET: 'your-random-secret-key-at-least-32-chars-long' }, { NEXTAUTH_SECRET: 'short' }, { BROWSER_SESSION_ENCRYPTION_KEY: 'invalid', NEXTAUTH_SECRET: 'a-real-synthetic-auth-secret-for-this-test' }]) {
    const f = fixture(env);
    await f.store.write(owner, profile, [cookie()]);
    assert.equal(await f.store.read(owner, profile), null);
    assert.deepEqual(f.operations, []);
  }
});

test('a configured authentication secret and a 32-byte base64 key support encrypted recovery', async () => {
  for (const env of [{ NEXTAUTH_SECRET: 'a-real-synthetic-auth-secret-for-this-test' }, { BROWSER_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 77).toString('base64') }]) {
    const f = fixture(env);
    await f.store.write(owner, profile, [cookie()]);
    assert.equal(JSON.stringify(await f.store.read(owner, profile)), JSON.stringify([cookie()]));
    delete env.BROWSER_SESSION_ENCRYPTION_KEY;
    delete env.NEXTAUTH_SECRET;
    assert.equal(await f.store.read(owner, profile), null);
  }
});

test('snapshot deletion is scoped and an empty session-cookie set clears old login state', async () => {
  const f = fixture(), otherProfile = '22222222-2222-4222-8222-222222222222';
  await f.store.write(owner, profile, [cookie()]);
  await f.store.write(owner, otherProfile, [cookie()]);
  f.advance(1);
  await f.store.write(owner, profile, [cookie({ expires: 2_000_000_000 })]);
  assert.equal(await f.store.read(owner, profile), null);
  assert.ok(await f.store.read(owner, otherProfile));
  await f.store.delete(owner, otherProfile);
  assert.equal(await f.store.read(owner, otherProfile), null);
  assert.equal(f.rows.size, 2, 'cleared profiles keep non-secret timestamped tombstones');
  assert.ok([...f.rows.values()].every(row => row.ciphertext === 'deleted-v1'));
});

test('oversized session-cookie counts or payloads are rejected before storage', async () => {
  const f = fixture();
  await assert.rejects(f.store.write(owner, profile, Array.from({ length: 257 }, (_, index) => cookie({ name: `c${index}` }))), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  await assert.rejects(f.store.write(owner, profile, Array.from({ length: 256 }, (_, index) => cookie({ name: `c${index}`, value: 'x'.repeat(2200) }))), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  assert.equal(f.rows.size, 0);
});

test('malformed session cookies and invalid scopes never persist', async () => {
  const f = fixture();
  for (const value of [cookie({ name: 'bad\nname' }), cookie({ domain: 'https://example.com' }), cookie({ path: 'bad' }), cookie({ value: '\u0000' }), cookie({ secure: 'true' }), cookie({ sameSite: 'invalid' })])
    await assert.rejects(f.store.write(owner, profile, [value]), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  await assert.rejects(f.store.write('invalid', profile, [cookie()]), /SESSION_COOKIE_SCOPE_INVALID/);
  assert.equal(await f.store.read(owner, 'invalid'), null);
  assert.equal(f.rows.size, 0);
});

test('a delayed older capture cannot replace a newer capture', async () => {
  const f = fixture(), capturedAt = f.timestamp();
  let resume;
  const capture = new Promise(resolve => { resume = resolve; });
  const old = (async () => { const cookies = await capture; await f.store.write(owner, profile, cookies, capturedAt); })();
  f.advance(1000);
  await f.store.write(owner, profile, [cookie({ value: 'newer' })], f.timestamp());
  f.advance(1000); resume([cookie({ value: 'older' })]); await old;
  assert.equal((await f.store.read(owner, profile))[0].value, 'newer');
});

test('a logout tombstone prevents an older capture from resurrecting login', async () => {
  const f = fixture(), capturedAt = f.timestamp();
  f.advance(1000);
  await f.store.write(owner, profile, [], f.timestamp());
  f.advance(1000);
  await f.store.write(owner, profile, [cookie()], capturedAt);
  assert.equal(await f.store.read(owner, profile), null);
  assert.equal(f.rows.get(f.key(owner, profile)).ciphertext, 'deleted-v1');
});

test('reset works without an encryption key and fences an older capture after the key returns', async () => {
  const f = fixture(), capturedAt = f.timestamp(), configured = f.env.BROWSER_SESSION_ENCRYPTION_KEY;
  await f.store.write(owner, profile, [cookie()], capturedAt);
  f.advance(1000); delete f.env.BROWSER_SESSION_ENCRYPTION_KEY;
  await f.store.delete(owner, profile);
  assert.equal(f.rows.get(f.key(owner, profile)).ciphertext, 'deleted-v1');
  f.advance(1000); f.env.BROWSER_SESSION_ENCRYPTION_KEY = configured;
  await f.store.write(owner, profile, [cookie()], capturedAt);
  assert.equal(await f.store.read(owner, profile), null);
});

test('captures older than retention or invalid timestamps cannot reinsert purged login state', async () => {
  const f = fixture();
  await assert.rejects(f.store.write(owner, profile, [cookie()], new Date('invalid')), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  await assert.rejects(f.store.write(owner, profile, [cookie()], new Date(f.timestamp().getTime() + 1)), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  await assert.rejects(f.store.write(owner, profile, [cookie()], 0), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  const capturedAt = f.timestamp(); f.advance(SESSION_COOKIE_RETENTION_MS);
  await assert.rejects(f.store.write(owner, profile, [cookie()], capturedAt), /SESSION_COOKIE_SNAPSHOT_INVALID/);
  assert.equal(f.rows.size, 0);
});

test('logout and reset win a capture timestamp tie while a later login can replace their tombstone', async () => {
  const f = fixture(), capturedAt = f.timestamp();
  await f.store.write(owner, profile, [cookie()], capturedAt);
  await f.store.write(owner, profile, [], capturedAt);
  await f.store.write(owner, profile, [cookie()], capturedAt);
  assert.equal(await f.store.read(owner, profile), null);
  f.advance(1);
  await f.store.write(owner, profile, [cookie({ value: 'later-login' })], f.timestamp());
  assert.equal((await f.store.read(owner, profile))[0].value, 'later-login');
  await f.store.delete(owner, profile);
  await f.store.write(owner, profile, [cookie()], f.timestamp());
  assert.equal(await f.store.read(owner, profile), null);
});

test('an empty capture clears old login state even when the encryption key is unavailable', async () => {
  const f = fixture();
  await f.store.write(owner, profile, [cookie()]);
  f.advance(1); delete f.env.BROWSER_SESSION_ENCRYPTION_KEY;
  await f.store.write(owner, profile, []);
  assert.equal(f.rows.get(f.key(owner, profile)).ciphertext, 'deleted-v1');
});

test('expired read cleanup preserves a newer snapshot written after that read', async () => {
  const f = fixture();
  await f.store.write(owner, profile, [cookie()]);
  f.advance(SESSION_COOKIE_RETENTION_MS);
  const originalRead = f.repository.read;
  f.repository.read = async (...args) => {
    const expired = await originalRead(...args);
    await f.store.write(owner, profile, [cookie({ value: 'replacement' })]);
    return expired;
  };
  assert.equal(await f.store.read(owner, profile), null);
  f.repository.read = originalRead;
  assert.equal((await f.store.read(owner, profile))[0].value, 'replacement');
});
