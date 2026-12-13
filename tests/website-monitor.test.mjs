import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
const model = () => loadModule('lib/website-monitor.ts');
const config = (changes = {}) => ({
  name: 'Watch orders', provider: 'steel', targetUrl: 'https://example.com/orders', timezone: 'UTC',
  extraction: { rootSelector: '#orders', recordSelector: '.order', identityField: 'key',
    fields: [{ name: 'key', selector: '.key', kind: 'text' }, { name: 'status', selector: '.status', kind: 'text' },
      { name: 'amount', selector: '.amount', kind: 'number' }, { name: 'due', selector: 'time', kind: 'datetime' }] },
  watch: { type: 'new-records' }, ...changes,
});
const row = (key, changes = {}) => ({ id: key, values: { key, status: 'pending', amount: 5, due: '2026-12-12T12:00:00Z', ...changes } });
const snapshot = (records, changes = {}) => ({ observedAt: '2026-12-12T10:00:00Z', url: 'https://example.com/orders',
  records, complete: true, authenticationVerified: true, ...changes });

test('a newly observed record matches while reordered records do not', () => {
  const { evaluateMonitor } = model();
  const baseline = snapshot([row('a'), row('b')]);
  const reordered = evaluateMonitor(config(), baseline, snapshot([row('b'), row('a')]));
  assert.equal(reordered.status, 'unchanged');
  assert.equal(reordered.matched, false);
  const added = evaluateMonitor(config(), baseline, snapshot([row('b'), row('a'), row('c')]));
  assert.equal(added.status, 'changed');
  assert.equal(added.matched, true);
});

test('the first valid observation creates a silent baseline even if its condition matches', () => {
  const result = model().evaluateMonitor(config({ watch: { type: 'threshold', field: 'amount', operator: 'gte', value: 5 } }), null, snapshot([row('a')]));
  assert.equal(result.status, 'unchanged');
  assert.equal(result.matched, false);
  assert.equal(result.snapshot.records[0].values.amount, 5);
});

test('normalization removes whitespace and unselected fields without losing selected changes', () => {
  const { normalizeMonitorSnapshot, evaluateMonitor, monitorSnapshotsEqual } = model();
  const first = normalizeMonitorSnapshot(config(), snapshot([row('a', { status: '  ready\n now  ', ignored: 'clock 10:00' })]));
  const next = normalizeMonitorSnapshot(config(), snapshot([row('a', { status: 'ready now', ignored: 'clock 11:00' })], { observedAt: '2026-12-12T11:00:00Z' }));
  assert.deepEqual(Object.keys(first.records[0].values).sort(), ['amount', 'due', 'key', 'status']);
  assert.equal(first.records[0].values.status, 'ready now');
  assert.equal(monitorSnapshotsEqual(first, next), true);
  assert.equal(evaluateMonitor(config(), first, next).status, 'unchanged');
  assert.equal(evaluateMonitor(config(), first, snapshot([row('a', { status: 'failed' })])).status, 'changed');
});

test('snapshot evidence preserves the reviewed query and rejects another same-origin target', () => {
  const { normalizeMonitorSnapshot } = model();
  const watched = config({ targetUrl: 'https://example.com/orders?status=pending&sort=created' });
  const normalized = normalizeMonitorSnapshot(watched, snapshot([row('a')], { url: watched.targetUrl }));
  assert.ok(normalized);
  assert.equal(normalized.url, 'https://example.com/orders?status=pending&sort=created');
  assert.equal(normalizeMonitorSnapshot(watched, snapshot([row('a')], { url: 'https://example.com/orders?status=ready&sort=created' })), null);
  assert.equal(normalizeMonitorSnapshot(watched, snapshot([row('a')], { url: 'https://example.com/other' })), null);
});

test('number and datetime fields normalize explicitly and snapshots remain idempotent', () => {
  const { normalizeMonitorSnapshot } = model();
  const normalized = normalizeMonitorSnapshot(config(), snapshot([row('a', { amount: '1,234.50', due: '2026-12-12T17:30:00+05:30' })]));
  assert.equal(normalized.records[0].values.amount, 1234.5);
  assert.equal(normalized.records[0].values.due, '2026-12-12T12:00:00.000Z');
  assert.equal(normalized.records[0].id, 'text:a');
  assert.deepEqual(plain(normalizeMonitorSnapshot(config(), normalized)), plain(normalized));
  const numeric = config({ extraction: { rootSelector: 'table', identityField: 'key', fields: [{ name: 'key', selector: '.key', kind: 'number' }] } });
  assert.equal(normalizeMonitorSnapshot(numeric, snapshot([{ id: '1', values: { key: '1' } }])).records[0].id, 'number:1');
});

test('maximum-length identity fields survive normalized snapshot validation', () => {
  const { normalizeMonitorSnapshot } = model();
  const key = 'a'.repeat(4000);
  const normalized = normalizeMonitorSnapshot(config(), snapshot([row(key)]));
  assert.ok(normalized);
  assert.equal(normalized.records[0].id, `text:${key}`);
  assert.deepEqual(plain(normalizeMonitorSnapshot(config(), normalized)), plain(normalized));
  assert.equal(normalizeMonitorSnapshot(config(), snapshot([row(`${key}a`)])), null);
});

test('incomplete, duplicate, mismatched, truncated and malformed records cannot replace a baseline', () => {
  const { normalizeMonitorSnapshot, evaluateMonitor } = model();
  const baseline = snapshot([row('a')]);
  const invalid = [snapshot([row('a'), row('a')]), snapshot([{ id: 'wrong', values: row('a').values }]),
    snapshot([{ id: 'a', values: { key: 'a' } }]), snapshot([row('a', { amount: '10 dollars' })]),
    snapshot([row('a', { due: '2026-12-12T12:00:00' })]), snapshot([row('a')], { complete: false }),
    snapshot([row('a')], { truncated: true }), snapshot([row('a')], { observedAt: 'not a date' }),
    snapshot([row('a')], { url: 'https://other.example.com/orders' })];
  for (const candidate of invalid) {
    assert.equal(normalizeMonitorSnapshot(config(), candidate), null);
    const result = evaluateMonitor(config(), baseline, candidate);
    assert.equal(result.status, 'could-not-check');
    assert.equal(Object.hasOwn(result, 'snapshot'), false);
  }
  assert.equal(normalizeMonitorSnapshot(config({ limits: { timeoutSeconds: 120, maxRecords: 1 } }), snapshot([row('a'), row('b')])), null);
});

test('an older valid observation cannot move the baseline backwards', () => {
  const { evaluateMonitor } = model();
  const result = evaluateMonitor(config(), snapshot([row('a')], { observedAt: '2026-12-12T11:00:00Z' }),
    snapshot([row('a'), row('b')], { observedAt: '2026-12-12T10:59:59Z' }));
  assert.equal(result.status, 'could-not-check');
  assert.equal(result.code, 'MONITOR_OBSERVATION_STALE');
  assert.equal(result.matched, false);
  assert.equal(Object.hasOwn(result, 'snapshot'), false);
});

test('empty collections require observed configured empty-state evidence', () => {
  const { normalizeMonitorSnapshot } = model();
  assert.equal(normalizeMonitorSnapshot(config(), snapshot([], { emptyConfirmed: true })), null);
  const emptyConfig = config({ extraction: { ...config().extraction, emptyText: 'No orders' } });
  assert.equal(normalizeMonitorSnapshot(emptyConfig, snapshot([])), null);
  const accepted = normalizeMonitorSnapshot(emptyConfig, snapshot([], { emptyConfirmed: true }));
  assert.equal(accepted.records.length, 0);
  assert.equal(accepted.emptyConfirmed, true);
});

test('missing authentication evidence requires reconnection and does not return a new snapshot', () => {
  const { evaluateMonitor } = model();
  for (const authenticationVerified of [false, undefined]) {
    const result = evaluateMonitor(config(), snapshot([row('a')]), snapshot([row('b')], { authenticationVerified }));
    assert.equal(result.status, 'reconnection-required');
    assert.equal(Object.hasOwn(result, 'snapshot'), false);
  }
});

test('threshold rules match only an entering edge including equality boundaries', () => {
  const { evaluateMonitor } = model();
  for (const [operator, before, current, matched] of [['gt', 5, 6, true], ['gt', 4, 5, false],
    ['gte', 4, 5, true], ['lt', 5, 4, true], ['lte', 6, 5, true], ['eq', 4, 5, true], ['gte', 6, 7, false]]) {
    const result = evaluateMonitor(config({ watch: { type: 'threshold', field: 'amount', operator, value: 5 } }),
      snapshot([row('a', { amount: before })]), snapshot([row('a', { amount: current })]));
    assert.equal(result.matched, matched, operator);
  }
});

test('status-transition requires an existing record and honors an optional source status', () => {
  const { evaluateMonitor } = model();
  const watched = config({ watch: { type: 'status-transition', field: 'status', from: 'pending', to: 'ready' } });
  assert.equal(evaluateMonitor(watched, snapshot([row('a')]), snapshot([row('a', { status: 'ready' })])).matched, true);
  assert.equal(evaluateMonitor(watched, snapshot([row('a', { status: 'failed' })]), snapshot([row('a', { status: 'ready' })])).matched, false);
  assert.equal(evaluateMonitor(watched, snapshot([row('a')]), snapshot([row('a'), row('b', { status: 'ready' })])).matched, false);
});

test('section-change compares its selected fields and detects record removal', () => {
  const { evaluateMonitor } = model();
  const watched = config({ watch: { type: 'section-change', fields: ['status'] } });
  assert.equal(evaluateMonitor(watched, snapshot([row('a')]), snapshot([row('a', { amount: 20 })])).matched, false);
  assert.equal(evaluateMonitor(watched, snapshot([row('a')]), snapshot([row('a', { status: 'ready' })])).matched, true);
  const emptyConfig = { ...watched, extraction: { ...watched.extraction, emptyText: 'No orders' } };
  assert.equal(evaluateMonitor(emptyConfig, snapshot([row('a')]), snapshot([], { emptyConfirmed: true })).matched, true);
});

test('overdue matches a time transition once even when extracted data remains equal', () => {
  const { evaluateMonitor } = model();
  const watched = config({ watch: { type: 'overdue', field: 'due', graceMinutes: 5 } });
  const before = snapshot([row('a')], { observedAt: '2026-12-12T12:04:00Z' });
  const crossed = snapshot([row('a')], { observedAt: '2026-12-12T12:05:00Z' });
  const matched = evaluateMonitor(watched, before, crossed);
  assert.equal(matched.status, 'changed');
  assert.equal(matched.matched, true);
  assert.equal(evaluateMonitor(watched, crossed, snapshot([row('a')], { observedAt: '2026-12-12T12:06:00Z' })).matched, false);
});

test('configuration defaults to hourly checking and rejects unsafe or incomplete targets and watches', () => {
  const { parseMonitorConfig, monitorConfigSchema } = model();
  const parsed = parseMonitorConfig(config());
  assert.equal(parsed.intervalMinutes, 60);
  assert.deepEqual(plain(parsed.activeDays), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(parsed.evaluation.mode, 'fixed');
  assert.deepEqual(plain(parsed.notification.tools), []);
  const invalid = [{ intervalMinutes: 4 }, { intervalMinutes: 10081 }, { activeDays: [] }, { activeDays: [1, 1] },
    { timezone: 'Invalid/Zone' }, { activeHours: { start: '17:00', end: '09:00' } }, { activeHours: { start: '9:00', end: '17:00' } },
    { targetUrl: 'http://127.0.0.1/orders' }, { targetUrl: 'https://example.com/orders?token=private' },
    { targetUrl: 'https://user:password@example.com/' }, { targetUrl: 'https://example.com:8080/' },
    { targetUrl: 'https://example.com/#access_token=private' }, { targetUrl: 'https://example.com/reset/secret' },
    { targetUrl: 'https://example.com/{{date}}' }, { profileId: 'foreign' },
    { watch: { type: 'threshold', field: 'status', operator: 'gt', value: 5 } },
    { watch: { type: 'status-transition', field: 'missing', to: 'ready' } }, { watch: { type: 'overdue', field: 'status' } },
    { watch: { type: 'section-change', fields: [] } }, { evaluation: { mode: 'ai' } }];
  for (const changes of invalid) {
    assert.equal(parseMonitorConfig(config(changes)), null, JSON.stringify(changes));
    assert.equal(monitorConfigSchema.safeParse(config(changes)).success, false);
  }
});

test('configuration rejects duplicate fields, unsupported tool selections and unbounded extraction', () => {
  const { parseMonitorConfig } = model();
  for (const changes of [{ extraction: { ...config().extraction, identityField: 'missing' } },
    { extraction: { ...config().extraction, fields: [...config().extraction.fields, config().extraction.fields[0]] } },
    { notification: { tools: ['gmail', 'gmail'] } }, { notification: { tools: ['invalid toolkit'] } },
    { limits: { timeoutSeconds: 0, maxRecords: 100 } }, { limits: { timeoutSeconds: 120, maxRecords: 501 } }])
    assert.equal(parseMonitorConfig(config(changes)), null);
});

test('next checks never catch up missed intervals and respect the five-minute lower bound', () => {
  const { nextMonitorCheck } = model();
  assert.equal(nextMonitorCheck(config(), new Date('2026-12-12T10:00:00Z')).toISOString(), '2026-12-12T11:00:00.000Z');
  assert.equal(nextMonitorCheck(config({ intervalMinutes: 5 }), new Date('2026-12-12T10:03:00Z')).toISOString(), '2026-12-12T10:08:00.000Z');
  assert.equal(nextMonitorCheck(config({ intervalMinutes: 4 }), new Date('2026-12-12T10:00:00Z')), null);
  assert.equal(nextMonitorCheck(config(), new Date('invalid')), null);
});

test('local weekdays and same-day windows use the configured time zone', () => {
  const { nextMonitorCheck } = model();
  const watched = config({ timezone: 'Asia/Kolkata', activeDays: [1, 2, 3, 4, 5], activeHours: { start: '09:00', end: '17:00' } });
  assert.equal(nextMonitorCheck(watched, new Date('2026-12-11T11:30:00Z')).toISOString(), '2026-12-14T03:30:00.000Z');
  assert.equal(nextMonitorCheck(watched, new Date('2026-12-14T02:00:00Z')).toISOString(), '2026-12-14T03:30:00.000Z');
});

test('real-time intervals cross daylight saving gaps and repeated hours without duplicate catch-up', () => {
  const { nextMonitorCheck } = model();
  const spring = config({ timezone: 'America/New_York', activeHours: { start: '02:00', end: '04:00' } });
  assert.equal(nextMonitorCheck(spring, new Date('2027-03-14T06:00:00Z')).toISOString(), '2027-03-14T07:00:00.000Z');
  const fall = config({ timezone: 'America/New_York', activeHours: { start: '01:00', end: '02:00' } });
  assert.equal(nextMonitorCheck(fall, new Date('2027-11-07T05:30:00Z')).toISOString(), '2027-11-07T06:30:00.000Z');
  assert.equal(nextMonitorCheck(fall, new Date('2027-11-07T06:30:00Z')).toISOString(), '2027-11-08T06:00:00.000Z');
});
