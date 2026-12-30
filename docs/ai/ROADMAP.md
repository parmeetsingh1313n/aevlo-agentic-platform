# Aevlo AI Engineering Roadmap

> **Implementation update - 30 December 2026**  Read-only knowledge workflows and approvals are available behind a feature flag. MCP work is deferred. Offline evaluations, experiments, deployment checks and remaining release gates are documented in [PROGRESS.md](./PROGRESS.md) and the [release guide](./RELEASE.md).

This roadmap evolves the existing Aevlo platform. Next.js and TypeScript remain the application, authorization and external-action boundary. Python and FastAPI handle selected AI processing and document work. A migration is complete only when the Python path has caller coverage, the old duplicate path is removed where safe, and TypeScript, Python, smoke, browser and build checks pass.

## Architecture principles

- Keep authentication, tenant ownership, database writes, tool permissions, browser sessions, connected-account access, notifications and irreversible actions in TypeScript.
- Keep model-facing classification, monitor evaluation, bounded parsing, embeddings and evaluation harnesses in Python when the Python path is verified.
- Treat model output as untrusted input. Validate with Pydantic or Zod, enforce ownership again at every boundary, and fail closed on malformed or stale state.
- Keep read-only retrieval separate from tool execution. A knowledge answer may quote only text returned by the server and must survive a current-document check.
- Use one durable source of execution authority. New workflow state must reuse existing owner-scoped PostgreSQL checkpoints rather than creating a parallel unverified command store.
- Prefer additive, hash-verified migrations. Never rewrite active history or repair an incompatible production table automatically.

## Milestone status

| Milestone | Scope | Status |
| --- | --- | --- |
| 01 | Python development environment | Complete |
| 02 | FastAPI service foundation and health contract | Complete |
| 03 | Authenticated Next.js to Python communication | Complete |
| 04 | Python provider integration with bounded errors and timeouts | Complete |
| 05 | Website Monitor AI evaluation migration | Complete |
| 06 | Pydantic structured contracts and fail-closed validation | Complete |
| 07 | Python task assessment and router integration | Complete |
| 08 | Offline evaluation dataset and baseline | Complete |
| 09 | TypeScript task-router callers using FastAPI | Complete |
| 10 | Agent-scoped Knowledge Base storage and APIs | Complete |
| 11 | Bounded TXT, Markdown and PDF ingestion | Complete |
| 12 | Embeddings and optional pgvector storage | Local MiniLM tested. Both 384 and 512 dimensional vector stores installed |
| 13 | Hybrid retrieval and citation-checked read-only answers | Integrated into main chat and Knowledge dialog. Live answers remain unverified |
| 14 | LangGraph workflow foundation | Local read-only knowledge graph, opt-in |
| 15 | Durable graph checkpoints and resume | PostgreSQL review boundary, isolated tests |
| 16 | Human approval and recovery interrupts | Knowledge review and reconnect checks implemented. Browser/login remain app-owned |
| 17 | Custom Aevlo MCP server | Deferred by request |
| 18 | MCP client integration | Deferred with server |
| 19 | Advanced guardrails and policy receipts | Knowledge policy and citations implemented. App retains action authorization |
| 20 | AI observability for latency, cost and failures | Process-local request metrics and database workflow states |
| 21 | Automated evaluation pipeline and release gates | Synthetic gates implemented. Live scoring pending |
| 22 | Semantic memory experiments | Offline concept comparison only |
| 23 | Multi-agent experiments | Two bounded roles tested offline |
| 24 | Deployment, benchmarks and interview documentation | Local benchmark, Dockerfile, CI and release guide added. Production acceptance open |

## Completed foundation

### 01-09 Python service and migrated decisions

The local service runs with `uv`, FastAPI and Pydantic. A private loopback service starts automatically during development when `AEVLO_AI_TOKEN` is empty. Separate processes use a random shared token and an explicit `AI_SERVICE_URL`. Assessment and monitor evaluation use the FastAPI contracts. TypeScript no longer maintains duplicate model prompts or provider selection for those decisions. Synthetic transports cover English, Hindi and Hinglish routing, browser selection, continuation, all five monitor rules, provider failures and silent baselines.

The service never receives browser credentials, target URLs, notification settings or connected-tool authority. It receives the minimum normalized request needed for the selected AI decision. Provider failures have bounded timeouts, sanitized responses and no leaked upstream body.

### 10-13 Knowledge Base, ingestion, retrieval and citations

The Knowledge Base is owner and agent scoped. Documents and chunks use composite ownership cascades. Uploads accept TXT, Markdown and PDF with UTF-8 normalization, size and page limits, MIME and content checks, deterministic hashes, bounded overlap, source offsets and PDF page metadata. Duplicate normalized documents return the existing receipt. Invalid input produces a safe failure receipt and never stores private parser output.

The authenticated API supports listing, lexical search, upload, read-only question answering and exact deletion. The answer service has no external tools. It validates every returned quote against the server-owned chunk text and checks that cited documents still exist and are ready before returning the answer.

The vector installer is separate from Drizzle's base knowledge migration. `npm run db:migrate:knowledge-vectors` verifies a reviewed SQL hash, requires the knowledge tables, installs pgvector and the `vector(512)` column, checks the primary key and update/delete cascades, and is idempotent. A PGlite test covers first install, repeat install, altered SQL, dimension drift, vector retrieval, owner isolation and cascading deletion. Vector search is disabled by default. When intentionally enabled with `KNOWLEDGE_VECTOR_SEARCH=1`, chunks and questions use OpenAI `text-embedding-3-small` at 512 dimensions through the dedicated `KNOWLEDGE_EMBEDDING_KEY`. This has privacy and cost implications.

Main chat can now retrieve evidence automatically or restrict a question to the agent's uploaded files using `/docs`. The developer launcher detects a downloaded MiniLM model and supports multilingual embeddings on CPU. Scanned PDF pages can use local Tesseract. For tested settings and limits see the [release guide](./RELEASE.md).

## Milestone requirements

The sections below retain the acceptance criteria, including future work. The table above tracks implemented scope.

### 14. LangGraph workflow foundation

Add a small Python package that models a read-only workflow with explicit state, nodes, typed transitions and terminal outcomes. The first graph should classify a request, load already-authorized context, retrieve knowledge and produce a citation-checked answer. It must not dispatch browser or connected-tool actions. Define a narrow adapter from the existing FastAPI contracts and keep the current path as the fallback until parity tests pass.

Acceptance requires deterministic state serialization, bounded input and output, cancellation propagation, no tool access from the graph, owner identity passed as opaque server context, and parity tests against the current read-only answer path. Add a feature flag so the graph can be enabled for synthetic evaluations before local default rollout.

### 15. Durable graph checkpoints and resume

Persist only validated, owner-scoped workflow state. Checkpoints need a run identity, graph version, node, status, bounded state payload, timestamps and a compare-and-swap revision. Secrets, credentials, raw provider bodies and executable replay arguments must never enter the checkpoint. Resume must verify ownership, current agent version, cancellation and prior external receipts before continuing.

Use isolated migration tests and crash simulations for every commit boundary. A duplicate resume must replay the stored result or return a safe conflict. A missing or damaged checkpoint must stop the workflow without deleting valid history.

### 16. Human approval and recovery

Add explicit interrupt and resume envelopes for approval, missing account access and login handoff. The approval record must state the exact reviewed scope, target, action summary, expiry and owner. A changed draft, changed tool selection, stale browser identity or expired approval invalidates it. Resume must not repeat a completed external action and must show the user whether the prior outcome is confirmed, failed or uncertain.

### 17-18. MCP server and client

Expose only authenticated, read-only Aevlo capabilities first, such as knowledge search, workflow status and monitor summaries. Every MCP tool needs a server-owned schema, owner and agent checks, bounded arguments, audit identity and a safe error envelope. Do not expose arbitrary SQL, browser control or connected-account tokens.

Add a client adapter only after the server contract has contract tests, malformed-input tests, cancellation tests and cross-agent isolation tests. The client must use the same tool allowlist and current server readiness used by ordinary chat.

### 19. Advanced guardrails

Centralize policy checks for prompt injection boundaries, sensitive data, tool scope, action confirmation, document trust and output citations. Add policy receipts to explain which rule allowed or blocked a step. Guardrails must not become a second source of ownership or silently broaden permissions. Add adversarial fixtures for forged metadata, stale approvals, cross-agent IDs, secret-bearing URLs, malformed tool envelopes and untrusted document instructions.

### 20. Observability

Record structured, privacy-aware spans for request identity, workflow version, model, latency, token usage when supplied, retries, validation failures, checkpoint transitions and final outcome. Redact secrets and document contents by default. Keep retention bounded and allow local development without an external observability vendor. A trace must never authorize an action.

### 21. Evaluation pipeline

Turn the current offline routing and monitor cases into versioned datasets with deterministic fixtures. Add retrieval metrics for hit rate, citation validity, source survival, owner isolation and unsupported-answer rate. Add workflow metrics for completion, interruption recovery, duplicate-action prevention, latency and estimated cost. Run the suite in CI with a synthetic provider and mark live-provider acceptance as a separate release gate.

### 22-23. Semantic memory and multi-agent experiments

Compare lexical and embedding memory on a labelled, owner-isolated dataset before changing default memory behavior. Measure useful recall, stale-memory rate, token cost and deletion correctness. Multi-agent experiments come later and must define explicit roles, bounded messages, shared-state ownership and termination limits. No sub-agent may gain permissions that the parent request did not have.

### 24. Deployment and documentation

Benchmark the Python service, Next.js routes, database queries, embedding batches and workflow recovery under bounded concurrency. Document environment variables, migration order, rollback boundaries, retention, provider cost and failure modes. Verify container health and signed worker startup in an isolated environment. Production database migrations, live provider quality, hosted registration, real connected-service delivery and live browser acceptance require separate release checks.

## Working commands

```sh
npm run ai:setup
npm run ai:test -- -W error
npm run ai:lint
npm run ai:smoke
npm run ai:quality
npm run ai:experiments
npm run ai:benchmark
npm run typecheck
npm run lint
npm run build -- --webpack
node --test --test-concurrency=4 tests/*.test.mjs
npm run db:migrate:knowledge
npm run db:migrate:knowledge-vectors
npm run db:migrate:knowledge-workflows
```

Do not run the database commands against a configured user database without an explicit release decision. The local checkpoint uses isolated PGlite and synthetic providers.
