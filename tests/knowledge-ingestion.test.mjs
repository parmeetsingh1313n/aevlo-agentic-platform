import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createKnowledgeParser } = loadModule("lib/knowledge-parser.ts");
const { knowledgeTitle, knowledgeMetadata } = loadModule("lib/knowledge-ingestion.ts");
const content = "Study notes";
const contentHash = createHash("sha256").update(content).digest("hex");
const chunk = { content, contentHash, tokenEstimate: 3, metadata: { startChar: 0, endChar: 11 } };
const doc = { sourceType: "text", pageCount: null, contentHash, chunks: [chunk] };

function parse(reply) {
  const parser = createKnowledgeParser({ url: "http://127.0.0.1", token: "x".repeat(32),
    fetch: async () => Response.json(reply) });
  return parser({ filename: "guide.txt", mediaType: "text/plain", data: Buffer.from(content).toString("base64") },
    new AbortController().signal);
}

test("document validation rejects malformed titles, metadata, hashes, spans and unexpected fields", async () => {
  assert.equal(knowledgeTitle(" Product handbook "), "Product handbook");
  assert.throws(() => knowledgeTitle("  "));
  assert.throws(() => knowledgeMetadata({ language: "invalid space" }));
  assert.deepEqual(structuredClone(await parse(doc)), doc);
  for (const invalid of [{ ...doc, chunks: [] }, { ...doc, sourceType: "pdf" }, { ...doc, secret: "bad" },
    { ...doc, chunks: [chunk, chunk] }, { ...doc, chunks: [{ ...chunk, content: "Study other" }] },
    { ...doc, chunks: [{ ...chunk, metadata: { startChar: 0, endChar: 99 } }] }]) {
    await assert.rejects(parse(invalid), { status: 502 });
  }
});
