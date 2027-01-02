# Steel routine worker release

This runbook covers scheduled routines and website monitoring. Use Cloud Steel for browser acceptance. Keep the app as the registered owner until the new service passes staging checks.

## What runs where

1. The Next.js app saves reviewed routines and schedules in PostgreSQL. Interactive chat and the live browser panel stay on the app. **Run now** queues an occurrence and publishes `aevlo/routine.run` from `app/api/agent/routines/run/route.ts`.
2. Inngest calls the registered service over HTTPS. On a schedule, `worker/registration.ts` and `lib/inngest/functions.ts` discover due rows. `lib/inngest/routine-workflows.ts` reserves a unique occurrence and publishes queued IDs. A lost manual publish can be recovered from this same queue.
3. The container claims the occurrence, runs `lib/routine-execution.ts`, and controls Chromium on Steel through Playwright CDP. It saves action checkpoints and a receipt, closes the matching browser, runs configured reporting tools when appropriate, and records the result in PostgreSQL. Scheduled sign-in expiry stops the run. Sign in again through the agent's Cloud Steel browser and close it to save the profile before reviewing a retry.
4. Website checks and notification deliveries use their own queues and leases. A new HTTP invocation can land on a different instance. Keep shared state in PostgreSQL and Steel. Never rely on a container-local browser profile for this service.

## Image verification

On a host with Docker, run from the repository root:

```sh
npm run smoke:worker-container
```

This tests the default Chromium image with jobs disabled. It verifies the non-root user, installed assets, health, and rejection of all three Inngest methods on a random loopback port. It removes its own container and retains the image.

For the Steel-only image, run the same isolated check used by **Worker release checks** in a POSIX shell.

```sh
docker build --target cloud --tag aevlo-worker:cloud-test .
docker run --rm --network none \
  --mount type=bind,source="$PWD/tests/worker-build.test.mjs",target=/app/tests/worker-build.test.mjs,readonly \
  --env AEVLO_TEST_CLOUD_IMAGE=1 aevlo-worker:cloud-test node --test tests/worker-build.test.mjs
```

This starts the packaged worker with jobs disabled and then enabled in both schedule modes. It checks signed Inngest discovery, unsigned execution rejection and configuration readiness using synthetic keys on loopback. Neither image test syncs a hosted registration or uses real service keys.

## Database strategy

For a **verified empty database**, configure the intended PostgreSQL target in the process environment and use the repository's Drizzle configuration:

```sh
node node_modules/drizzle-kit/bin.cjs migrate
```

The source journal lists eighteen SQL migrations from `0000` through `0017`. CI applies the complete chain in an isolated transaction, checks the schema and exercises the compact scheduler query against synthetic rows. The fixture namespace is rolled back afterwards.

For an **existing database**, first inspect its schema and Drizzle ledger. Earlier `db:push` operations and scoped installers do not establish ledger entries. A ledger whose latest timestamp is already `0012` skips the newly listed earlier `0010`/`0011` entries. Use the scoped installers to verify/install the additive browser features:

```sh
npm run db:migrate:browser
npm run db:migrate:steel
npm run db:migrate:browser-routines
npm run db:migrate:browser-cookies
npm run db:migrate:browser-closure
npm run db:migrate:routine-checkpoints
npm run db:migrate:website-monitors
npm run db:migrate:browser-summaries
npm run db:migrate:chat-sessions
npm run db:migrate:agent-memory
```

These commands require the foundational agent/routine schema and preserve existing data. The monitor installer verifies `drizzle/0013_website_monitors.sql` and existing definitions, adding only missing additive schema on repeat or partial runs. Scoped installers do not populate Drizzle's general migration ledger. Reconcile ledger entries against verified installed definitions before running a general migration command on that database. Do not mark missing migrations as applied solely because a newer timestamp exists. Keep the target identity, applied migration IDs and verification output in the release receipt; omit database URLs and credentials.

## Hosting and configuration

The app Inngest route declares a 300-second budget. The standalone worker allows 1,200 seconds per HTTP request. A saved browser task can use up to 900 seconds plus 45 seconds for cleanup and 120 seconds for reporting. The occurrence lease lasts 20 minutes. A provider's shorter lifetime still applies. Moving the worker does not extend interactive app requests.

The worker reads its own runtime environment. Vercel settings and local `.env` files are not copied. Use a dedicated service account and a secret store.

| Worker setting | Required configuration |
| --- | --- |
| `AEVLO_INNGEST_OWNER=worker`, `INNGEST_DEV=0` | Jobs enabled in cloud mode. Keep the app on its current setting until cutover. |
| `DATABASE_URL` | Same migrated PostgreSQL database as the app in this environment. |
| `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY` | From one environment. The app keeps the event key for manual sends after cutover. |
| `AI_SERVICE_URL`, `AEVLO_AI_TOKEN` | HTTPS origin and separate shared token for AI website evaluations. Configure FastAPI with the same token and its own provider environment before worker cutover. |
| `APIXU_API_KEY` | Agent and default browser planner. Mirror any custom browser overrides separately. |
| `STEEL_API_KEY`, `BROWSER_LOCAL_ENABLED=0` | Same Steel project as the app. Review existing local routines before switching. |
| `BROWSER_SESSION_ENCRYPTION_KEY` | Same stable 32-byte key on both services for transient login recovery. If the app currently derives its key from `NEXTAUTH_SECRET`, plan a coordinated switch to a dedicated key. Changing the active key makes existing snapshots unreadable and can require a fresh login. |
| `COMPOSIO_API_KEY` | Same project and connected accounts as the app for Gmail, Slack and other reports. Verify provider delivery separately. |

### Schedule and cost

The default `standard` schedule runs three independent minute crons. Set `AEVLO_WORKER_SCHEDULE=compact` on the worker to replace them with one read-only query per minute. It checks routine and monitor schedules, queued work, expired leases, pending deliveries and Steel cleanup. Each positive flag sends an empty scan event with a stable retry ID. The existing scan still locks and validates rows. Daily history cleanup at 03:00 UTC is unchanged.

At idle, [counting a function start plus each durable step](https://www.inngest.com/docs/usage-limits/inngest), standard uses about 388,950 executions over 30 days. Compact uses about 43,350 including daily cleanup, or 44,795 over 31 days. On a [50,000-execution plan](https://www.inngest.com/pricing) this leaves limited room for actual jobs, retries and other apps. Track real dashboard usage. A minute poll can keep a serverless database awake and a container warm. No browser opens for an idle poll.

| Hosting choice | When to use it | Budget and caveats |
| --- | --- | --- |
| Cloud Run service | Intermittent signed HTTP requests and automatic scaling | [Eligible Google Cloud trials](https://cloud.google.com/free/docs/free-cloud-features) include $300 over 90 days. Request timeouts can reach 60 minutes. The worker enforces its own shorter limits. |
| AWS Lightsail Linux with public IPv4 | Always-on Docker with a controlled stop window | [Listed bundles](https://aws.amazon.com/lightsail/pricing/) include 2 GB at $12/month and 4 GB at $24/month. [AWS Free Tier](https://aws.amazon.com/free/) offers eligible new customers $100 upfront and up to $100 more through qualifying activities. Check service eligibility before budgeting credits. |
| Oracle Cloud A1 Flex | Cost-sensitive always-on experiments | [Always Free allocation](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) covers up to 1,500 OCPU-hours and 9,000 GB-hours monthly. Capacity varies and idle VMs may be reclaimed. This requires a separately tested ARM64 image. |

### Cloud Run with request-based billing

Use a dedicated service in a project with billing, Cloud Run, Artifact Registry and Secret Manager enabled. Create a regional Docker repository (default `aevlo`) and a runtime service account (default `aevlo-worker`). Store the nine secrets in the table above by their exact uppercase names and grant that account access only to those secrets. The helper uses one numeric version across all nine. Review the version mapping before deployment. Authenticate Docker for the regional registry with gcloud. The deployer needs registry push, service deployment, public invocation policy and service-account impersonation permissions.

Run the preview in PowerShell from a clean checkout of the release commit with Linux amd64 Docker support. Replace the example project and choose a region close to your database.

```powershell
$project = 'my-project'
$region = 'asia-south1'
$tag = git rev-parse HEAD
./scripts/deploy-worker-cloud-run.ps1 -ProjectId $project -ImageTag $tag -Region $region -SecretVersion 1
```

Only after reviewing the preview, configure registry authentication and deploy to the selected environment.

```powershell
gcloud auth configure-docker "$region-docker.pkg.dev"
./scripts/deploy-worker-cloud-run.ps1 -ProjectId $project -ImageTag $tag -Region $region -SecretVersion 1 -Deploy
```

The script builds the local tree, pushes the cloud target and deploys a public HTTPS endpoint for signed Inngest calls. It replaces service environment and secret mappings. It does not change Vercel or register the endpoint. Defaults are 1 vCPU, 2 GiB, one request per instance, zero to five instances, request-based CPU and a 1,300-second [request timeout](https://cloud.google.com/run/docs/configuring/request-timeout). Check `/health` for `jobsEnabled: true`, review `/ready` for configuration issues and provider advisories, and test connectivity separately. Confirm unsigned execution is rejected.

At [Tier 1 reference prices](https://cloud.google.com/run/pricing), the shared monthly request-based allowance of 180,000 vCPU-seconds and 360,000 GiB-seconds corresponds to about 50 active hours at this size before overhead. Recheck regional rates, billing-account usage, request charges, registry, egress, database, model and Steel costs. A minimum of zero allows scale-down. A new instance per job is not guaranteed.

**Termination constraint.** Cloud Run gives about [10 seconds after SIGTERM](https://cloud.google.com/run/docs/container-contract#instance-shutdown) before forced shutdown. Drain active work before changing revisions. Test interrupted actions and cleanup in staging. If a full 20-minute controlled drain is required, use a Docker VM such as [Lightsail](https://aws.amazon.com/lightsail/pricing/) with `--stop-timeout 1200` or Compose `stop_grace_period: 20m`, an HTTPS proxy timeout above 1,200 seconds and persistent service supervision. A VM incurs idle cost.

## One Inngest registration owner

1. Validate the worker and the live acceptance steps below in an isolated environment first. Record the previous app URL, revision, ownership and registration for rollback.
2. Pause new work and allow running jobs and pending deliveries to settle. Disable any automatic sync of the old Vercel endpoint. Retire that URL in the intended Inngest environment.
3. Set `AEVLO_INNGEST_OWNER=worker` on Vercel and redeploy the app. Confirm its `/api/inngest` rejects GET, POST and PUT with 503. Keep the app event key configured.
4. Sync only the worker HTTPS `/api/inngest` URL under the same Inngest app ID `aevlo`. Check function triggers, prove one manual run and one scheduled run on an owned fixture, then resume the reviewed schedules. Re-sync after changing schedule mode.
5. For rollback, pause and drain again. Retire the worker registration, restore app ownership and redeploy, then sync only the previous app URL. Keep tasks exceeding the app's request budget paused. Review uncertain actions before any replay.

Verify these seven function identities under one registration. Compact mode adds `discover-worker-work` (**Check for Due Worker Jobs**) as the only every-minute cron. SDK inspection also counts three generated failure handlers.

| Function ID | Name |
| --- | --- |
| `schedule-routine-runs` | Discover Due Routines |
| `execute-routine-run` | Execute Saved Routine |
| `cleanup-agent-history` | Prune Expired Agent History |
| `cleanup-steel-browsers` | Reconcile Steel Browser Sessions |
| `schedule-website-monitors` | Discover Website Monitor Checks |
| `execute-website-monitor-check` | Check Website Monitor |
| `deliver-website-monitor-event` | Deliver Website Monitor Notification |

Record deployed revision, app/worker public URLs, both ownership settings, endpoint checks, Inngest environment and registered function IDs. Omit signing/event keys. Local ownership tests establish app fencing; they do not prove that an old hosted registration has been removed.

## Live Steel acceptance

Use an owned synthetic HTTPS form with synthetic input values and a server-side submission/update counter. Give the isolated routine no connected-tool reporting during the initial browser acceptance. Save it inactive, review website bindings and the exact confirmation text/URL, then explicitly activate only the test routine.

1. Complete one scheduled confirmed submission/update. Match its run ID, execution ID, checked terminal receipt, cleanup confirmation and history status to exactly one server-side mutation.
2. Interrupt a separate run after mutation dispatch, before acknowledgment. Retry/reconcile the same occurrence after its lease expires. Expect a reviewable uncertain outcome and no repeated mutation.
3. Interrupt after a completed receipt and confirmed cleanup, before final routine settlement. For a browser-only occurrence, expect recovery from the saved receipt with no new browser session or mutation.
4. Verify a duplicate event cannot finish or replace an occurrence while its original execution lease remains live. Verify cancellation blocks subsequent dispatch and stale successful completion.
5. Verify session reconciliation closes only the matching owned session. Disable the test routine after acceptance and preserve redacted run/fixture receipts.

## Live website-monitor acceptance

Use an owned synthetic HTTPS read target with controlled records, authentication/empty-state responses and a server request/mutation log. Save an isolated monitor inactive. Review its URL, CSS fields, stable identity, fixed rule, provider and local schedule. Preview must produce two fresh equivalent valid reads; activate explicitly within five minutes. Confirm the first baseline is silent. Each preview read has a 450-second cap plus separate cleanup of up to 45 seconds; scheduled checks keep the saved timeout of up to 900 seconds.

1. Exercise all five fixed rules with controlled data: new records, threshold crossing, status transition, section change and overdue transition. Match each expected event to one check, baseline advancement and one chat entry. Reordered records, incidental whitespace and unchanged checks must stay silent. Optional AI must process valid data without browser or connected tools.
2. Verify collection uses only the reviewed URL and GET/HEAD/fixed DOM reads. Reject mutation attempts and unreviewed navigation; confirm the synthetic server records no business action. Multi-page collection must remain unsupported.
3. Return missing fields, duplicate IDs, truncation, incomplete output, absent empty-state evidence and failed authentication. Expect could-not-check or reconnection-required with the previous baseline preserved. Repeated authentication failure creates one reconnect notice until a valid check clears the incident. Verify cleanup confirmation and owner/provider fencing.
4. Edit an active monitor and verify it pauses, clears readiness and rejects old versions. Convert a saved browser routine with existing scheduled and manual work. Verify its original identity/history remain, its old action schedule stops, and stale queued/running work cannot dispatch or settle into the new definition.
5. Duplicate a reserved occurrence and interrupt check settlement. Verify one current version/lease can advance the baseline and emit the transactional event; old work cannot overwrite it. Verify missed schedules skip catch-up bursts and 30-day metadata cleanup preserves the active baseline.
6. Enable Gmail and Slack separately on owned synthetic accounts. Verify Gmail uses the exact owner recipient without cc/bcc/raw sends and Slack resolves the owner email to a verified user ID. Expect one send per selected toolkit and success only from actual provider confirmation. Unknown schemas/results must fail closed with a visible delivery reason. Duplicate recovery must preserve live check/delivery receipts. Interrupt after persisted dispatch and retry/reconcile: after the five-minute dispatch lease, an unconfirmed delivery becomes uncertain, remains reviewable and must not send again automatically.

Disable the isolated monitor and preserve redacted check, event, delivery, synthetic-server and cleanup receipts. Automated fixture results do not establish these live provider behaviors.

Do not call the release complete until image, intended database, hosting, one registration owner, browser acceptance and monitor/notification acceptance receipts all pass. Current production and owned live targets must be supplied before those dependent steps can run.
