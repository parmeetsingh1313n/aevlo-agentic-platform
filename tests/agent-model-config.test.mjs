import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { getAgentModelConfig } = loadModule("lib/agent-model-config.ts");
const names = ["AGENT_MODEL", "AGENT_BASE_URL", "AGENT_MODEL_API"];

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

test("server configuration defaults to FreeGG Responses with gpt-6.1-sol", () => {
  withConfig({}, () => assert.deepEqual({ ...getAgentModelConfig() }, {
    model: "gpt-6.1-sol", baseURL: "https://freegg.app/v1", api: "responses",
  }));
  withConfig({ AGENT_MODEL: " ", AGENT_BASE_URL: " ", AGENT_MODEL_API: " " }, () => {
    assert.equal(getAgentModelConfig().model, "gpt-6.1-sol");
    assert.equal(getAgentModelConfig().api, "responses");
  });
});

test("configuration normalizes a copied Responses endpoint or a trailing base URL slash", () => {
  for (const endpoint of ["https://freegg.app/v1/responses", "https://freegg.app/v1/responses/", "https://freegg.app/v1/"]) {
    withConfig({ AGENT_BASE_URL: ` ${endpoint} ` }, () => {
      assert.equal(getAgentModelConfig().baseURL, "https://freegg.app/v1");
    });
  }
});

test("legacy Chat Completions requires an explicit API override and honors model/base URL", () => {
  withConfig({ AGENT_MODEL: " legacy-model ", AGENT_BASE_URL: "https://legacy.example/v1/chat/completions/", AGENT_MODEL_API: " chat_completions " }, () => {
    assert.deepEqual({ ...getAgentModelConfig() }, {
      model: "legacy-model", baseURL: "https://legacy.example/v1", api: "chat_completions",
    });
  });
});

test("configuration rejects unsupported protocols, credentials, URL parameters and unknown API modes", () => {
  for (const baseURL of ["file:///tmp/provider", "ftp://provider.example/v1", "https://user:secret@provider.example/v1", "https://provider.example/v1?key=secret", "https://provider.example/v1#secret", "not a URL"]) {
    withConfig({ AGENT_BASE_URL: baseURL }, () => assert.throws(() => getAgentModelConfig()));
  }
  for (const api of ["chat", "response", "auto"]) {
    withConfig({ AGENT_MODEL_API: api }, () => assert.throws(() => getAgentModelConfig(), /AGENT_MODEL_API/));
  }
});
