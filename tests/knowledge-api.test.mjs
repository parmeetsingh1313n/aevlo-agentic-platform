import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createKnowledgeHandlers } = loadModule("lib/agent-knowledge-api.ts");
const agentId = "11111111-1111-4111-8111-111111111111";
const documentId = "22222222-2222-4222-8222-222222222222";
function handlers(overrides = {}) {
  const calls = [];
  const value = createKnowledgeHandlers({
    getSession: async () => ({ user: { email: "Owner@Example.test" } }),
    owns: async () => true,
    parse: async () => ({ sourceType: "markdown", pageCount: null, chunks: [] }),
    list: async (...args) => { calls.push(["list", ...args]); return []; },
    search: async (...args) => { calls.push(["search", ...args]); return [{ chunkId: "c" }]; },
    ingest: async (...args) => { calls.push(["ingest", ...args]); return { documentId, created: true, chunks: 2 }; },
    remove: async (...args) => { calls.push(["remove", ...args]); return { documentId }; },
    answer: async (...args) => { calls.push(["answer", ...args]); return { answer: "Verified.", citations: [] }; },
    ...overrides,
  });
  return { ...value, calls };
}

test("knowledge API scopes owner and agent, supports search, and never echoes content", async () => {
  const fixture = handlers();
  const get = await fixture.GET(new Request(`http://localhost/api/agent/knowledge?agentId=${agentId}&q=attendance`));
  assert.equal(get.status, 200);
  assert.equal(fixture.calls[0][0], "search");
  assert.deepEqual(fixture.calls[0].slice(1, 3), ["owner@example.test", agentId]);
  const post = await fixture.POST(new Request("http://localhost/api/agent/knowledge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId, title: "Handbook", sourceType: "markdown", content: "Attendance policy" }) }));
  assert.equal(post.status, 201);
  assert.equal(fixture.calls[1][1], "owner@example.test");
  assert.doesNotMatch(await post.text(), /Attendance policy/);
  const deleted = await fixture.DELETE(new Request("http://localhost/api/agent/knowledge", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId, documentId }) }));
  assert.equal(deleted.status, 200);
  assert.equal(fixture.calls[2][0], "remove");
});

test("file parsing follows ownership, ignores no failures and stores only the parsed receipt", async () => {
  const upload = () => new Request(`http://localhost/api/agent/knowledge?agentId=${agentId}`, {
    method: "POST", headers: { "content-type": "application/pdf", "x-file-name": "Study%20guide.pdf" },
    body: Buffer.from("%PDF-test"),
  });
  let parsed = 0;
  const parse = async file => {
    parsed++;
    assert.equal(file.filename, "Study guide.pdf");
    assert.equal(Buffer.from(file.data, "base64").toString(), "%PDF-test");
    return { sourceType: "pdf", pageCount: 3, chunks: [] };
  };
  assert.equal((await handlers({ owns: async () => false, parse }).POST(upload())).status, 404);
  assert.equal(parsed, 0);
  const f = handlers({ parse });
  assert.equal((await f.POST(upload())).status, 201);
  assert.equal(f.calls[0][3].metadata.pageCount, 3);
  assert.equal(f.calls[0][3].data, undefined);
  const failed = handlers({ parse: async () => { throw new Error("private SQL content"); } });
  const response = await failed.POST(upload());
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /private SQL/);
  assert.equal(failed.calls.length, 0);
});

test("knowledge API rejects cross-site writes and invalid identity before storage", async () => {
  const fixture = handlers();
  const response = await fixture.POST(new Request("http://localhost/api/agent/knowledge", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: "{}" }));
  assert.equal(response.status, 403);
  assert.equal(fixture.calls.length, 0);
  const invalid = await fixture.GET(new Request("http://localhost/api/agent/knowledge?agentId=bad"));
  assert.equal(invalid.status, 400);
});

test("read-only answer searches server-owned sources and verifies source survival", async () => {
  const rows = [{ documentId, title: "Handbook", content: "Attendance is 91%.", chunkIndex: 0,
    metadata: { startChar: 24 }, score: 1 }];
  const f = handlers({
    search: async (...args) => { f.calls.push(["search", ...args]); return rows; },
    answer: async (...args) => { f.calls.push(["answer", ...args]); return { answer: "Attendance is 91%.", citations: [{ documentId, title: "Handbook",
      quote: "Attendance is 91%.", startChar: 24, endChar: 42 }] }; },
    list: async (...args) => { f.calls.push(["list", ...args]); return [{ documentId, status: "ready" }]; },
  });
  const response = await f.PATCH(new Request("http://localhost/api/agent/knowledge", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId, question: "What is the attendance?" }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls.map(([name]) => name), ["search", "answer", "list"]);
  assert.equal(f.calls[1][1], "What is the attendance?");
  assert.equal(f.calls[2][2], agentId);
  const stale = handlers({ answer: async () => ({ answer: "Verified.", citations: [{ documentId, title: "old",
    quote: "Attendance is 91%.", startChar: 0, endChar: 18 }] }), list: async () => [] });
  assert.equal((await stale.PATCH(new Request("http://localhost/api/agent/knowledge", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId, question: "?" }),
  }))).status, 409);
});
