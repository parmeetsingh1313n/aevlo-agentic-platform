# Private AI service release guide

## Ownership and review

Next.js authenticates the user, scopes retrieval to an agent and keeps exclusive control of PostgreSQL transitions and external actions. FastAPI accepts a server token, opaque owner reference and up to eight selected passages. It cannot access the database, browser, connected accounts or application tools. The graph validates a knowledge request, uses the ranked evidence in its original order, optionally pauses for approval, then answers and verifies quotes. A reference to a real quote establishes provenance. It does not prove that every claim follows from that quote.

Approval covers sending the selected question and passages to the **answer** model. Retrieval precedes the review. With vector search enabled, embedding the question or uploaded content can send data to the embedding provider before approval. Leave vector search off for a lexical-only review.

The server stores the run ID, graph version, owner/agent, revision, source IDs, hashes, status and timestamps. The scope binds the model, version, question, passages and opaque identity. A separate binding includes the agent configuration and source metadata. The browser keeps only the pending run ID in session storage. Reopening requires the original question. A changed selection or stale binding requires a new review.

| Event | PostgreSQL transition | Recovery |
| --- | --- | --- |
| Prepare | waiting_approval, revision 0 | Reopen within ten minutes. Identical prepare with the same ID returns the existing pending review. |
| Cancel | cancelled, revision 1 | No inference. Start a fresh review to ask again. |
| Approve | running, revision 1 | Exactly one claim can dispatch. Concurrent attempts receive HTTP 409. |
| Verified answer | succeeded, revision 2 | The response is delivered once. A later status check returns the outcome only. |
| Rejected output | failed, revision 2 | Review again after fixing the input or provider. |
| Lost connection, timeout or crash | uncertain, revision 2 | A status check reconciles a running claim older than 90 seconds. Never automatically retry it. |
| Expired or changed source | HTTP 409 | The old approval cannot be used. |

Scope and evidence are checked on resume and before publishing. Checkpoint cleanup runs for the owner and agent on new prepares after expiry plus one day. An inactive agent can retain expired metadata until cleanup or deletion. Agent deletion cascades. Python retains only the last 256 spans per process in memory. Restart clears them.

## Release sequence

The Python image downloads checksum-verified multilingual MiniLM weights during build, then uses ONNX on CPU. It includes Tesseract with English and Hindi. Set `KNOWLEDGE_LOCAL_SEARCH=1` on web after installing `db:migrate:knowledge-vectors` and leave `KNOWLEDGE_VECTOR_SEARCH=0` for local search. No third-party embedding key is required. The server token and APIXU inference key are separate requirements. The registry uses different tables for MiniLM (384 dimensions) and OpenAI (512). Existing chunks without a matching vector remain searchable by keyword. A model change does not automatically re-embed old files. OCR has a 75-second document budget and 10 seconds per image page. Cloud transfers for answers include selected passages. Chat history includes cited quotes.

1. Use Node 22.22.3 or later, Python 3.12 or 3.13 and uv. Run `npm ci`, `npm run ai:setup`, `npm run ai:test -- -W error`, `npm run ai:lint`, `npm run ai:smoke`, `npm run ai:quality`, `npm run ai:benchmark`, `npm run typecheck`, `npm run lint` and `npm run build -- --webpack`. Run `node --test --test-concurrency=4 tests/*.test.mjs` with the browser fixture dependencies installed.
2. Check **AI quality** on the release revision. It builds a non-root Python image and exercises private readiness and review with networking disabled. Check **Worker release checks** separately for signed worker startup, PostgreSQL and the two schedule modes. See [worker release](../worker-release.md).
3. Build with `docker build -t aevlo-ai:release services/ai`. Serve port 8042 only on a private network with a trusted HTTPS endpoint. HTTP clients are allowed only on loopback. Use a process supervisor and allow 310 seconds for graceful shutdown. Set the same random `AEVLO_AI_TOKEN` of at least 32 characters on web, worker and Python. Set `AI_SERVICE_URL` on both callers. Set `APIXU_API_KEY` on web, worker and Python for `gpt-6.2-sol` inference and leave `AGENT_MODEL_API` empty or set it to `responses`. Never put runtime credentials in the image.
4. Verify public liveness at `GET /health` and authenticated `GET /ready` with a bearer header. Readiness checks local client configuration and graph initialization. Provider reachability, quota and embedding credentials need separate acceptance. Monitor authenticated `GET /v1/metrics` for request IDs, latency, steps, status, retry counts and token usage. Configure optional USD per million tokens via `AI_INPUT_USD_PER_M`, `AI_OUTPUT_USD_PER_M`, `AI_EMBED_USD_PER_M`. Unknown amounts stay null. Partial attempts and upstream billing can differ.
5. Back up the intended database and confirm the target and migration ledger before running migrations. Fresh databases use 0000 through 0020. On an existing database already at 0019, `npm run db:migrate:private-logins` installs the routine and Steel sign-in storage from 0020. For existing databases with the agent and owner constraints, `npm run db:migrate:knowledge-workflows` verifies or installs 0018 and 0019 in one transaction. Scoped installation does not update Drizzle's general ledger. Stop on incompatible definitions. Keep `KNOWLEDGE_WORKFLOW_REVIEW=0` until schema verification succeeds. Optional `npm run db:migrate:knowledge-vectors` separately requires pgvector, `KNOWLEDGE_VECTOR_SEARCH=1` on web and `KNOWLEDGE_EMBEDDING_KEY` on Python.
6. Set `KNOWLEDGE_WORKFLOW_REVIEW=1` on a staging web instance, restart and try a synthetic document. Confirm review, cancellation, reopen after restarting Python, duplicate rejection, expiry and removal during review. Run the privacy and billing review before any live model test. With separate authorization, `npm run ai:eval -- --live --limit 10` uses paid inference on synthetic prompts. Review per-language, tool and monitor errors on the full labelled suite before release.
7. Record image revision, schema verification, staging latency/error budget, live quality results and operator acceptance. Hosted registration, browser login, provider costs and connected-service delivery require their own checks. None of the offline commands deploys or registers a service.

## Rollback

Pause knowledge traffic if approval is mandatory. Turning off `KNOWLEDGE_WORKFLOW_REVIEW` restores direct answering and disables pending review transitions. Never use that switch to bypass required approval. Drain in-flight requests, revert callers and the Python image as a compatible pair and retain additive tables. Disable vector search on web before removing embedding credentials. Leave uncertain runs for inspection and start a new review only on explicit user request.

## Interpreting measurements

`npm run ai:benchmark -- --count=20 --concurrency=4` uses PGlite, the actual route handler, loopback FastAPI and synthetic SDK transports. It accepts 1 to 200 samples per phase and 1 to 8 concurrent operations. Timings include cold calls and exclude the Next.js network stack, hosted PostgreSQL and paid-provider latency. The pricing example uses synthetic rates and only the most recent 256 requests. Store comparable reports for each release. A failed operation, incorrect scope, missing quote, duplicate dispatch or incompatible quality fixture fails the command.

`npm run ai:experiments` compares a small concept encoder to term matching and tests a bounded researcher and veto-only reviewer. The roles have no tools, no application memory and at most two model requests. Treat these fixtures as experiments. Real semantic ranking and multi-role production execution remain disabled.
