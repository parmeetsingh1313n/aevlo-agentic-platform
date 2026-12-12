import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule } from './helpers/load-ts-module.mjs';
const { executeScheduledRoutine } = loadModule('lib/routine-execution.ts');
const id = '11111111-1111-4111-8111-111111111111';
const browser = { provider: 'steel', maxActions: 28, timeoutSeconds: 180 };
const claim = () => ({ runId: id, routineId: id, agentId: id, userEmail: 'owner@example.com', trigger: 'manual', scheduledFor: new Date('2026-12-07T03:30:00Z'), routine: {
  routineId: id, agentId: id, name: 'Website form', goal: 'Submit the reviewed form and deliver its receipt.', instructions: 'Open https://example.com/form and submit status Available. Deliver the confirmed receipt to Slack #team.',
  schedule: { timezone: 'Asia/Kolkata' }, browser, tools: [], isActive: false, version: '1', createdAt: new Date(), nextRunAt: null,
} });
const signal = () => new AbortController().signal;
const receipt = overrides => ({ provider: 'steel', resultType: 'completed', response: 'Status Available submitted. Receipt 123.', actions: 3, evidence: [{ url: 'https://example.com/form', detail: 'Receipt 123 is visible.' }], ...overrides });

const binding = { websiteUrl: 'https://example.com/form', scope: 'Submit status {{status}} for {{date}} once.',
  inputs: [{ name: 'status', source: 'fixed', value: 'Available' }, { name: 'date', source: 'scheduled_date' }],
  confirmation: { text: 'Receipt 123' } };

test('bound scheduled work resolves saved inputs from its occurrence and passes server-owned binding', async () => {
  const occurrence = claim();
  occurrence.routine.browser = { ...browser, binding };
  occurrence.routine.instructions = 'Open the form and submit {{status}} for {{date}}.';
  const f = fixture({ executeBrowser: async (task, context) => {
    assert.match(task, /Available/); assert.match(task, /2026-12-07/);
    assert.equal(task.includes('{{'), false);
    assert.equal(context.binding.websiteUrl, binding.websiteUrl);
    assert.deepEqual(Array.from(context.binding.allowedOrigins), ['https://example.com']);
    assert.match(context.authorizedScope, /Submit status Available/);
    return receipt();
  } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});

test('an unresolved saved input blocks before any browser or connected-tool work', async () => {
  const occurrence = claim(); occurrence.routine.browser = { ...browser, binding };
  occurrence.routine.instructions = 'Submit {{missing}} once.'; occurrence.routine.tools = ['slack'];
  const f = fixture({ getTools: () => assert.fail('Invalid inputs cannot authorize connected tools'),
    getBrowser: () => assert.fail('Invalid inputs cannot inspect the browser'), executeBrowser: () => assert.fail('Invalid inputs cannot dispatch') });
  const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(result.status, 'blocked'); assert.equal(result.code, 'ROUTINE_BROWSER_BINDING_INVALID');
});

test('connected-tool reporting uses the same occurrence-resolved instructions', async () => {
  const occurrence = claim(); occurrence.routine.browser = { ...browser, binding }; occurrence.routine.tools = ['slack'];
  occurrence.routine.instructions = 'Submit {{status}} for {{date}} and report the receipt to Slack.';
  const f = fixture({ execute: async (_agent, messages, _signal, _tools, _planning, context) => {
    assert.match(messages[0].content, /Available.*2026-12-07/);
    assert.ok(context.browserResult); return { response: 'Delivered receipt 123.', executionStatus: 'succeeded' };
  } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});
function fixture(overrides = {}) {
  const calls = [];
  const deps = {
    getAgent: async () => ({ agentId: id, name: 'Agent', description: null }),
    getCatalog: async () => [{ slug: 'slack', isActive: true }],
    getTools: async () => { calls.push('tools'); return { tools: [{ name: 'SLACK_SEND_MESSAGE' }], readiness: [{ slug: 'slack', enabled: true, connection: 'ready' }] }; },
    authorize: async (_claim, phase) => { calls.push(phase); return true; },
    getBrowser: async (_owner, _id, provider) => { calls.push('browser-status'); return { provider, status: 'stopped' }; },
    executeBrowser: async (_task, context) => { calls.push('browser'); assert.equal(context.provider, 'steel'); assert.equal(context.scheduled, true); await context.beforeAction(); return receipt(); },
    execute: async (_agent, _messages, _signal, _tools, _planning, context) => { calls.push('delivery'); assert.equal(context.browserResult.response, receipt().response); return { response: 'Delivered receipt 123 to #team.', executionStatus: 'succeeded' }; },
    ...overrides,
  };
  return { calls, deps };
}

test('a browser-only occurrence uses the shared executor and verified evidence without a routing model', async () => {
  const f = fixture({ execute: () => assert.fail('Browser-only output must not spend another model turn') });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, 'succeeded'); assert.match(result.response, /Receipt 123/); assert.match(result.response, /https:\/\/example.com/);
  assert.ok(f.calls.includes('browser'));
});

test('browser evidence remains structured when a later delivery fails', async () => {
  const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ execute: async () => ({ response: 'Slack rejected the message.', executionStatus: 'failed', executionDetails: {
    version: 1, steps: [{ name: 'SLACK_SEND_MESSAGE', phase: 'tool', status: 'failed' }], evidence: [],
    usage: { requests: 1, inputTokens: 20, outputTokens: 10, totalTokens: 30, coverage: 'integration-model' },
  } }) });
  const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(result.status, 'failed');
  assert.equal(result.details.evidence[0].url, 'https://example.com/form');
  assert.equal(result.details.steps.find(step => step.phase === 'browser').status, 'succeeded');
  assert.equal(result.details.steps.find(step => step.phase === 'tool').status, 'failed');
  assert.equal(result.details.usage.totalTokens, 30);
  assert.equal(result.details.usage.coverage, 'integration-model');
});

test('scheduled browser execution receives the server checkpoint callbacks', async () => {
  const checkpoint = { beforeDispatch: async () => id, afterDispatch: async () => {}, saveReceipt: async () => {} };
  const f = fixture({ checkpoint: () => checkpoint, executeBrowser: async (_task, context) => {
    assert.equal(context.checkpoint, checkpoint); return receipt();
  } });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.details.usage, undefined);
});

test('configured tools are preflighted before browser work and receive only its verified result for delivery', async () => {
  const occurrence = claim(); occurrence.routine.tools = ['slack']; const f = fixture();
  const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(result.status, 'succeeded'); assert.ok(f.calls.indexOf('tools') < f.calls.indexOf('browser')); assert.ok(f.calls.indexOf('browser') < f.calls.indexOf('delivery'));
});

test('login, verification and uncertain browser outcomes block dependent delivery', async () => {
  for (const outcome of [receipt({ resultType: 'blocked', needsLogin: true, response: 'Login expired' }), receipt({ resultType: 'blocked', needsVerification: true }), receipt({ resultType: 'uncertain' }), receipt({ resultType: 'failed' })]) {
    const occurrence = claim(); occurrence.routine.tools = ['slack'];
    const f = fixture({ executeBrowser: async () => outcome, execute: () => assert.fail('Unverified browser work cannot authorize delivery') });
    const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
    assert.equal(result.status, outcome.resultType);
    if (outcome.needsLogin) assert.equal(result.code, 'ROUTINE_BROWSER_LOGIN_REQUIRED');
  }
});

test('a scheduled CAPTCHA sign-in handoff returns the secure card without authorizing delivery or continuation', async () => {
  const challenge = { id, provider: 'steel', origin: 'https://example.com', siteLabel: 'example.com', captcha: { kind: 'image' } };
  const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ executeBrowser: async () => receipt({ resultType: 'blocked', needsLogin: true, browserLogin: challenge, response: 'Sign in using the secure card.' }),
    execute: () => assert.fail('A login handoff must never authorize delivery') });
  const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(result.status, 'blocked'); assert.equal(result.code, 'ROUTINE_BROWSER_LOGIN_REQUIRED');
  assert.deepEqual(JSON.parse(JSON.stringify(result.browserLogin)), challenge);
  assert.equal(result.executionTask, undefined);
  for (const invalid of [{ ...challenge, provider: 'playwright' }, { ...challenge, origin: 'https://example.com/?token=secret' }]) {
    const bad = fixture({ executeBrowser: async () => receipt({ resultType: 'blocked', needsLogin: true, browserLogin: invalid }) });
    assert.equal((await executeScheduledRoutine(claim(), signal(), bad.deps)).status, 'uncertain');
  }
});

test('forged success receipts and unavailable providers never become completed work', async () => {
  for (const bad of [receipt({ provider: 'playwright' }), receipt({ evidence: [] }), receipt({ actions: 100 })]) {
    const f = fixture({ executeBrowser: async () => bad });
    assert.notEqual((await executeScheduledRoutine(claim(), signal(), f.deps)).status, 'succeeded');
  }
  const f = fixture({ getBrowser: async () => ({ provider: 'steel', status: 'not_configured' }), executeBrowser: () => assert.fail('Unavailable browser cannot start') });
  assert.equal((await executeScheduledRoutine(claim(), signal(), f.deps)).code, 'ROUTINE_BROWSER_UNAVAILABLE');
});

test('local choice never falls back to Steel and scheduled browser cleanup errors cannot become success', async () => {
  const occurrence = claim(); occurrence.routine.browser = { ...browser, provider: 'playwright' };
  const f = fixture({ executeBrowser: async (_task, context) => { assert.equal(context.provider, 'playwright'); return receipt({ provider: 'playwright', cleanupFailed: true }); } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'uncertain');
});

test('legacy SQL null browser settings retain the existing tool-only execution path', async () => {
  const occurrence = claim(); occurrence.routine.browser = null;
  const f = fixture({ getBrowser: () => assert.fail('Legacy routines do not inspect browser availability'),
    execute: async (_agent, _messages, _signal, _tools, _planning, context) => {
      assert.equal(context.browserResult, undefined); return { response: 'Legacy output.', executionStatus: 'succeeded' };
    } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});

test('a late browser receipt after cancellation preserves confirmed work and cannot authorize delivery', async () => {
  const stop = new AbortController(); const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ executeBrowser: async () => { stop.abort(); return receipt(); },
    execute: () => assert.fail('Stopped occurrence cannot deliver') });
  const result = await executeScheduledRoutine(occurrence, stop.signal, f.deps);
  assert.notEqual(result.status, 'succeeded'); assert.match(result.response, /Receipt 123/);
});

test('a browser-only late receipt after cancellation cannot mark the occurrence succeeded', async () => {
  const stop = new AbortController();
  const f = fixture({ executeBrowser: async () => { stop.abort(); return receipt(); } });
  const result = await executeScheduledRoutine(claim(), stop.signal, f.deps);
  assert.equal(result.status, 'blocked'); assert.equal(result.code, 'ROUTINE_STOPPED');
  assert.match(result.response, /Receipt 123/);
});

test('a late delivery result cannot hide cancellation after external dispatch', async () => {
  const stop = new AbortController(); const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ execute: async (_agent, _messages, _signal, _tools, _planning, context) => {
    await context.beforeExternalAction(); stop.abort(); return { response: 'Delivered.', executionStatus: 'succeeded' };
  } });
  const result = await executeScheduledRoutine(occurrence, stop.signal, f.deps);
  assert.equal(result.status, 'uncertain'); assert.match(result.response, /Receipt 123/);
});

test('unready integrations stop before browser availability or action dispatch', async () => {
  const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ getTools: async () => ({ tools: [], readiness: [] }),
    getBrowser: () => assert.fail('Browser preflight must wait for configured integrations'),
    executeBrowser: () => assert.fail('Browser work cannot bypass integration readiness') });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).code, 'ROUTINE_TOOLS_NOT_READY');
});

test('each browser action uses the occurrence authorization gate and stops after a saved change', async () => {
  let authorizations = 0; let actions = 0;
  const f = fixture({ authorize: async () => ++authorizations < 3,
    executeBrowser: async (_task, context) => {
      await context.beforeAction(); actions++;
      await context.beforeAction(); actions++;
      return receipt();
    } });
  const result = await executeScheduledRoutine(claim(), signal(), f.deps);
  assert.equal(actions, 1); assert.equal(result.status, 'uncertain');
});

test('cancellation during an awaited browser authorization prevents the pending action', async () => {
  const controller = new AbortController(); let actions = 0;
  const f = fixture({ authorize: async (_claim, phase) => { if (phase === 'external') controller.abort(); return true; },
    executeBrowser: async (_task, context) => { await context.beforeAction(); actions++; return receipt(); } });
  const result = await executeScheduledRoutine(claim(), controller.signal, f.deps);
  assert.equal(actions, 0); assert.equal(result.status, 'blocked');
});

test('browser dispatch receives only saved authority and the reviewed limits', async () => {
  const occurrence = claim(); occurrence.routine.browser = { provider: 'steel', maxActions: 60, timeoutSeconds: 600 };
  const f = fixture({ executeBrowser: async (task, context) => {
    assert.equal(task, occurrence.routine.instructions);
    assert.equal(context.email, 'owner@example.com'); assert.equal(context.agentId, id);
    assert.equal(context.maxActions, 60); assert.equal(context.timeoutSeconds, 600);
    assert.deepEqual(JSON.parse(context.authorizedScope), { version: 1, currentTaskInstructions: [occurrence.routine.instructions], historicalContext: [] });
    return receipt({ actions: 35 });
  } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});

test('invalid saved browser limits and unsafe evidence cannot authorize delivery', async () => {
  for (const invalid of [{ provider: 'firecrawl', maxActions: 28, timeoutSeconds: 180 },
    { provider: 'steel', maxActions: 0, timeoutSeconds: 180 }, { provider: 'steel', maxActions: 61, timeoutSeconds: 180 },
    { provider: 'steel', maxActions: 28, timeoutSeconds: 29 }, { provider: 'steel', maxActions: 28, timeoutSeconds: 901 }]) {
    const occurrence = claim(); occurrence.routine.browser = invalid;
    const f = fixture({ executeBrowser: () => assert.fail('Invalid saved browser configuration cannot dispatch') });
    assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).code, 'ROUTINE_BROWSER_INVALID');
  }
  for (const bad of [receipt({ evidence: [{ url: 'https://example.com/?token=secret', detail: 'Unsafe URL' }] }),
    receipt({ resultType: 'completed', needsLogin: true }), receipt({ actions: 1.5 }), receipt({ response: '' })]) {
    const occurrence = claim(); occurrence.routine.tools = ['slack'];
    const f = fixture({ executeBrowser: async () => bad, execute: () => assert.fail('Invalid receipt cannot dispatch delivery') });
    assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'uncertain');
  }
});

test('verified browser evidence survives a blocked or failed delivery without replaying the browser phase', async () => {
  for (const delivery of [async () => ({ response: 'Saved channel is unavailable.', executionStatus: 'blocked' }),
    async () => { throw new Error('private upstream internals'); }]) {
    const occurrence = claim(); occurrence.routine.tools = ['slack']; let browserCalls = 0;
    const f = fixture({ executeBrowser: async () => { browserCalls++; return receipt(); }, execute: delivery });
    const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
    assert.notEqual(result.status, 'succeeded'); assert.equal(browserCalls, 1);
    assert.match(result.response, /Receipt 123/); assert.match(result.response, /https:\/\/example.com\/form/);
    assert.ok(!result.error.includes('private upstream'));
  }
});

test('a stop after verified browser work prevents delivery and retains the confirmed receipt', async () => {
  const occurrence = claim(); occurrence.routine.tools = ['slack']; const controller = new AbortController();
  const f = fixture({ executeBrowser: async () => { controller.abort(); return receipt(); },
    execute: () => assert.fail('A stopped occurrence cannot deliver its browser result') });
  const result = await executeScheduledRoutine(occurrence, controller.signal, f.deps);
  assert.equal(result.status, 'blocked'); assert.match(result.response, /Receipt 123/);
});

test('dependent delivery never exposes a tool that repeats the browser phase', async () => {
  const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const f = fixture({ getTools: async () => ({ tools: [{ type: 'function', name: 'browser_task' }, { type: 'function', name: 'SLACK_SEND_MESSAGE' }],
    readiness: [{ slug: 'slack', enabled: true, connection: 'ready' }] }),
    execute: async (_agent, _messages, _signal, tools) => {
      assert.deepEqual(Array.from(tools, tool => tool.name), ['SLACK_SEND_MESSAGE']);
      return { response: 'Delivered.', executionStatus: 'succeeded' };
    } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});

test('delivery deadline prevents a pending destination write and retains browser evidence', async (t) => {
  const occurrence = claim(); occurrence.routine.tools = ['slack'];
  const deadline = new AbortController(); let deliveries = 0;
  t.mock.method(AbortSignal, 'timeout', milliseconds => { assert.equal(milliseconds, 120_000); return deadline.signal; });
  const f = fixture({ execute: async (_agent, _messages, incoming, _tools, _planning, context) => {
    deadline.abort(); assert.equal(incoming.aborted, true);
    await context.beforeExternalAction(); deliveries++;
    return { response: 'Delivered.', executionStatus: 'succeeded' };
  } });
  const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(deliveries, 0); assert.equal(result.status, 'blocked');
  assert.match(result.response, /Receipt 123/);
});

test('default browser dispatch forwards saved limits to the live shared executor binding', async (t) => {
  const executor = loadModule('lib/browser-tools.ts'); const f = fixture(); delete f.deps.executeBrowser;
  let received;
  t.mock.method(executor, 'executeBrowserTask', async (task, context) => { received = { task, context }; return receipt(); });
  const occurrence = claim(); const result = await executeScheduledRoutine(occurrence, signal(), f.deps);
  assert.equal(result.status, 'succeeded'); assert.equal(received.task, occurrence.routine.instructions);
  assert.equal(received.context.scheduled, true); assert.equal(received.context.maxActions, 28);
  assert.equal(received.context.timeoutSeconds, 180); assert.equal(received.context.provider, 'steel');
});

test('legacy null browser settings keep integration-only routine execution', async () => {
  const occurrence = claim(); occurrence.routine.browser = null; occurrence.routine.tools = ['slack'];
  const f = fixture({ getBrowser: () => assert.fail('Legacy routine cannot preflight a browser'),
    executeBrowser: () => assert.fail('Legacy routine cannot dispatch browser work'),
    execute: async (_agent, _messages, _signal, _tools, _planning, context) => {
      assert.equal(context.browserResult, undefined); return { response: 'Legacy delivery completed.', executionStatus: 'succeeded' };
    } });
  assert.equal((await executeScheduledRoutine(occurrence, signal(), f.deps)).status, 'succeeded');
});

test('a late browser success after cancellation cannot complete a browser-only occurrence', async () => {
  const controller = new AbortController();
  const f = fixture({ executeBrowser: async () => { controller.abort(); return receipt(); } });
  const result = await executeScheduledRoutine(claim(), controller.signal, f.deps);
  assert.equal(result.status, 'blocked'); assert.match(result.response, /Receipt 123/);
});

test('a late delivery success after cancellation preserves browser evidence without claiming completion', async () => {
  for (const started of [false, true]) {
    const occurrence = claim(); occurrence.routine.tools = ['slack']; const controller = new AbortController();
    const f = fixture({ execute: async (_agent, _messages, _signal, _tools, _planning, context) => {
      if (started) await context.beforeExternalAction();
      controller.abort(); return { response: 'Late destination acknowledgement.', executionStatus: 'succeeded' };
    } });
    const result = await executeScheduledRoutine(occurrence, controller.signal, f.deps);
    assert.equal(result.status, started ? 'uncertain' : 'blocked'); assert.match(result.response, /Receipt 123/);
  }
});
