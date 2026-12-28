import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const load = () => loadModule('lib/model-request-retry.ts');
const url = 'https://model.example.test/v1/responses';
const input = { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer private-test-token' }, body: JSON.stringify({ model: 'test', input: 'private input' }) };
function fixture(statuses, headers = {}, random = 0.5) {
  let calls = 0, clock = 0; const waits = [], logs = [], requests = [], authorizations = [];
  const fetch = load().createModelRetryFetch(async (target, init) => {
    const request = new Request(target, init); requests.push(await request.text()); authorizations.push(request.headers.get('authorization'));
    const status = statuses[Math.min(calls++, statuses.length - 1)];
    return new Response(status === 200 ? '{"ok":true}' : '{"error":"private provider detail"}', { status, headers });
  }, { now: () => clock, random: () => random, sleep: async ms => { waits.push(ms); clock += ms; }, onRetry: event => logs.push(event) });
  return { fetch, waits, logs, requests, authorizations, calls: () => calls };
}

test('a rate-limited model POST retries the identical request and returns the eventual result', async () => {
  const f = fixture([429, 429, 200]);
  assert.equal((await f.fetch(url, input)).status, 200);
  assert.equal(f.calls(), 3); assert.deepEqual(f.waits, [2000, 4000]);
  assert.deepEqual(f.requests, [input.body, input.body, input.body]);
  assert.ok(!JSON.stringify(f.logs).includes('private'));
});

test('retry-after seconds, dates and milliseconds delay the next request until the provider permits it', async () => {
  for (const headers of [{ 'retry-after': '7' }, { 'retry-after': new Date(7000).toUTCString() }, { 'retry-after-ms': '7000' }]) {
    const f = fixture([429, 200], headers); await f.fetch(url, input);
    assert.deepEqual(f.waits, [7000]); assert.equal(f.calls(), 2);
  }
});

test('persistent retryable failures other than rate limits stop after eight requests', async () => {
  assert.equal(load().MODEL_REQUEST_MAX_ATTEMPTS, 8);
  assert.equal(load().MODEL_REQUEST_RATE_LIMIT_MAX_ATTEMPTS, 10);
  assert.equal(load().MODEL_REQUEST_RETRY_BUDGET_MS, 300_000);
  for (const status of [401, 408, 500, 502, 503, 504, 520, 521, 522, 523, 524]) {
    const f = fixture([status]); assert.equal((await f.fetch(url, input)).status, status);
    assert.equal(f.calls(), 8); assert.deepEqual(f.waits, [2000, 4000, 8000, 16000, 20000, 20000, 20000]);
    assert.ok(f.waits.reduce((sum, ms) => sum + ms, 0) < load().MODEL_REQUEST_RETRY_BUDGET_MS);
  }
});

test('persistent 429 responses retry the identical model request for ten total attempts', async () => {
  const f = fixture([429]);
  assert.equal((await f.fetch(url, input)).status, 429);
  assert.equal(f.calls(), 10);
  assert.deepEqual(f.requests, Array(10).fill(input.body));
  assert.deepEqual(JSON.parse(JSON.stringify(f.logs.at(-1))), { attempt: 10, maxAttempts: 10, status: 429, delayMs: 20000, reason: 'rate_limit' });
});

test('intermittent authentication rejection retries identical credentials and records a distinct reason', async () => {
  const f = fixture([401, 401, 200]);
  assert.equal((await f.fetch(url, input)).status, 200);
  assert.equal(f.calls(), 3);
  assert.deepEqual(f.requests, [input.body, input.body, input.body]);
  assert.deepEqual(f.authorizations, Array(3).fill(input.headers.authorization));
  assert.deepEqual(f.logs.map(event => event.reason), ['authentication', 'authentication']);
  assert.ok(!JSON.stringify(f.logs).includes('private'));
});

test('Cloudflare gateway failures retry the same model request and recover', async () => {
  for (const status of [520, 521, 522, 523, 524]) {
    const f = fixture([status, status, 200]);
    assert.equal((await f.fetch(url, input)).status, 200);
    assert.equal(f.calls(), 3);
    assert.deepEqual(f.waits, [2000, 4000]);
    assert.deepEqual(f.requests, Array(3).fill(input.body));
    assert.deepEqual(f.logs.map(event => event.reason), ['temporary_http', 'temporary_http']);
  }
});

test('a slow 524 arriving after 125 seconds still admits the next model request', async () => {
  let calls = 0, clock = 0; const waits = [], requests = [];
  const fetch = load().createModelRetryFetch(async (target, init) => {
    const request = new Request(target, init); requests.push(await request.text()); calls++;
    if (calls === 1) { clock += 125_000; return new Response('', { status: 524 }); }
    return new Response('{"ok":true}');
  }, { now: () => clock, random: () => 0.5, sleep: async ms => { waits.push(ms); clock += ms; }, onRetry: () => {} });
  assert.equal((await fetch(url, input)).status, 200);
  assert.equal(calls, 2); assert.deepEqual(waits, [2000]);
  assert.deepEqual(requests, [input.body, input.body]);
});

test('repeated slow 524 responses stop admitting requests after the elapsed budget', async () => {
  let calls = 0, clock = 0; const waits = [];
  const fetch = load().createModelRetryFetch(async () => {
    calls++; clock += 125_000; return new Response('{"error":"gateway timeout"}', { status: 524 });
  }, { now: () => clock, random: () => 0.5, sleep: async ms => { waits.push(ms); clock += ms; }, onRetry: () => {} });
  const response = await fetch(url, input);
  assert.equal(calls, 3, 'No additional request starts once slow responses exhaust the admission window.');
  assert.deepEqual(waits, [2000, 4000]);
  assert.equal(response.status, 524); assert.equal(await response.text(), '{"error":"gateway timeout"}');
});

test('maximum jitter still fits ten rate-limit requests inside the retry budget', async () => {
  const f = fixture([429], {}, 1);
  assert.equal((await f.fetch(url, input)).status, 429);
  assert.equal(f.calls(), 10);
  assert.deepEqual(f.waits, [2500, 5000, 10000, 20000, 25000, 25000, 25000, 25000, 25000]);
  assert.equal(f.waits.reduce((sum, ms) => sum + ms, 0), 162_500);
  assert.equal(f.logs.at(-1).attempt, 10);
  assert.equal(f.logs.at(-1).maxAttempts, 10);
});

test('exhausted authentication retries preserve the readable final rejection after eight attempts', async () => {
  const f = fixture([401]);
  const response = await f.fetch(url, input);
  assert.equal(f.calls(), 8);
  assert.equal(response.status, 401);
  assert.equal(response.bodyUsed, false);
  assert.equal(await response.text(), '{"error":"private provider detail"}');
});

test('permanent failures and successful model envelopes never trigger transport retries', async () => {
  for (const status of [200, 400, 402, 403, 404, 409, 413, 422]) {
    const f = fixture([status]); assert.equal((await f.fetch(url, input)).status, status);
    assert.equal(f.calls(), 1); assert.deepEqual(f.waits, []);
  }
});

test('a long provider cooldown is never shortened to force another request', async () => {
  const f = fixture([429], { 'retry-after': '301' });
  assert.equal((await f.fetch(url, input)).status, 429); assert.equal(f.calls(), 1); assert.deepEqual(f.waits, []);
});

test('the retry budget includes elapsed request time and backoff', async () => {
  let calls = 0, clock = 0; const waits = [];
  const fetch = load().createModelRetryFetch(async () => { calls++; clock += 280_000; return new Response('', { status: 429, headers: { 'retry-after': '30' } }); },
    { now: () => clock, random: () => 0.5, sleep: async ms => { waits.push(ms); clock += ms; }, onRetry: () => {} });
  assert.equal((await fetch(url, input)).status, 429); assert.equal(calls, 1); assert.deepEqual(waits, []);
});

test('overslept backoff preserves the last response body without dispatching past the retry budget', async () => {
  for (const elapsed of [300_000, 300_001]) {
    let calls = 0, clock = 0;
    const last = new Response('{"error":"original rate limit"}', { status: 429 });
    const fetch = load().createModelRetryFetch(async () => { calls++; return calls === 1 ? last : new Response('{}'); },
      { now: () => clock, random: () => 0.5, sleep: async () => { clock = elapsed; }, onRetry: () => {} });
    const result = await fetch(url, input);
    assert.equal(calls, 1, 'No retry may start at or after the budget boundary.');
    assert.equal(result, last);
    assert.equal(result.bodyUsed, false);
    assert.equal(await result.text(), '{"error":"original rate limit"}');
  }
});

test('overslept backoff rethrows the original transport error without a later request', async () => {
  let calls = 0, clock = 0;
  const failure = new TypeError('fetch failed');
  const fetch = load().createModelRetryFetch(async () => { calls++; if (calls === 1) throw failure; return new Response('{}'); },
    { now: () => clock, random: () => 0.5, sleep: async () => { clock = 300_001; }, onRetry: () => {} });
  await assert.rejects(fetch(url, input), error => error === failure);
  assert.equal(calls, 1);
});

test('cancel during backoff stops immediately without dispatching a second request', async () => {
  const stop = new AbortController(); let calls = 0, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const fetch = load().createModelRetryFetch(async () => { calls++; return new Response('', { status: 429 }); },
    { onRetry: () => started(), random: () => 0.5 });
  const result = fetch(url, { ...input, signal: stop.signal }); await waiting; stop.abort();
  await assert.rejects(result, error => error.name === 'AbortError'); assert.equal(calls, 1);
});

test('aborted requests and non-model or non-JSON operations cannot be retried', async () => {
  const stop = new AbortController(); stop.abort(); let calls = 0;
  const fetch = load().createModelRetryFetch(async () => { calls++; return new Response('', { status: 429 }); });
  await assert.rejects(fetch(url, { ...input, signal: stop.signal })); assert.equal(calls, 0);
  for (const [target, init] of [[url, { method: 'GET' }], ['https://tools.example.test/send', input], [url, { method: 'POST', body: 'ordinary form' }]]) {
    assert.equal((await fetch(target, init)).status, 429);
  }
  assert.equal(calls, 3);
});

test('fetch transport failures recover but programming errors fail immediately', async () => {
  for (const recoverable of [true, false]) {
    let calls = 0; const waits = [];
    const fetch = load().createModelRetryFetch(async () => { calls++; if (calls === 1) throw recoverable ? new TypeError('fetch failed') : new Error('application bug'); return new Response('{}'); },
      { sleep: async ms => waits.push(ms), random: () => 0.5, onRetry: () => {} });
    if (recoverable) { assert.equal((await fetch(url, input)).status, 200); assert.equal(calls, 2); assert.deepEqual(waits, [2000]); }
    else { await assert.rejects(fetch(url, input), /application bug/); assert.equal(calls, 1); }
  }
});

test('a Request input is replayed without consuming or changing its JSON body', async () => {
  const f = fixture([503, 200]); const request = new Request(url, input);
  assert.equal((await f.fetch(request)).status, 200); assert.deepEqual(f.requests, [input.body, input.body]);
  assert.equal(request.bodyUsed, false);
});

test('a provider no-retry directive prevents an automatic retry', async () => {
  for (const status of [401, 429, 520, 521, 522, 523, 524]) {
    const f = fixture([status], { 'x-should-retry': 'false' });
    assert.equal((await f.fetch(url, input)).status, status); assert.equal(f.calls(), 1);
    assert.deepEqual(f.waits, []);
  }
});
