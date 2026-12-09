import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("the outer starter deadline settles at thirty seconds even when a transport ignores cancellation", async t => {
  // Load after enabling the clock so the VM's bound timer is controlled too.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { createAgentStarterGenerator } = loadModule("lib/agent-starter-generation.ts");
  const { DEFAULT_AGENT_STARTERS } = loadModule("lib/agent-starters.ts");
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  let transportSignal;
  const generate = createAgentStarterGenerator({
    getApiKey: () => "private-fixture-key",
    getModelConfig: () => ({ model: "starter-fixture", baseURL: "https://starter.example.test/v1", api: "responses" }),
    fetch: async (_input, init) => new Promise(() => {
      transportSignal = init.signal;
      ready();
    }),
  });
  const pending = generate({ name: "Attendance", description: "Report course attendance." }, new AbortController().signal);
  await started;
  t.mock.timers.tick(29_999);
  assert.equal(transportSignal.aborted, false);
  t.mock.timers.tick(2);
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)),
    { starters: JSON.parse(JSON.stringify(DEFAULT_AGENT_STARTERS)), source: "fallback" });
  assert.equal(transportSignal.aborted, true);
});
