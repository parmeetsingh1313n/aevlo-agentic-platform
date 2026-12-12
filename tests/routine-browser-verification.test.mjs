import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';

const { browserBindingAllowsUrl, verifyRoutineBrowserConfirmation } = loadModule('lib/routine-browser-verification.ts');
const binding = { websiteUrl: 'https://example.com/form', allowedOrigins: ['https://example.com'],
  scope: 'Submit the configured status once.', inputs: {}, confirmation: { text: 'Receipt 123', url: 'https://example.com/done' } };

test('bound navigation permits only configured origins, including port identity', () => {
  assert.equal(browserBindingAllowsUrl(binding, 'https://example.com/account'), true);
  for (const url of ['https://example.com.attacker.test/', 'http://example.com/', 'https://example.com:444/', 'about:blank', 'javascript:alert(1)', 'https://user:password@example.com/']) {
    assert.equal(browserBindingAllowsUrl(binding, url), false, url);
  }
  assert.equal(browserBindingAllowsUrl({ ...binding, allowedOrigins: [...binding.allowedOrigins, 'https://login.example.com'] }, 'https://login.example.com/'), true);
});

test('confirmation requires observed text and configured resulting URL, not a model claim', () => {
  assert.equal(verifyRoutineBrowserConfirmation(binding, { url: 'https://example.com/done', text: 'Submitted. Receipt\n  123 is ready.' }), true);
  for (const page of [{ url: 'https://example.com/done', text: 'Submit the form' }, { url: 'https://example.com/form', text: 'Receipt 123' },
    { url: 'https://attacker.test/done', text: 'Receipt 123' }, { url: '', text: 'Receipt 123' }, { url: 'https://example.com/done' }]) {
    assert.equal(verifyRoutineBrowserConfirmation(binding, page), false);
  }
});

test('text-only confirmation allows another authorized page and ignores presentation whitespace', () => {
  const textOnly = { ...binding, confirmation: { text: 'Status updated' } };
  assert.equal(verifyRoutineBrowserConfirmation(textOnly, { url: 'https://example.com/history', text: 'STATUS\t UPDATED' }), true);
  assert.equal(verifyRoutineBrowserConfirmation(textOnly, { url: 'https://example.com/history', text: 'Status unchanged' }), false);
});

test('exact confirmation compares the full URL including occurrence inputs and result parameters', () => {
  const dated = { ...binding, confirmation: { text: 'Receipt 123', url: 'https://example.com/done?date=2026-12-11#receipt' } };
  assert.equal(verifyRoutineBrowserConfirmation(dated, { url: dated.confirmation.url, text: 'Receipt 123' }), true);
  for (const url of ['https://example.com/done?date=2026-12-12#receipt', 'https://example.com/done?date=2026-12-11#failed',
    'https://example.com/done?date=2026-12-11&status=failed#receipt']) {
    assert.equal(verifyRoutineBrowserConfirmation(dated, { url, text: 'Receipt 123' }), false);
  }
  assert.equal(verifyRoutineBrowserConfirmation(binding, { url: 'https://example.com/done?status=failed', text: 'Receipt 123' }), false);
});
