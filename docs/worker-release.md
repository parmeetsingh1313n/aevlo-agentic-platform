# Steel routine worker release

This runbook covers the remaining Milestone 2 release gates. Code and local tests do not establish production deployment or live website success. Use Cloud Steel for browser execution.

## Image verification

On a host with Docker, run from the repository root:

```sh
npm run smoke:worker-container
```

The command builds the real worker image, verifies non-root execution and installed runtime assets, starts jobs disabled on a random loopback port, checks health and rejection of all three Inngest request methods, and removes its own container. It uses no app environment files or service credentials. The generated image remains available locally. The GitHub **Worker release checks** workflow runs the same command; a successful run proves that revision's image packaging on the runner, rather than a production deployment.

## Database strategy

For a **verified empty database**, configure the intended PostgreSQL target in the process environment and use the repository's Drizzle configuration:

```sh
node node_modules/drizzle-kit/bin.cjs migrate
```

The source journal lists all thirteen SQL migrations in order, from `0000` through `0012`. CI applies this same complete chain in an isolated transaction and checks every current table, column, index and constraint, including encrypted cookie storage and browser closure. The fixture namespace is rolled back afterwards. CI does not contact a configured production database.

For an **existing database**, first inspect its schema and Drizzle ledger. Earlier `db:push` operations and scoped installers do not establish ledger entries. A ledger whose latest timestamp is already `0012` skips the newly listed earlier `0010`/`0011` entries. Use the scoped installers to verify/install the additive browser features:

```sh
npm run db:migrate:browser
npm run db:migrate:steel
npm run db:migrate:browser-routines
npm run db:migrate:browser-cookies
npm run db:migrate:browser-closure
npm run db:migrate:routine-checkpoints
```

These commands require the foundational agent/routine schema and preserve existing data. Reconcile ledger entries against verified installed definitions before running a general migration command on that database. Do not mark missing migrations as applied solely because a newer timestamp exists. Keep the target identity, applied migration IDs and verification output in the release receipt; omit database URLs and credentials.

## Hosting and configuration

Deploy the image to a host that supports a continuously available Node worker, Inngest HTTP requests lasting at least 1,200 seconds, and a termination grace of at least 1,200 seconds. Supply runtime environment variables through the host's secret configuration. The worker does not read local app `.env` files.

- On both app and worker: `AEVLO_INNGEST_OWNER=worker`.
- On worker: `DATABASE_URL`, `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY`; production cloud mode must remain enabled.
- For agent execution: `AGENT_API_KEY` (or the supported `NEW_API_KEY` fallback) and the intended model/base/API settings.
- For Steel routines: `STEEL_API_KEY`, matching browser model settings when overridden, and the same stable cookie-encryption configuration used by the app when transient cookie reuse is required.
- For connected-tool reporting: the required Composio project configuration and owned connected accounts.

Use `/health` for process liveness and `/ready` for configuration readiness. Readiness reports no live connectivity or migration verification; check those separately. A jobs-disabled smoke cannot satisfy production readiness. Cloud Steel uses CDP, while local headful Playwright also requires a display on its host.

## One Inngest registration owner

After both deployments use worker ownership, verify the app's `/api/inngest` rejects GET/POST/PUT with 503. Register only the worker's HTTPS `/api/inngest` endpoint in the intended Inngest environment. Remove an older app registration from that environment before enabling schedules.

Verify exactly these four function identities under one registration:

| Function ID | Name |
| --- | --- |
| `schedule-routine-runs` | Discover Due Routines |
| `execute-routine-run` | Execute Saved Routine |
| `cleanup-agent-history` | Prune Expired Agent History |
| `cleanup-steel-browsers` | Reconcile Steel Browser Sessions |

Record deployed revision, app/worker public URLs, both ownership settings, endpoint checks, Inngest environment and registered function IDs. Omit signing/event keys. Local ownership tests establish app fencing; they do not prove that an old hosted registration has been removed.

## Live Steel acceptance

Use an owned synthetic HTTPS form with synthetic input values and a server-side submission/update counter. Give the isolated routine no connected-tool reporting during the initial browser acceptance. Save it inactive, review website bindings and the exact confirmation text/URL, then explicitly activate only the test routine.

1. Complete one scheduled confirmed submission/update. Match its run ID, execution ID, checked terminal receipt, cleanup confirmation and history status to exactly one server-side mutation.
2. Interrupt a separate run after mutation dispatch, before acknowledgment. Retry/reconcile the same occurrence after its lease expires. Expect a reviewable uncertain outcome and no repeated mutation.
3. Interrupt after a completed receipt and confirmed cleanup, before final routine settlement. For a browser-only occurrence, expect recovery from the saved receipt with no new browser session or mutation.
4. Verify a duplicate event cannot finish or replace an occurrence while its original execution lease remains live. Verify cancellation blocks subsequent dispatch and stale successful completion.
5. Verify session reconciliation closes only the matching owned session. Disable the test routine after acceptance and preserve redacted run/fixture receipts.

Do not call the release complete until image, intended database, hosting, one registration owner and live acceptance receipts all pass. Current production target and live website target must be supplied before those dependent steps can run.
