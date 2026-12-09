import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { loadAgentForRename, renameAgent, removeAgent } = loadModule("lib/agent-management-client.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const saved = { id: 1, agentId, name: "Attendance assistant", description: "Fetch attendance and send the report.",
  agentImage: "https://api.dicebear.com/10.x/gaze/svg?tags=animation&seed=attendance", createdAt: "2026-12-09T00:00:00.000Z", userEmail: "owner@example.test", version: "12" };

test("rename checks the saved profile and changes only the name with its version fence", async () => {
  const requests = [];
  const fetcher = async (url, init = {}) => {
    requests.push({ url, init });
    return Response.json(init.method === "PUT" ? { agent: { ...saved, name: "GLA attendance", version: "13" } } : saved);
  };
  const baseline = await loadAgentForRename(agentId, undefined, fetcher);
  const updated = await renameAgent(baseline, "  GLA attendance  ", undefined, fetcher);
  assert.equal(updated.name, "GLA attendance");
  assert.equal(requests[0].url, `/api/agent?agentId=${agentId}`);
  assert.equal(requests[0].init.cache, "no-store");
  assert.deepEqual(JSON.parse(requests[1].init.body), { agentId, name: "GLA attendance", description: saved.description,
    agentImage: saved.agentImage, expectedVersion: "12", expected: { name: saved.name, description: saved.description, agentImage: saved.agentImage } });
});

test("invalid names and IDs never reach the API", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; throw new Error("Unexpected fetch"); };
  for (const name of ["", "   ", "x".repeat(81)]) await assert.rejects(renameAgent(saved, name, undefined, fetcher), /1 and 80/);
  await assert.rejects(removeAgent("invalid", undefined, fetcher), /valid agent/);
  assert.equal(calls, 0);
});

test("rename preserves the draft on stale saves and refuses malformed or mismatched API profiles", async () => {
  await assert.rejects(renameAgent(saved, "New name", undefined, async () => Response.json({ error: "This agent changed in another session. Reload its saved details before saving again." }, { status: 409 })), /changed in another session/);
  await assert.rejects(loadAgentForRename(agentId, undefined, async () => Response.json({ ...saved, agentId: "22222222-2222-4222-8222-222222222222" })), /load.*saved details/i);
});

test("delete uses the owner API and accepts only the confirmed exact identity", async () => {
  const requests = [];
  await removeAgent(agentId, undefined, async (url, init) => {
    requests.push({ url, init }); return Response.json({ deleted: true, agentId });
  });
  assert.equal(requests[0].url, "/api/agent");
  assert.equal(requests[0].init.method, "DELETE");
  assert.deepEqual(JSON.parse(requests[0].init.body), { agentId });
  await assert.rejects(removeAgent(agentId, undefined, async () => Response.json({ deleted: true, agentId: "another" })), /confirm.*deletion/i);
  await assert.rejects(removeAgent(agentId, undefined, async () => Response.json({ error: "Stop this browser task before deleting the agent." }, { status: 409 })), /Stop this browser task/);
});
