import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const { routineDraftSchema, nativeRoutineDraftSchema, parseRoutineProposal, formatRoutinePrompt } = loadModule('lib/agent-routine.ts');
const { validateCreateRoutineInput, sameRoutineFields, routineSummary, readRoutineBody } = loadModule('lib/agent-routines-validation.ts');
const { parseRoutineSummary } = loadModule('lib/agent-routines-client.ts');
const { routineScheduleUpdateProposal } = loadModule('lib/routine-schedule-editor.ts');
const { routineFeedbackDraft } = loadModule('lib/agent-routine-feedback-client.ts');
const id = '11111111-1111-4111-8111-111111111111';
const schedule = { frequency: 'daily', startDate: '2027-01-01', time: '09:00', timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], monthDay: null };
const draft = { name: 'Submit daily form', goal: 'Submit the configured status and report the receipt.', instructions: 'Open https://example.com/status and submit status Available. Return the confirmation receipt.', schedule, tools: [] };
const plain = value => JSON.parse(JSON.stringify(value));

test('browser routines default to Steel with bounded limits while old tool-only drafts remain unchanged', () => {
  const parsed = routineDraftSchema.parse({ ...draft, browser: {} });
  assert.deepEqual(plain(parsed.browser), { provider: 'steel', maxActions: 28, timeoutSeconds: 300 });
  assert.equal(Object.hasOwn(routineDraftSchema.parse(draft), 'browser'), false);
  for (const browser of [{ provider: 'browserbase' }, { provider: 'firecrawl' }, { provider: 'automatic' }, { maxActions: 0 }, { maxActions: 61 }, { timeoutSeconds: 901 }, { timeoutSeconds: 29 }, { profileId: 'foreign' }, { fallback: 'steel' }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser }).success, false);
  }
});

test('create validation preserves interactive task instructions and local choice independently of tools', () => {
  const proposal = parseRoutineProposal({ id, ...draft, browser: { provider: 'playwright', maxActions: 40, timeoutSeconds: 300 } });
  assert.ok(proposal);
  const input = validateCreateRoutineInput({ agentId: id, routine: proposal });
  assert.equal(input.instructions, draft.instructions);
  assert.deepEqual(plain(input.browser), proposal.browser);
  assert.deepEqual(plain(input.tools), []);
});

test('browser limits accept their inclusive bounds and reject noninteger or nullable saved configuration', () => {
  for (const browser of [{ maxActions: 1, timeoutSeconds: 30 }, { maxActions: 60, timeoutSeconds: 900 }, { timeoutSeconds: 180 }, { timeoutSeconds: 600 }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser }).success, true);
  }
  for (const browser of [null, { provider: null }, { maxActions: 2.5 }, { timeoutSeconds: 30.5 }, { maxActions: '28' }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser }).success, false);
  }
});

const binding = {
  websiteUrl: 'https://example.com/status', allowedOrigins: ['https://api.example.com'],
  scope: 'Submit the reviewed daily status only.',
  inputs: [{ name: 'status', source: 'fixed', value: 'Available' }, { name: 'date', source: 'scheduled_date' }],
  confirmation: { text: 'Status saved', url: 'https://example.com/receipt' },
};

test('reviewed website bindings round trip through proposal, create, summary and schedule edits', () => {
  const proposal = parseRoutineProposal({ id, ...draft, browser: { binding } });
  assert.ok(proposal, 'A complete reviewed website binding must be accepted.');
  const input = validateCreateRoutineInput({ agentId: id, routine: proposal });
  assert.deepEqual(plain(input.browser.binding), binding);
  const summary = routineSummary({ ...input, routineId: id, isActive: false, nextRunAt: null, createdAt: new Date('2026-12-11T00:00:00Z'), version: '1' }, []);
  assert.deepEqual(plain(parseRoutineSummary(summary).browser.binding), binding);
  assert.deepEqual(plain(routineScheduleUpdateProposal(summary, { ...schedule, time: '10:00' }).browser.binding), binding);
  assert.match(formatRoutinePrompt(proposal), /https:\/\/example.com\/status/);
  assert.match(formatRoutinePrompt(proposal), /Submit the reviewed daily status only/);
  assert.match(formatRoutinePrompt(proposal), /Status saved/);
});

test('binding edits invalidate a saved occurrence while equivalent origin and input order compare equally', () => {
  const fields = { ...draft, browser: { provider: 'steel', maxActions: 28, timeoutSeconds: 180, binding } };
  const same = { ...binding, websiteUrl: 'https://EXAMPLE.com:443/status', allowedOrigins: ['https://example.com/', 'https://api.example.com/', 'https://api.example.com'], inputs: [...binding.inputs].reverse() };
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, binding: same } }), true);
  for (const changed of [{ scope: 'Read only.' }, { websiteUrl: 'https://example.com/other' }, { allowedOrigins: ['https://other.example.com'] },
    { confirmation: { text: 'A different receipt' } }, { confirmation: { ...binding.confirmation, url: 'https://example.com/other-receipt' } },
    { inputs: [{ ...binding.inputs[0], value: 'Busy' }, binding.inputs[1]] }, { inputs: [binding.inputs[0], { name: 'date', source: 'fixed', value: '2027-01-01' }] }]) {
    assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, binding: { ...binding, ...changed } } }), false, JSON.stringify(changed));
  }
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, binding: undefined } }), false);
});

test('website bindings reject private destinations, credentials, foreign profiles and incomplete inputs', () => {
  for (const websiteUrl of ['file:///status', 'https://localhost/status', 'https://app.localhost/status', 'https://127.0.0.1/status',
    'http://10.1.2.3/status', 'http://169.254.169.254/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fc00::1]/', 'https://example.com:444/',
    'https://user:password@example.com/', 'https://example.com/?token=private', 'https://example.com/#access_token=private', 'https://{{host}}/']) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser: { binding: { ...binding, websiteUrl } } }).success, false, websiteUrl);
  }
  for (const changed of [{ scope: ' ' }, { confirmation: { text: '' } }, { profileId: 'foreign' }, { credentials: { username: 'foreign' } },
    { inputs: [{ name: 'date', source: 'scheduled_date' }, { name: 'date', source: 'fixed', value: 'x' }] },
    { inputs: [{ name: 'status', source: 'fixed' }] }, { inputs: [{ name: 'status', source: 'fixed', value: '' }] },
    { inputs: [{ name: 'date', source: 'scheduled_date', value: '2027-01-01' }] }, { allowedOrigins: ['https://localhost'] },
    { confirmation: { text: 'Saved', url: 'https://other.example.com/receipt' } }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser: { binding: { ...binding, ...changed } } }).success, false, JSON.stringify(changed));
  }
});

test('canonical website comparisons distinguish input templates from literal lookalike URLs', () => {
  const templated = { ...binding, websiteUrl: 'https://example.com/status?date={{date}}' };
  const fields = { ...draft, browser: { provider: 'steel', maxActions: 28, timeoutSeconds: 300, binding: templated } };
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, binding: { ...templated, websiteUrl: 'https://example.com/status?date=routine-input-date' } } }), false);
  const positioned = { ...templated, websiteUrl: 'https://example.com/{{date}}/routine-input-date' };
  assert.equal(sameRoutineFields({ ...fields, browser: { ...fields.browser, binding: positioned } }, { ...fields, browser: { ...fields.browser, binding: { ...positioned, websiteUrl: 'https://example.com/routine-input-date/{{date}}' } } }), false);
});

test('schema-valid bindings fit the bounded request reader even with escaped text and full inputs', async () => {
  const text = '\u0000'.repeat(1000);
  const large = { id, ...draft, goal: text, instructions: text.repeat(4), browser: { binding: {
    ...binding, scope: text.repeat(2), inputs: Array.from({ length: 16 }, (_, index) => ({ name: `input${index}`, source: 'fixed', value: text })),
    confirmation: { text },
  } } };
  assert.ok(parseRoutineProposal(large), 'This request uses supported schema bounds.');
  const body = JSON.stringify({ agentId: id, routine: large });
  assert.ok(Buffer.byteLength(body) > 20_000);
  const parsed = await readRoutineBody(new Request('https://example.com/api/agent/routines', { method: 'POST', body }));
  assert.deepEqual(plain(parsed), JSON.parse(body));
});

test('native browser arguments allow strict-provider empty fields but text proposals remain strict', () => {
  const native = nativeRoutineDraftSchema.parse({ ...draft, browser: { provider: null, maxActions: null, timeoutSeconds: null } });
  assert.deepEqual(plain(native.browser), { provider: null, maxActions: null, timeoutSeconds: null });
  assert.equal(nativeRoutineDraftSchema.safeParse({ ...draft, browser: null }).success, true);
  assert.equal(parseRoutineProposal({ id, ...draft, browser: null }), null);
  assert.equal(parseRoutineProposal({ id, ...draft, browser: { profileId: 'foreign' } }), null);
});

test('browser method and limits participate in version comparisons', () => {
  const fields = { ...draft, tools: [], browser: { provider: 'steel', maxActions: 28, timeoutSeconds: 180 } };
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser } }), true);
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, provider: 'playwright' } }), false);
  assert.equal(sameRoutineFields(fields, { ...fields, browser: undefined }), false);
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, maxActions: 40 } }), false);
  assert.equal(sameRoutineFields(fields, { ...fields, browser: { ...fields.browser, timeoutSeconds: 300 } }), false);
  assert.equal(sameRoutineFields(draft, { ...draft, browser: null }), true);
});

test('summary, schedule changes and edit feedback retain reviewed browser settings', () => {
  const browser = { provider: 'playwright', maxActions: 40, timeoutSeconds: 300 };
  const record = { ...draft, browser, tools: [], routineId: id, agentId: id, isActive: false, nextRunAt: new Date('2027-01-01T03:30:00Z'), createdAt: new Date('2026-12-07T10:00:00Z'), version: '4' };
  const summary = routineSummary(record, []);
  assert.deepEqual(plain(parseRoutineSummary(summary)?.browser), browser);
  const updated = routineScheduleUpdateProposal(summary, { ...schedule, time: '10:00' });
  assert.deepEqual(plain(updated.browser), browser);
  assert.deepEqual(plain(routineFeedbackDraft(updated).browser), browser);
  assert.match(formatRoutinePrompt(updated), /Local Playwright/);
  assert.match(formatRoutinePrompt(updated), /40.*300/);
  assert.equal(Object.hasOwn(parseRoutineSummary(routineSummary({ ...record, browser: null }, [])), 'browser'), false);
});
