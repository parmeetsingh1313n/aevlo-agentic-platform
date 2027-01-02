# AI engineering progress - 2 January 2027

[Roadmap](./ROADMAP.md) milestones 01-07 and 09-13 are implemented locally. Milestone 08 has a reproducible offline baseline. Milestones 14-16 and 19-21 now cover read-only knowledge review and local release checks. Milestones 22-23 are offline experiments. Milestone 24 includes local benchmarks and deployment tooling. MCP milestones 17-18 are deferred by request. See the [release guide](./RELEASE.md) for deployment and recovery.

## APIXU provider change

The web app, routine worker and Python service use the APIXU Responses API with `gpt-6.2-sol`. Local checks with synthetic inputs verified chat, routing, browser planning, routine completion, monitor evaluation and knowledge answers. Document answers use a strict JSON schema for citation indices and quotes. Exact source checks still run after generation. Local MiniLM and optional hosted embeddings keep their existing configuration.

## Workflow checkpoint

The configured database also received the scoped routine checkpoint and website monitor migrations. A metadata comparison covered all 24 exported Drizzle tables, their required columns, types, nullability, declared index names and validated foreign key names. No mismatches were found in that comparison. The two optional vector stores were verified separately.

The configured PostgreSQL database now has the reviewed base, workflow, OpenAI vector and local MiniLM vector tables. The migration-chain regression was fixed and verified in a transactionally rolled-back namespace. No application data was seeded. The current chat handler searches documents during conversational turns. A direct `/docs` question restricts answers to the selected agent's sources. The PDF integration fixture checks real MiniLM vectors, PGlite retrieval, main-chat quotes and deletion using a synthetic answer provider.

- FastAPI runs a compiled LangGraph with validation, authorized evidence, optional review, inference and citation verification. PostgreSQL holds the approval checkpoint. A single revision claim authorizes inference. Only the app can check current ownership, agent configuration and source records. Browser login and connected-account actions remain in the existing app flows. Reconnect rejects changes to the reviewed conversation, required tools or timezone.
- The knowledge dialog supports approve, cancel and reopen using the original question. Approval expires in ten minutes. Status checks distinguish running, failed, cancelled, completed and uncertain outcomes. A lost claim older than 90 seconds is marked uncertain on inspection. No automatic replay occurs.
- The knowledge policy checks credential patterns, sensitive URLs, instruction overrides and quotes. The authenticated metrics endpoint exposes content-free latency, model, retry, token and optional cost information for up to 256 requests per process. Policy checks are heuristics and do not replace authorization.
- The migration journal contains 21 entries through `0020_private_logins`. With the new schema installed, enable `KNOWLEDGE_WORKFLOW_REVIEW=1` in web to use approval. Default answering is unchanged. The workflow flag does not enable embeddings.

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
- Local search uses multilingual MiniLM at 384 dimensions on CPU. Run `npm run ai:models` after setup. The dev launcher detects the model. For separate processes set `KNOWLEDGE_LOCAL_SEARCH=1` on web and Python after installing both vector tables. Local embeddings were verified with both external API keys unset.
- Optional OpenAI `text-embedding-3-small` runs at 512 dimensions. `KNOWLEDGE_VECTOR_SEARCH=1` takes precedence and requires `KNOWLEDGE_EMBEDDING_KEY` on Python. This sends document chunks and questions to OpenAI and can incur charges. With both flags off only lexical matching is used. Answer generation still sends the question and retrieved passages to the configured model.

## Local setup

Use Node 22.22.3 or later, Python 3.12 or 3.13 and `uv`.

```sh
npm run ai:setup
npm run dev
```

Leave `AEVLO_AI_TOKEN` empty for automatic local startup. Next.js starts a private loopback Python process and creates a temporary shared token. For separate web, worker and Python processes, configure `AI_SERVICE_URL` and the same random `AEVLO_AI_TOKEN` of at least 32 characters for the callers and service. Set `APIXU_API_KEY` on web, worker and Python for `gpt-6.2-sol` at `https://apixu.online/v1/responses`. This includes assessment, monitor evaluation and document answers. Set `KNOWLEDGE_EMBEDDING_KEY` only on the Python service when vector search is intentionally enabled.

For an existing database, the scoped commands are:

```sh
npm run db:migrate:knowledge
npm run db:migrate:knowledge-vectors
npm run db:migrate:knowledge-workflows
```

The vectors command verifies or installs the knowledge tables and both isolated vector stores. It requires pgvector and sufficient extension-install privileges. These scoped installers do not update Drizzle's general migration ledger.

## Verification

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run ai:test -- -W error` | 123 passed including local multilingual ranking, OCR and strict citation checks |
| APIXU live checks on synthetic data | Chat, a read-only tool follow-up, text and screenshot planning, scheduled completion, task routing, monitor evaluation, cited answers and abstention passed |
| `npm run ai:lint` | Passed |
| `npm run ai:smoke` | Passed for Python ingestion, Unicode normalization, duplicate hashing, invalid PDF rejection, TypeScript-to-FastAPI routing, all five monitor rules and silent baselines using a synthetic Responses transport |
| `node --test --test-concurrency=3 tests/*.test.mjs` | 1,746 passed, 31 skipped, 0 failures |
| Desktop/mobile workspace and worker startup rerun | 10 passed including review UI, signed standard and compact modes |
| Workflow integration | PGlite and loopback FastAPI passed restart, race, ownership, damage, cancellation, expiry, stalled claim and changed-source checks |
| `npm run ai:quality` | Synthetic contract baseline matched, offline memory and two-role experiments passed, 6 review runs dispatched exactly once each |
| `npm run ai:benchmark` | 120 timed operations, 4 concurrent callers, 0 failures |
| `npm run lint` | 0 errors. Four existing warnings in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` |
| `npm run build -- --webpack` | Passed with Next.js 16.4.6 |

The full Node suite used bounded concurrency to reduce browser fixture contention. Python tests and the smoke suite use synthetic provider transports. The vector schema and retrieval test uses isolated PGlite.

## Evaluation baseline

Run `npm run ai:eval` for the offline HTTP-contract baseline. The current run covers 120 cases with a constant synthetic provider. Routing intent and route accuracy are 52/110 (47.27%), tool selection is 90/110 (81.82%), passive conversation handling is 52/52 (100%), and monitor outcomes are 5/10 (50%). The 110 routing cases include English, Hindi and Hinglish requests, and ten monitor cases cover both outcomes for the five supported rules. The mismatch list is intentionally reported by the command, so this is a regression baseline rather than a live quality claim.

## Offline experiments and release limits

The concept encoder found 12 of 12 labelled relevant memories. Lexical matching found 3 of 12. Both correctly abstained on one unrelated query and excluded foreign, deleted, pending and stale fixtures. Estimated context grew from 21 to 76 tokens. The encoder uses a small hand-written vocabulary. Production memory selection remains unchanged. All four synthetic researcher and veto-only reviewer scenarios passed with at most two model requests.

| Local phase, 20 samples each | p50 ms | p95 ms |
| --- | ---: | ---: |
| Ingestion | 15.63 | 56.20 |
| Synthetic embedding batch of 16 | 278.11 | 2695.63 |
| Retrieval and owner isolation | 20.59 | 23.65 |
| No-evidence handler | 10.14 | 16.42 |
| Read-only graph | 66.82 | 234.00 |
| Handler review, reopen, approve and duplicate checks | 337.90 | 405.86 |

These measurements include cold requests and use local PGlite, the Next.js handler in process and a synthetic loopback Python service. Docker was unavailable locally. The CI workflow and container image still need runner verification. Live model quality, hosted deployment, connected accounts and production acceptance remain open.
