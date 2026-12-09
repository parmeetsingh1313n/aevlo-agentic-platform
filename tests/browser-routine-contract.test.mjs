import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const { routineDraftSchema, nativeRoutineDraftSchema, parseRoutineProposal, formatRoutinePrompt } = loadModule('lib/agent-routine.ts');
const { validateCreateRoutineInput, sameRoutineFields, routineSummary } = loadModule('lib/agent-routines-validation.ts');
const { parseRoutineSummary } = loadModule('lib/agent-routines-client.ts');
const { routineScheduleUpdateProposal } = loadModule('lib/routine-schedule-editor.ts');
const { routineFeedbackDraft } = loadModule('lib/agent-routine-feedback-client.ts');
const id = '11111111-1111-4111-8111-111111111111';
const schedule = { frequency: 'daily', startDate: '2027-01-01', time: '09:00', timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], monthDay: null };
const draft = { name: 'Submit daily form', goal: 'Submit the configured status and report the receipt.', instructions: 'Open https://example.com/status and submit status Available. Return the confirmation receipt.', schedule, tools: [] };
const plain = value => JSON.parse(JSON.stringify(value));

test('browser routines default to Steel with bounded limits while old tool-only drafts remain unchanged', () => {
  const parsed = routineDraftSchema.parse({ ...draft, browser: {} });
  assert.deepEqual(plain(parsed.browser), { provider: 'steel', maxActions: 28, timeoutSeconds: 180 });
  assert.equal(Object.hasOwn(routineDraftSchema.parse(draft), 'browser'), false);
  for (const browser of [{ provider: 'browserbase' }, { provider: 'firecrawl' }, { provider: 'automatic' }, { maxActions: 0 }, { maxActions: 61 }, { timeoutSeconds: 601 }, { timeoutSeconds: 29 }, { profileId: 'foreign' }, { fallback: 'steel' }]) {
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
  for (const browser of [{ maxActions: 1, timeoutSeconds: 30 }, { maxActions: 60, timeoutSeconds: 600 }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser }).success, true);
  }
  for (const browser of [null, { provider: null }, { maxActions: 2.5 }, { timeoutSeconds: 30.5 }, { maxActions: '28' }]) {
    assert.equal(routineDraftSchema.safeParse({ ...draft, browser }).success, false);
  }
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
