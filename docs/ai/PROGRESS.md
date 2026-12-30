# AI engineering progress - 30 December 2026

[Roadmap](./ROADMAP.md) milestones 01-07 and 09-13 are implemented locally. Milestone 08 has a reproducible offline evaluation baseline. Milestones 14-24 remain future work. Live model quality, configured-database rollout and deployment acceptance remain unverified.

## Current architecture

- FastAPI owns task assessment at `POST /v1/assessments`, website-monitor AI evaluation at `POST /v1/monitor/evaluate`, bounded knowledge parsing, read-only knowledge answers and opt-in embeddings.
- Next.js owns sessions, authorization, agent ownership, chat execution, memory selection, tool allowlists, browser work, notification delivery and knowledge persistence. Python receives only the narrow requests needed for its processing and cannot dispatch application tools.
- The original TypeScript model calls for task assessment and monitor evaluation were removed after the Python replacements and their callers were tested.
- Knowledge storage is in PostgreSQL tables `agentKnowledgeDocuments` and `agentKnowledgeChunks`, introduced by Drizzle migration `0018_agent_knowledge.sql`. Vector storage is a separate, opt-in migration.

## Agent Knowledge Base

- The authenticated `GET`, `POST`, `PATCH` and `DELETE /api/agent/knowledge` handlers provide listing/search, upload, cited read-only answers and exact document deletion. Access is checked against the signed-in owner and selected agent.
- Upload accepts text, Markdown and PDF. Python normalizes UTF-8 text, bounds file size, document length and PDF pages, rejects unsupported or mismatched content, creates deterministic chunk hashes, and preserves source offsets and PDF page numbers.
- PostgreSQL ingestion is owner-scoped and idempotent by normalized content hash. Retrieval combines lexical ranking with optional vector similarity, and citation spans are checked against retrieved source text and current document state. The answer endpoint has no tool access.
- `npm run db:migrate:knowledge-vectors` runs the knowledge-table installer and a separate hash-verified vector installer in one transaction. It verifies the reviewed SQL, required base tables, `vector(512)` dimensions, primary key and chunk-delete/update cascades. Repeat runs are verified and idempotent. The PGlite integration test covers install, repeat install, invalid migration hash, schema drift, retrieval, owner isolation and deletion cascade.
- The vector model is OpenAI `text-embedding-3-small` at 512 dimensions. `KNOWLEDGE_VECTOR_SEARCH=1` enables calls; the default is off. The Python service must have `KNOWLEDGE_EMBEDDING_KEY`. Enabling it sends document chunks and question text to OpenAI and may incur provider cost. Without the flag, no embeddings are generated and lexical search remains available.

## Local setup

Use Node 22.22.3 or later, Python 3.12 or 3.13 and `uv`.

```sh
npm run ai:setup
npm run dev
```

Leave `AEVLO_AI_TOKEN` empty for automatic local startup. Next.js starts a private loopback Python process and creates a temporary shared token. For separate web, worker and Python processes, configure `AI_SERVICE_URL` and the same random `AEVLO_AI_TOKEN` of at least 32 characters for the callers and service. Configure `OMNI_API_KEY` for model-backed assessment and monitor evaluation. Set `KNOWLEDGE_EMBEDDING_KEY` only on the Python service when vector search is intentionally enabled.

For an existing database, the scoped commands are:

```sh
npm run db:migrate:knowledge
npm run db:migrate:knowledge-vectors
```

The vectors command also verifies/installs the knowledge tables. It requires a PostgreSQL installation that provides the pgvector extension and sufficient extension-install privileges. These scoped installers do not update Drizzle's general migration ledger. Database migration commands were not run against the configured user database during this checkpoint.

## Verification

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run ai:test -- -W error` | 92 passed |
| `npm run ai:lint` | Passed |
| `npm run ai:smoke` | Passed for Python ingestion, Unicode normalization, duplicate hashing, invalid PDF rejection, TypeScript-to-FastAPI routing, all five monitor rules and silent baselines using a synthetic Responses transport |
| `node --test --test-concurrency=4 tests/*.test.mjs` | 1,704 passed, 31 optional skips, 0 failures |
| Knowledge/migration focused Node tests | 14 passed, including the PGlite vector installer integration path |
| `npm run lint` | 0 errors. Four existing warnings in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` |
| `npm run build -- --webpack` | Passed with Next.js 16.4.6 |

The full Node suite used bounded concurrency to reduce browser fixture contention. Python tests and the smoke suite use synthetic provider transports. The vector schema and retrieval test uses isolated PGlite. No live provider call, configured-database migration, cloud deployment or production acceptance was performed.

## Evaluation baseline

Run `npm run ai:eval` for the offline HTTP-contract baseline. The current run covers 120 cases with a constant synthetic provider. Routing intent and route accuracy are 52/110 (47.27%), tool selection is 90/110 (81.82%), passive conversation handling is 52/52 (100%), and monitor outcomes are 5/10 (50%). The 110 routing cases include English, Hindi and Hinglish requests, and ten monitor cases cover both outcomes for the five supported rules. The mismatch list is intentionally reported by the command, so this is a regression baseline rather than a live quality claim.

## Next implementation checkpoints

1. Add a narrow LangGraph workflow foundation for deterministic, read-only steps. Keep authorization, persistence and external actions in TypeScript.
2. Add durable workflow checkpoints with owner-scoped state, bounded payloads, cancellation and resume tests. Reuse existing PostgreSQL ownership and checkpoint patterns rather than introducing a second source of execution authority.
3. Add explicit human-interrupt and resume contracts before wiring any graph to connected tools or browser actions.
4. Build the custom MCP server and client behind the existing authorization boundary, then add advanced guardrails, observability and benchmarked deployment work.
