import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const owner = "owner@example.invalid";
const call = (name, input) => ({ name, input });
const complete = data => ({ resultType: "completed", error: null, data });
const fixture = () => loadModule("lib/website-monitor-notification.ts").createMonitorNotificationGuard(owner, ["gmail", "slack"], async () => {});

test("notification recipients are enforced before dispatch, including nested execution", async () => {
  for (const input of [{ recipient_email: "attacker@example.invalid" }, { recipient_email: owner, cc: "attacker@example.invalid" },
    { recipient_email: owner, bcc: ["attacker@example.invalid"] }, { recipient_email: owner, raw: "encoded message" },
    { recipient_email: owner, user_id: "another-mailbox" }, { recipient_email: owner, to: "attacker@example.invalid" }]) {
    const guard = fixture();
    await assert.rejects(guard.beforeDispatch(false, call("GMAIL_SEND_EMAIL", input)), /owner|recipient|message/i);
    assert.equal(guard.attempted, false);
  }
  const guard = fixture();
  await assert.rejects(guard.beforeDispatch(false, call("COMPOSIO_EXECUTE_TOOL", { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "attacker@example.invalid" } })), /owner|recipient/i);
  await guard.beforeDispatch(false, call("COMPOSIO_EXECUTE_TOOL", { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner } }));
  assert.equal(guard.attempted, true);
  await assert.rejects(guard.beforeDispatch(false, call("GMAIL_SEND_EMAIL", { recipient_email: owner })), /once/i);
});

test("Slack sends require a successful owner lookup and the exact returned user identity", async () => {
  const guard = fixture();
  await assert.rejects(guard.beforeDispatch(false, call("SLACK_SEND_MESSAGE", { channel: "UOWNER", text: "notice" })), /identity|lookup/i);
  await assert.rejects(guard.beforeDispatch(false, call("SLACK_LOOKUP_USER_BY_EMAIL", { email: "attacker@example.invalid" })), /owner/i);
  const lookup = call("SLACK_LOOKUP_USER_BY_EMAIL", { email: owner });
  await guard.beforeDispatch(false, lookup);
  await guard.afterDispatch({ ...lookup, result: complete({ ok: true, user: { id: "UOWNER", profile: { email: "attacker@example.invalid" } } }) });
  await assert.rejects(guard.beforeDispatch(false, call("SLACK_SEND_MESSAGE", { channel: "UOWNER" })), /identity|lookup/i);
  await guard.afterDispatch({ ...lookup, result: complete({ ok: true, user: { id: "UOWNER", profile: { email: owner } } }) });
  await assert.rejects(guard.beforeDispatch(false, call("SLACK_SEND_MESSAGE", { channel: "CGENERAL" })), /owner|identity/i);
  await guard.beforeDispatch(false, call("SLACK_SEND_MESSAGE", { channel: "UOWNER", text: "notice" }));
  await assert.rejects(guard.beforeDispatch(false, call("SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL", { channel: "UOWNER" })), /once/i);
});

test("only confirmed sends count as delivered and batches cannot hide a duplicate send", async () => {
  const guard = fixture();
  await assert.rejects(guard.beforeDispatch(false, call("COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner } },
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner } },
  ] })), /sequential|one/i);
  assert.equal(guard.attempted, false);
  const send = call("GMAIL_SEND_EMAIL", { recipient_email: owner });
  await guard.beforeDispatch(false, send);
  await guard.afterDispatch({ ...send, result: { resultType: "failed", data: { id: "message" }, error: null } });
  assert.equal(guard.delivered, false);
  await guard.afterDispatch({ ...send, result: complete({ id: "message" }) });
  assert.equal(guard.delivered, false, "Slack has not been sent");
  const lookup = call("COMPOSIO_EXECUTE_TOOL", { tool_slug: "SLACK_LOOKUP_USER_BY_EMAIL", arguments: { email: owner } });
  await guard.beforeDispatch(false, lookup);
  await guard.afterDispatch({ ...lookup, result: complete({ response: { successful: true, data: { ok: true, user: { id: "UOWNER", profile: { email: owner } } } } }) });
  const slack = call("SLACK_SEND_MESSAGE", { channel: "UOWNER" });
  await guard.beforeDispatch(false, slack);
  await guard.afterDispatch({ ...slack, result: complete({ ok: true, channel: "DOWNER", ts: "123.456" }) });
  assert.equal(guard.delivered, true);
});

test("simultaneous model calls cannot reserve the same toolkit twice", async () => {
  let resume;
  const guard = loadModule("lib/website-monitor-notification.ts").createMonitorNotificationGuard(owner, ["gmail"], () => new Promise(resolve => { resume = resolve; }));
  const send = call("GMAIL_SEND_EMAIL", { recipient_email: owner });
  const first = guard.beforeDispatch(false, send);
  await assert.rejects(guard.beforeDispatch(false, send), /once/i);
  resume(); await first;
});

test("multi execution confirms one matching provider outcome and rejects ambiguous envelopes", async () => {
  for (const entry of [null, { tool_slug: "GMAIL_DELETE_MESSAGE", index: 0 }, { tool_slug: "GMAIL_SEND_EMAIL", index: 1 },
    { tool_slug: "GMAIL_SEND_EMAIL", index: 0, error: "failed" }, { tool_slug: "GMAIL_SEND_EMAIL", index: 0 }]) {
    const guard = loadModule("lib/website-monitor-notification.ts").createMonitorNotificationGuard(owner, ["gmail"], async () => {});
    const send = call("COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner } }] });
    await guard.beforeDispatch(false, send);
    const item = entry && { response: { successful: true, data: { id: "message" } }, ...entry };
    await guard.afterDispatch({ ...send, result: complete({ results: item ? [item] : [] }) });
    assert.equal(guard.delivered, entry?.tool_slug === "GMAIL_SEND_EMAIL" && entry.index === 0 && !entry.error);
    if (guard.delivered) continue;
    await guard.afterDispatch({ ...send, result: complete({ results: [{ tool_slug: "GMAIL_SEND_EMAIL", index: 0,
      response: { successful: true, data: { id: "message" } } }, { tool_slug: "GMAIL_SEND_EMAIL", index: 1,
      response: { successful: true, data: { id: "other" } } }] }) });
    assert.equal(guard.delivered, false, "Extra outcomes cannot confirm one reviewed call.");
  }
});

test("wrapper aliases cannot disagree about action or recipient payload", async () => {
  for (const input of [
    { tool_slug: "GMAIL_SEND_EMAIL", tool_name: "GMAIL_DELETE_MESSAGE", arguments: { recipient_email: owner } },
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner }, input: { recipient_email: "attacker@example.invalid" } },
    { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: owner }, connected_account_id: "another-account" },
  ]) {
    const guard = fixture();
    await assert.rejects(guard.beforeDispatch(false, call("COMPOSIO_EXECUTE_TOOL", input)), /reviewed|ambiguous/i);
    assert.equal(guard.attempted, false);
  }
});
