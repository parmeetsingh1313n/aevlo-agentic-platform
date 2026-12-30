import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const { createMonitorAI } = loadModule("lib/website-monitor-model.ts");
const config = { watch: { type: "threshold", field: "price", operator: "lt", value: 50 },
  evaluation: { instructions: "Read the price" } };
const snapshot = { complete: true, authenticationVerified: true, records: [{ id: "a", values: { price: 30 } }],
  observedAt: "2026-01-02T00:00:00Z" };
const result = { matched: true, message: "Price fell" };
function fixture(fetch) {
  const evaluate = createMonitorAI({ service: { url: "http://127.0.0.1", token: "x".repeat(32), fetch } });
  return (baseline = snapshot, signal = new AbortController().signal) => evaluate(config, baseline, snapshot, signal);
}

test("an invalid or premature monitor match cannot trigger notifications", async () => {
  for (const invalid of [{ ...result, matched: "true" }, { ...result, message: "" }, { ...result, send: true }]) {
    await assert.rejects(fixture(async () => Response.json(invalid))(), /MONITOR_MODEL_INVALID/);
  }
  await assert.rejects(fixture(async () => Response.json(result))(null), /MONITOR_MODEL_INVALID/);
  const silent = { ...result, matched: false };
  assert.equal((await fixture(async () => Response.json(silent))(null)).matched, false);
});

test("monitor cancellation overrides a late match and the HTTP wait is bounded to 60s", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stop = new AbortController();
  await assert.rejects(fixture(async () => { stop.abort(); return Response.json(result); })(snapshot, stop.signal), { status: 499 });
  const pending = fixture(async (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }))();
  t.mock.timers.tick(60001);
  await assert.rejects(pending, { status: 504 });
});
