import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
const browser = { provider: 'steel', maxActions: 28, timeoutSeconds: 300 };
const binding = {
  websiteUrl: 'https://EXAMPLE.com:443/status?date={{date}}',
  allowedOrigins: ['https://api.example.com/path', 'https://example.com/'],
  scope: 'Submit {{status}} for {{date}} on this website only.',
  inputs: [{ name: 'status', source: 'fixed', value: 'Available & ready' }, { name: 'date', source: 'scheduled_date' }],
  confirmation: { text: '{{status}} saved for {{date}}', url: 'https://example.com/receipt?date={{date}}' },
};

function prepare(...args) {
  const bindingModule = loadModule('lib/routine-browser-binding.ts');
  assert.equal(typeof bindingModule.prepareRoutineBrowserTask, 'function');
  return bindingModule.prepareRoutineBrowserTask(...args);
}

test('a bound task resolves fixed values and the reserved occurrence date in the schedule timezone', () => {
  const prepared = prepare('Submit {{status}} dated {{date}}.', { ...browser, binding }, new Date('2027-01-01T23:30:00Z'), 'Asia/Kolkata');
  assert.equal(prepared.task, 'Submit Available & ready dated 2027-01-02.');
  assert.deepEqual(plain(prepared.binding), {
    websiteUrl: 'https://example.com/status?date=2027-01-02', allowedOrigins: ['https://api.example.com', 'https://example.com'],
    scope: 'Submit Available & ready for 2027-01-02 on this website only.', inputs: { status: 'Available & ready', date: '2027-01-02' },
    confirmation: { text: 'Available & ready saved for 2027-01-02', url: 'https://example.com/receipt?date=2027-01-02' },
  });
  const scope = JSON.parse(prepared.authorizedScope);
  assert.deepEqual(scope.currentTaskInstructions, ['Submit Available & ready dated 2027-01-02.\nWebsite scope: Submit Available & ready for 2027-01-02 on this website only.']);
  assert.deepEqual(scope.historicalContext, []);
});

test('date inputs use the occurrence calendar date across midnight and daylight saving transitions', () => {
  const dated = { ...browser, binding: { ...binding, inputs: [{ name: 'status', source: 'fixed', value: 'Available' }, binding.inputs[1]] } };
  for (const [instant, zone, expected] of [['2027-01-01T01:00:00Z', 'America/Los_Angeles', '2026-12-31'],
    ['2027-03-14T06:30:00Z', 'America/New_York', '2027-03-14'], ['2027-03-14T07:30:00Z', 'America/New_York', '2027-03-14']]) {
    assert.equal(prepare('Status {{date}}', dated, new Date(instant), zone).binding.inputs.date, expected);
  }
});

test('URL input substitutions encode values as data and retain the configured origin fence', () => {
  const prepared = prepare('Read {{term}}.', { ...browser, binding: {
    websiteUrl: 'https://example.com/search?q={{term}}', scope: 'Read the search.', inputs: [{ name: 'term', source: 'fixed', value: 'a&redirect=https://other.example.com/#secret' }],
    confirmation: { text: 'Search loaded' },
  } }, new Date('2027-01-01T00:00:00Z'), 'UTC');
  assert.equal(prepared.binding.websiteUrl, 'https://example.com/search?q=a%26redirect%3Dhttps%3A%2F%2Fother.example.com%2F%23secret');
  assert.deepEqual(plain(prepared.binding.allowedOrigins), ['https://example.com']);
});

test('unbound legacy routines retain their task and original authorization scope', () => {
  const prepared = prepare('Read the saved report.', { ...browser, timeoutSeconds: 180 }, new Date('2027-01-01T00:00:00Z'), 'UTC');
  assert.equal(prepared.task, 'Read the saved report.');
  assert.equal(Object.hasOwn(prepared, 'binding'), false);
  assert.deepEqual(JSON.parse(prepared.authorizedScope).currentTaskInstructions, ['Read the saved report.']);
});

test('invalid and unresolved occurrence inputs block preparation before browser work', () => {
  const bound = { ...browser, binding };
  for (const [instructions, candidate, instant, zone] of [
    ['Submit {{missing}}', bound, new Date('2027-01-01T00:00:00Z'), 'UTC'],
    ['Submit {{date', bound, new Date('2027-01-01T00:00:00Z'), 'UTC'],
    ['Submit', { ...browser, binding: { ...binding, inputs: [...binding.inputs, binding.inputs[0]] } }, new Date('2027-01-01T00:00:00Z'), 'UTC'],
    ['Submit', { ...browser, binding: { ...binding, inputs: [{ name: 'status', source: 'fixed', value: '{{missing}}' }, binding.inputs[1]] } }, new Date('2027-01-01T00:00:00Z'), 'UTC'],
    ['Submit', { ...browser, profileId: 'foreign', binding }, new Date('2027-01-01T00:00:00Z'), 'UTC'],
    ['Submit', bound, new Date('invalid'), 'UTC'], ['Submit', bound, new Date('2027-01-01T00:00:00Z'), 'Invalid/Zone'],
    ['{{status}}'.repeat(100), { ...browser, binding: { ...binding, inputs: [{ name: 'status', source: 'fixed', value: 'x'.repeat(1000) }, binding.inputs[1]] } }, new Date('2027-01-01T00:00:00Z'), 'UTC'],
  ]) assert.throws(() => prepare(instructions, candidate, instant, zone));
});

test('binding placeholders in confirmation or scope require a declared occurrence input', () => {
  for (const changed of [{ scope: 'Only {{missing}}' }, { confirmation: { text: 'Saved {{missing}}' } },
    { websiteUrl: 'https://example.com/{{missing}}' }, { confirmation: { text: 'Saved', url: 'https://example.com/{{missing}}' } }]) {
    assert.throws(() => prepare('Read the report.', { ...browser, binding: { ...binding, ...changed } }, new Date('2027-01-01T00:00:00Z'), 'UTC'));
  }
});
