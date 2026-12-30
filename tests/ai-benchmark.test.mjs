import assert from "node:assert/strict";
import test from "node:test";
import { measure, settings } from "../scripts/benchmark-ai.mjs";

test("benchmark has a fixed offline scope and bounded concurrency", async () => {
  for (const args of [["--live"],["--count=201"],["--concurrency=0"],["--concurrency=9"],["--count=2.5"]]) {
    assert.throws(() => settings(args));
  }
  let active = 0, peak = 0;
  const report = await measure({count:7, concurrency:2}, async i => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve,2));
    active--;
    if (i === 3) throw new Error("sensitive");
  });
  assert.equal(peak, 2);
  assert.equal(report.count, 7);
  assert.equal(report.failures, 1);
  assert.ok(report.p95_ms >= report.p50_ms);
  assert.doesNotMatch(JSON.stringify(report), /sensitive/);
});
