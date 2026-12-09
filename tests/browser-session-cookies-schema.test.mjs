import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { installBrowserSessionCookieSchema } from '../scripts/browser-session-cookies-schema.mjs';

const source = await readFile(new URL('../drizzle/0010_browser_session_cookies.sql', import.meta.url), 'utf8');
const columns = [
  ['ownerKey', 'character varying', 64], ['profileId', 'character varying', 128],
  ['ciphertext', 'text', null], ['capturedAt', 'timestamp with time zone', null], ['expiresAt', 'timestamp with time zone', null],
].map(([column_name, data_type, character_maximum_length]) => ({ column_name, data_type, character_maximum_length, is_nullable: 'NO', column_default: null }));
function fixture(existing = false, overrides = {}) {
  const calls = [];
  const query = async text => {
    calls.push(text);
    if (text.includes('to_regclass')) return [{ name: existing ? '"browserSessionCookies"' : null }];
    if (text.includes('information_schema.columns')) return overrides.columns ?? columns;
    if (text.includes('pg_constraint')) return overrides.constraints ?? [{ conname: 'browser_session_cookies_owner_profile_pk', contype: 'p', definition: 'PRIMARY KEY ("ownerKey", "profileId")' }];
    if (text.includes('pg_indexes')) return [{ indexname: 'browser_session_cookies_expiry_idx', indexdef: 'CREATE INDEX browser_session_cookies_expiry_idx ON public."browserSessionCookies" USING btree ("expiresAt")' }];
    return [];
  };
  return { query, calls };
}

test('reviewed cookie migration creates only its new table and index', async () => {
  const f = fixture();
  assert.equal(await installBrowserSessionCookieSchema(f.query, source), 'created');
  assert.equal(f.calls.filter(text => /^CREATE TABLE/.test(text)).length, 1);
  assert.equal(f.calls.filter(text => /^CREATE INDEX/.test(text)).length, 1);
  assert.ok(!f.calls.some(text => /DROP|ALTER|UPDATE|DELETE/.test(text)));
});

test('repeat installation validates existing encrypted-cookie storage without writes', async () => {
  const f = fixture(true);
  assert.equal(await installBrowserSessionCookieSchema(f.query, source), 'existing');
  assert.ok(!f.calls.some(text => /^CREATE/.test(text)));
});

test('changed migration is rejected before any database request', async () => {
  const f = fixture();
  await assert.rejects(installBrowserSessionCookieSchema(f.query, `${source}\nDROP TABLE users;`), /reviewed additive migration/);
  assert.equal(f.calls.length, 0);
});

test('incompatible columns or ownership key abort instead of modifying existing storage', async () => {
  const badColumns = columns.map(column => column.column_name === 'ciphertext' ? { ...column, data_type: 'jsonb' } : column);
  for (const overrides of [{ columns: badColumns }, { constraints: [{ conname: 'bad', contype: 'p', definition: 'PRIMARY KEY ("profileId")' }] }]) {
    const f = fixture(true, overrides);
    await assert.rejects(installBrowserSessionCookieSchema(f.query, source), /differs|required|ownership/);
    assert.ok(!f.calls.some(text => /^CREATE|DROP|ALTER/.test(text)));
  }
});
