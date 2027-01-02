import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { getAgentApiKey, getAgentModelConfig } = loadModule("lib/agent-model-config.ts");
const names = ["AGENT_PROVIDER", "AGENT_MODEL_API", "APIXU_API_KEY", "OMNI_API_KEY", "AGENT_MODEL", "AGENT_BASE_URL", "AGENT_API_KEY", "NEW_API_KEY"];

function withConfig(values, check) {
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
    check();
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test("server configuration targets only APIXU Responses with gpt-6.2-sol", () => {
  for (const values of [{}, { AGENT_MODEL_API: " responses " }, {
    AGENT_PROVIDER: "legacy", AGENT_MODEL: "other-model", AGENT_BASE_URL: "https://legacy.example/v1",
  }]) {
    withConfig(values, () => assert.deepEqual({ ...getAgentModelConfig() }, {
      model: "gpt-6.2-sol", baseURL: "https://apixu.online/v1", api: "responses",
    }));
  }
});

test("only the exact APIXU endpoint can receive the trimmed server key", () => {
  withConfig({ APIXU_API_KEY: " fixture-apixu-key ", AGENT_API_KEY: "legacy" }, () => {
    const config = getAgentModelConfig();
    assert.equal(getAgentApiKey(config), "fixture-apixu-key");
    assert.doesNotMatch(JSON.stringify(config), /fixture-apixu-key|legacy/);
    for (const baseURL of ["https://other.example/v1", "https://apixu.online.example/v1", "http://apixu.online/v1"]) {
      assert.equal(getAgentApiKey({ ...config, baseURL }), undefined);
    }
  });
  for (const key of [undefined, "", " "]) {
    withConfig({ APIXU_API_KEY: key, OMNI_API_KEY: "legacy", AGENT_API_KEY: "legacy", NEW_API_KEY: "legacy" }, () => {
      assert.equal(getAgentApiKey(getAgentModelConfig()), undefined);
    });
  }
});

test("configuration rejects any non-Responses API mode", () => {
  for (const api of ["chat", "chat_completions", "auto", "response"]) {
    withConfig({ AGENT_MODEL_API: api }, () => assert.throws(() => getAgentModelConfig(), /AGENT_MODEL_API/));
  }
});
