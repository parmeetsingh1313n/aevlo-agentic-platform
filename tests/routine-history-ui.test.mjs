import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const run = { runId: "11111111-1111-4111-8111-111111111111", routineId: "22222222-2222-4222-8222-222222222222",
  agentId: "33333333-3333-4333-8333-333333333333", name: "Daily note", status: "uncertain", trigger: "scheduled",
  scheduledFor: "2030-01-07T09:00:00.000Z", createdAt: "2030-01-07T09:00:00.000Z", startedAt: "2030-01-07T09:00:00.000Z",
  finishedAt: "2030-01-07T09:00:05.000Z", response: "Browser receipt confirmed.", error: "Delivery acknowledgement was lost.", code: null };
const render = value => {
  const { RoutineHistoryList } = loadModule("components/custom/agent-space/history-tab.tsx");
  return renderToStaticMarkup(React.createElement(RoutineHistoryList, { runs: [value] }));
};

test("history disclosure distinguishes confirmed browser results from uncertain delivery", () => {
  const html = render({ ...run, details: { version: 1, steps: [{ name: "Browser task", phase: "browser", status: "succeeded" },
    { name: "SLACK_SEND_MESSAGE", phase: "tool", status: "uncertain" }], evidence: [{ url: "https://example.com/receipt", detail: "Receipt 123 is visible." }],
    usage: { requests: 2, inputTokens: 20, outputTokens: 10, totalTokens: 30, coverage: "integration-model" },
    recovery: { status: "interrupted", reason: "The worker stopped after browser completion." }, omittedSteps: 2 } });
  assert.match(html, /Step results/);
  assert.match(html, /Browser task/);
  assert.match(html, /SLACK SEND MESSAGE/);
  assert.match(html, /Completed/);
  assert.match(html, /Outcome unconfirmed/);
  assert.match(html, /href="https:\/\/example.com\/receipt"/);
  assert.match(html, /Source descriptions/);
  assert.match(html, /Receipt 123 is visible/);
  assert.match(html, /Integration model usage/);
  assert.match(html, /30/);
  assert.match(html, /Recovery/);
  assert.match(html, /worker stopped after browser completion/);
  assert.match(html, /2 additional step results/);
  assert.doesNotMatch(html, /<button/);
});

test("legacy history keeps its result without implying zero model usage", () => {
  const html = render(run);
  assert.match(html, /Browser receipt confirmed/);
  assert.match(html, /View execution details/);
  assert.doesNotMatch(html, /Integration model usage|0 tokens|Step results|Source descriptions/);
});
