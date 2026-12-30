# Aevlo Agentic Platform

Aevlo is an early-stage workspace foundation for AI agents, connected tools, and everyday routines.

**Development assisted by [Claude Code](https://claude.com/claude-code)** for implementation, testing, and repository maintenance. Claude Code is a development tool here, not an application runtime integration.

## What's included

- Branded home, sign-in, and sign-up pages.
- Google and GitHub OAuth sign-in with database-backed user profiles and safe callback handling.
- Light/dark themes, local typography, and responsive layouts.
- A protected workspace, signed-in account menu, database-backed agent creation, and owner-scoped saved-agent navigation.
- A workspace-wide routine overview with status filters, loading skeletons, schedule links, and sidebar Rename/Delete actions that remove an agent's routines on deletion.
- Three parallel model requests turn the agent name and description into distinct starters. Creation saves the agent after all three prompts pass validation. If a request fails, the form keeps the entered details for retry. Picking a starter fills the editable composer. The browser clears the per-agent starter cache when conversation starts.
- Use **+** to start a conversation with the current chat’s summary. Close tabs to hide them and use **All conversations** to reopen a saved session with its own context. The tab strip appears once a second conversation exists.
- Responsive agent chat with a multiline composer and General, Tools, Schedule, History, and Settings panels.
- Saved agent configuration with explicit Save, inline validation, draft protection, and recovery from conflicting edits.
- Authenticated Agent SDK conversations using Omni Responses with `gpt-6.3-astra`, permanent per-agent history, automatic context compaction, retry, Stop, and fresh-message controls after errors.
- Live browser chat with Local Playwright or Cloud Steel, per-agent login profiles and saved session summaries.
- Persisted Composio integration selection, account authorization links, verified status, and explicit account disconnection for seven initial services.
- Guided questions with selectable answers and custom text when a missing detail changes the result.
- Routine drafts with validated local schedules and inline integration suggestions using the existing enable/connection workflow.
- Explicit routine saving, durable Schedule entries, reviewed updates, confirmed activation/deactivation and exact deletion.
- Interactive example routines with one-shot auth previews, homepage playback controls, and reduced-motion support.
- PostgreSQL/Drizzle persistence and Inngest background execution for saved routines.
- Saved browser routines using reviewed Steel or local Playwright settings, verified website receipts, and optional reporting through configured connected tools.
- Website monitors with reviewed read-only extraction, five change rules, explicit baseline preview/activation, retained check history and optional Gmail/Slack notifications.
- Agent Knowledge Base with agent-scoped document uploads, Python parsing for TXT/Markdown/PDF, citations, lexical retrieval and optional pgvector hybrid search.
- Conversations and routine results saved until you delete their agent, with searchable execution logs kept for three days.
- An interactive product presentation with diagrams, sample workflows, presenter notes, keyboard navigation, and a standalone HTML export.
- Automated checks for theme contrast, homepage entry points, schema shape, font integrity, and local setup.

## Project status

**AI roadmap checkpoint, December 30, 2026.** The local Python AI service, eval baseline, Agent Knowledge Base, bounded TXT/Markdown/PDF ingestion, optional hybrid retrieval and citation-checked read-only answers are implemented. Verification passed with 1,704 Node tests, 31 optional skips and no failures, 92 Python tests, TypeScript, Python lint, smoke tests, ESLint with zero errors and a production build. Four pre-existing ESLint warnings remain in the Modernize runtime hook. Database installation was tested with isolated PGlite only. No configured database, live embedding provider or deployment was changed. See [AI progress](docs/ai/PROGRESS.md) for commands, boundaries and remaining milestones.

The December 12, 2026 recovery/capture/history follow-on passed **1,395 automated tests with 15 optional skips and zero failures** (1,410 total). Fresh full TypeScript checking, ESLint for all 44 changed code/test files and `npm run build -- --webpack` passed. The suite rebuilt the standalone worker and verified its no-jobs health and disabled Inngest endpoint. Narrow/wide history disclosures and the mobile capture composer were inspected in the browser. Docker image build/run, production migration/hosting and live Steel submission/interruption acceptance remain unverified.

The December 12, 2026 foundation verification passed **1,323 automated tests with 15 optional skips and zero failures**. Full TypeScript checking, ESLint for all 44 changed code/test files, and the Next.js 16.4.6 production build passed in the isolated implementation worktree. The production build used `npm run build -- --webpack` because Turbopack could not resolve Next through the worktree's shared dependency junction. The suite also built the standalone worker and verified its health and disabled Inngest endpoint without credentials or external jobs.

The foundation adds the standalone Inngest worker, saved website bindings, fixed and scheduled-date inputs, the binding editor, origin fencing and fresh text/URL confirmation. Browser, cleanup, reporting and worker shutdown deadlines are aligned. The follow-on adds durable action checkpoints, execution leases, saved browser receipt recovery, structured history and **Make this a routine** from verified browser replies. Milestone 3 adds website monitoring with read-only collection and durable change/delivery receipts. Milestone 2 still needs live confirmed submission/update and worker interruption acceptance, container deployment and sole-owner production registration. Live monitoring and notification acceptance are separate release gates; paired devices remain roadmap work.

The historical December 9 checkpoint passed **1,260 automated checks with 15 optional skips** across 129 files, changed-file lint for 183 files and app-source TypeScript for 274 files. Its final production build was unverified. The original local workspace contains an ignored archived research source snapshot that affects whole-repository type checking; neither that archive nor tsconfig was modified to suppress its errors. The academic presentation retains its earlier selected regression snapshot and is not the current full-suite result.

The latest changes include Steel browser infrastructure, interactive browser routines, durable cleanup and task coordination, encrypted transient login-cookie recovery, secure CAPTCHA handoffs, bounded model retries, browser-to-tool reporting, contextual starter prompts, and workspace routine/agent management. Google OAuth photo mapping and sidebar image loading are also improved; the current user's live photo remains separately unverified.

The workspace supports saved configuration, Composio integrations, guided questions, routine proposals, reviewed routine management and background execution, including optional browser work followed by connected-tool reporting. Each agent has one owner-scoped PostgreSQL conversation, reload restoration, a History tab and routine results in chat. Revision checks prevent stale tabs from overwriting messages; request identities and atomic appends protect concurrent chat and routine results. The active chat has a bounded working context. Earlier messages move to a private, read-only archive until the agent is deleted. Routine definitions require explicit Create/Update, and new records remain inactive. Saving an edited browser routine also pauses its schedule until activation; existing integration-only routines retain their active-edit behavior. Marketplace expansion and production deployment remain planned work.

Successful Google or GitHub sign-in saves a profile in PostgreSQL's `users` table. Repeat sign-ins update the same email's profile without creating duplicate rows. Sessions use JWTs; OAuth tokens are not stored in this table.

Sign-in opens `/workspace` by default. `/workspace/create-agent` saves the agent's name, DiceBear avatar, and optional instructions to PostgreSQL, then opens its owner-protected `/workspace/[agentId]` page. Saved agents appear in the sidebar.

The agent page includes a persistent configuration editor. Edit the name, DiceBear avatar, and combined instructions/description, then choose **Save changes** to persist them. The form preserves newer typing during saves, keeps drafts on failure, and offers recovery when another session changes the agent. Ctrl/Cmd+S also saves. Unsaved edits are protected during navigation.

Example conversations are labeled and excluded from saved/model history. The authenticated chat endpoint loads the owner's saved name and instructions before calling the configured model through the Agent SDK. Save instruction changes before chatting. Messages, guided answers, routine proposals and integration suggestions restore from PostgreSQL when the agent opens or reloads. Unsaved composer text and local card edits remain browser drafts; restoring a proposal does not save its routine definition. **New conversation** archives the previous messages and opens an empty chat. Your agent can still use earlier conversations as context. View them under **History → Earlier messages**. Deleting the agent removes its active chat, archive and memory. Saved routines restore separately in Schedule; Create/Update performs the explicit persistence request. You can send a fresh message after an error. **Stop** requests cancellation of the current run; typing a correction enables **Stop and send**, which waits for confirmed cancellation before submitting the correction. A gateway timeout retains the request identity so Stop can still target unfinished work. Failed or incomplete Stop keeps the draft and blocks another run until cancellation is confirmed. Check any already-submitted action's result before repeating it.

**Tools** opens on the connected-account inventory. Choose **Manage integrations** to view the catalog, enable a service or recover account access. Enabling saves the selection immediately; choose **Connect**, then **Authorize** when consent is needed. An existing active account becomes ready without another consent link. Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit are included. The app checks status when you return and while authorization is pending; **Refresh** remains available. Unknown status offers refresh and a deliberate Connect choice without claiming consent. **Disconnect** explains the shared-account consequence and removes the matching account connection after confirmation, retaining the agent's enabled preference. Another authorized account can leave the toolkit Connected.

In **Schedule**, inspect saved instructions and local schedules, choose **Edit** to prepare a reviewed chat update, and confirm activation/deactivation or deletion. An identical create/update replay is safe, and a conflicting version requires reviewing the latest saved row. Activating makes future automatic occurrences eligible. **Run now** requests one immediate occurrence after confirmation while preserving the scheduled next run and active state. Minute discovery allows up to 15 minutes of lateness and skips older missed occurrences. Duplicate events and lost replies reuse durable run identities. An uncertain result requires checking the connected service before repeating the work.

In **History**, inspect manual and scheduled runs, filter by status, search loaded results, expand full output/error details and load earlier entries. Terminal routine results also appear in chat with the routine name and time, including routines that deliver elsewhere. These entries are display-only and excluded from model input. Expired terminal log payloads are scrubbed while minimal occurrence identities remain to prevent old work from executing again. Unfinished runs remain visible until they settle.

The same controls appear on chat suggestions and share their request state with the Tools tab. For an immediate task, the agent first asks for missing details. Sending email requires the recipient address and actual message or strategy details. When account access is the remaining blocker, the waiting task automatically continues once every required integration is verified ready; no additional “continue” message is needed. A single-use server receipt preserves the original request and answers and prevents duplicate continuation. **Cancel waiting task**, a new request, or a new conversation cancels pending work. Connection-only requests and routine drafts keep their existing deliberate controls. If a disconnect or dispatched action has an uncertain result, verify it before trying again.

Manual routine execution and receipt lookup use authenticated, owner-scoped APIs. Production use also requires real service configuration and a securely generated authentication secret.

## Browser tasks

Chat can use a suitable connected tool, follow an explicit browser choice or remember a method from the conversation. When it needs a choice, you can ask “Which browser is better?” without starting the task. Choose **Act automatically** to let the agent pick a connected tool or available browser. **Local Playwright** opens on the computer hosting Aevlo. **Cloud Steel** runs remotely with an interactive live view. Aevlo controls both through Playwright.

The live dialog opens when the agent starts browser work. Send an instruction in **Browser chat** to steer the active task. On smaller screens, switch between **Live view** and **Browser chat**. **Minimize browser** keeps the session running. **Stop browser** or the close button ends the session and saves a summary in the main conversation. Expand **View browser chat** to review available commands and replies. Commands, navigation, close retries and profile reset confirmations from the dialog apply to the displayed session.

Chat and the **Schedule routine** button use your browser’s time zone for new drafts. They read the device setting without an IP lookup or a location permission prompt. For example, “Check my attendance every weekday at 7:30pm” uses your local time. Add a zone such as `America/New_York` to schedule it there instead. You can review the date, time and zone before saving. **Create** saves an inactive routine and **Activate** enables future runs. Saved routines keep their time zone when you travel.

Open **Browser** from the chat header or configuration preview to inspect either provider. The panel shows status and a preview or live view, with navigation, stop, refresh and profile reset controls. **Reconnect live view** reconnects an existing Steel browser. Local takeover uses the separate Playwright window; cloud takeover uses Steel's interactive viewer. Each agent/provider has its own profile. Steel requests a twenty-minute session lifetime and an eighteen-minute provider inactivity limit; a shorter provider-returned lifetime remains authoritative. The app closes sessions after ten idle minutes or three minutes before provider expiry, requests profile persistence, and explicitly releases sessions before checking that the latest profile is ready. Cleanup also handles sessions left by deleted agents. An unconfirmed close blocks browser work until a close retry or cleanup resolves it; provider expiry does not prove the latest profile changes were saved. Website login expiry can still require signing in again. Reset removes a local profile or asks Steel to delete the owned cloud profile before starting fresh. Historical Firecrawl and Browserbase cards remain readable with their original provenance but cannot select, retry, submit credentials or resume. Their profiles are not transferred to Steel; sign in again for a new Steel profile. Immediate browser tasks retain interactive login and takeover; saved browser routines use the reviewed settings described below.

Steel's saved profile does not restore session-only cookies after Chrome closes. The app supplements the profile with an owner/profile-scoped AES-256-GCM encrypted snapshot of transient cookies, captured before release and restored through CDP before browsing. Snapshots expire after seven days and are bounded to 256 cookies and 512 KiB; replay preserves each cookie's session expiry and cannot extend the website's server-side login. Reset removes the snapshot with its owned profile. Configure a stable server-only `BROWSER_SESSION_ENCRYPTION_KEY` as 64 hexadecimal characters or a 32-byte base64 value; the app can also derive its key from a real, stable `NEXTAUTH_SECRET`. Missing, invalid or scaffold keys disable this supplemental persistence while ordinary browser profiles continue working. Changing either active key makes previous snapshots unreadable. The isolated December 8 probe verified persistent-cookie restoration, session-cookie loss, and recovery with explicit cookie replay; it did not establish unlimited website login lifetime.

For a search task such as GLA8085, the browser opens the initial Google search directly, then gives the planner the actual page text and observed links. A supplied safe portal URL opens directly. Ambiguous website choices can appear as selectable questions. When a recognizable sign-in form is visible, the dedicated sign-in card collects the username and password and fills that form through the browser. Supported image CAPTCHAs appear in the same card: enter the visible text, and the app fills all three fields and submits once. Credentials, CAPTCHA images and answers stay out of chat history and model planning. The app checks the sign-in result and continues after verification. OTP, interactive verification and unsupported CAPTCHAs require takeover in the browser, followed by **continue** in chat. An unsupported or changed sign-in form also requires browser review.

Selecting Playwright or Steel skips unrelated integration discovery. Browser results return directly from a validated receipt, and login or verification pauses preserve the unfinished task and selected method. A safe **Retry** reuses the saved active method and original instructions without another selection message. Stale requests and uncertain action outcomes cannot dispatch again. Local Playwright uses a saved Chromium profile per agent; it cannot select an existing personal Chrome profile.

### Browser routines

A routine can save optional browser settings alongside its website instructions and schedule. **Cloud Steel** is the default; **Local Playwright** remains selectable and runs on the computer hosting the app. Review a limit of **1–60 planning/actions** and **30–900 seconds** of browser work, with defaults of **28 planning/actions and 300 seconds**. Existing explicitly saved limits remain valid. Omitting browser settings keeps the integration-only workflow. The selected provider is preserved without automatic fallback.

Enable **Bind to a website** in a browser routine draft to save its target URL, authorized operation scope, required confirmation text and optional exact confirmation URL. Fixed inputs and scheduled-date inputs can replace named placeholders such as `{{report_date}}` in the instructions, scope, target and confirmation. Scheduled dates use the reserved occurrence in the routine's time zone, including delayed runs. Inputs are validated before browser or connected-tool work begins. Bound runs open the saved target, fence navigation to configured origins and verify completion against fresh page text and the optional exact URL. An unconfirmed submission remains uncertain and is not replayed. The selected agent's own browser profile is reused; saving still creates an inactive routine for explicit activation.

Saving a new or edited browser routine leaves it inactive. **Activate** authorizes future scheduled occurrences; a confirmed **Run now** authorizes one immediate occurrence without changing the schedule's active state. Existing integration-only active edits retain their established behavior. Saved website instructions can authorize interactive work, including filling forms and submitting them. Required connected-tool accounts are checked before browser work. A verified browser receipt then supplies the result to the routine's configured connected tools for reporting; browser-only routines record their result in History and chat. Login or verification blockers, failures, uncertainty, cancellation, and unconfirmed cleanup stop dependent delivery. A later reporting failure retains the confirmed browser result so it can be reviewed before repeating the work.

Prepare the selected provider's private website profile through **Browser** before scheduling. When a recognizable sign-in form blocks an occurrence, its chat result shows the existing secure sign-in card, including supported image CAPTCHAs, and retains the browser for the owner while releasing both leases. Submitting credentials does not resume the routine. **Verify sign-in** starts separate sign-in-only work for the selected provider and website, then closes the browser to save its profile; use **Run now** separately for routine work. Challenges are process-local, valid for five minutes and bounded by session close. Unsupported forms and verification still require Browser takeover or review. Manual and scheduled browser work share a renewable owner/agent/provider task fence that prevents overlapping use between actions. Other scheduled cleanup explicitly closes the session and preserves the reusable profile; an unconfirmed close keeps that browser unavailable until pending cleanup is resolved. A paired runner on the user's local device remains later work.

HTTP 429 responses receive up to **ten total attempts**. Other eligible failures permit at most **eight total attempts** within a **five-minute retry-admission budget** that counts request time and waits. Eligible failures are recognized fetch failures, HTTP 401, 408, 429, 500, 502, 503, 504 and Cloudflare 520–524. Exponential backoff has jitter and a **20-second cap**; provider cooldowns, cancellation and task deadlines still apply. Retrying 401 reuses the configured key without refreshing it or guaranteeing recovery. `x-should-retry: false` stops retries; 403/413 are not retried. This covers assessment, chat and tool follow-ups, scheduled execution, and browser planning with Playwright or Steel. It retries model requests without replaying whole tasks, browser actions, or connected-tool actions. The expanded policy is covered by the December 9 automated suite; live provider recovery is not guaranteed.

Page evidence is read atomically, with at most three read attempts for navigation-context loss or an existing replacement for a closed page. This recovery does not perform actions, reload pages or create new pages. The later manual run verified personalized Student Corner access after user login; attendance extraction remains unverified.

The latest feedback follow-up adds an optional bounded post-submit observation of URL, title, page text and observation time; it does not infer login success. Busy interactive responses can read the existing page without mutation, a new task or reconnection. Automated checks passed; the live observation UI remains unverified.

The active agent provider is Omni's Responses API at `https://sub.omniai.cc/v1/responses` with `gpt-6.3-astra`. Agent history and its archive remain until the owning agent is deleted. Automatic compaction gives the model bounded context from older turns while keeping the original transcript available in History. GLA attendance extraction and connected-service delivery remain unverified; a minimal successful model request does not establish end-to-end success. Assessment allows five minutes, each browser planning response six minutes, browser work fifteen minutes, and the executor sixteen minutes. Assessment/planner output budgets are 4096/8192 tokens. The chat route declares twenty-two minutes within a twenty-three-minute pending-history lease, subject to deployment platform limits. Active cancellation runs in the app process; PostgreSQL request checks prevent cancelled late results from overwriting saved chat. Cancellation across multiple server processes is not guaranteed. [December 4 Step/Kimi verification](docs/sections/step-kimi-browser-chat-verification-2026-12-04.md), [MiniMax-M4 verification](docs/sections/minimax-m4-model-verification-2026-12-03.md), [auto model verification](docs/sections/auto-model-verification-2026-12-03.md), and [browser pipeline verification](docs/sections/browser-pipeline-verification-2026-12-03.md) preserve earlier provider results. Current progress is recorded in [the verification ledger](docs/progress.md).

### Website monitoring

In **Schedule**, create an inactive website monitor or convert a saved browser routine using its current saved version. Conversion retains the original routine identity and execution history, deactivates its action schedule, and cancels or fences old queued/running work. The monitor collects from its reviewed definition; it does not execute the source routine's instructions or business actions. Choose Cloud Steel or local Playwright explicitly, review the public target URL, CSS extraction fields and stable record identity, then select new records, a threshold, a status transition, section changes or overdue records.

**Preview** performs two fresh equivalent server reads from the current definition. A valid preview is ready for five minutes; **Activate** is a separate choice and establishes the initial baseline silently. Edits pause the monitor and invalidate readiness. Checks default to hourly, allow intervals of 5–10,080 minutes, and use selected weekdays and an optional same-day hours window in the saved IANA time zone. Missed checks are skipped without catch-up bursts. **Check now** requests a durable owned occurrence; **Pause** stops future collection.

Collection permits reviewed URL navigation, HTTP GET/HEAD and fixed DOM extraction. It blocks state-changing requests, browser actions and unreviewed document navigation. Filters belong in the reviewed URL; multi-page collection is not supported. Configure authentication and explicit empty-state evidence where needed. Missing fields, duplicate identities, incomplete/truncated observations, failed authentication and unconfirmed cleanup preserve the last valid baseline. Unchanged checks stay silent in chat. Valid matched events advance the baseline and save their chat/delivery intent transactionally. Optional AI evaluation receives only valid normalized data and has no browser or connected tools. Check/event metadata is retained for 30 days while the active baseline survives independently.

Optional delivery supports enabled, connected **Gmail and Slack** accounts and send-only operations. Gmail sends to the exact owner email without cc/bcc or raw-message sends. Slack resolves and verifies the owner email to a Slack user ID. Each selected toolkit receives one send attempt, and success requires real provider confirmation. Unknown tool schemas/results fail closed and remain reviewable in check history, including the delivery explanation. Duplicate recovery preserves live attempts; an unconfirmed dispatch becomes uncertain after five minutes and is not automatically replayed. These boundaries have automated coverage; live Gmail/Slack delivery remains an acceptance gate.

Each synchronous preview read is capped at 450 seconds, with a separate cleanup allowance of up to 45 seconds. Scheduled checks retain the saved definition timeout of up to 900 seconds. The app and worker hosts must support the declared 1,200-second Inngest/monitor route budget; the export does not extend a platform's limits. Apply the monitor schema and complete the owned synthetic-target, notification and interruption acceptance in [the worker release runbook](docs/worker-release.md) before production release.

## Stack

Next.js 16 · React 19 · TypeScript · Tailwind CSS 4 · shadcn/Base UI · NextAuth · Drizzle ORM · PostgreSQL with optional pgvector · FastAPI · Python · LangChain Core · OpenAI Agents SDK with Omni Responses and `gpt-6.3-astra` · Composio · Playwright · Steel · Inngest

## Run locally

Use Node.js **22.22.3 or newer**, npm and [uv](https://docs.astral.sh/uv/) with Python 3.12 or 3.13. The installed Composio core package is ESM-only.

```sh
npm ci
npm run ai:setup
node scripts/local-environment.mjs
npm run dev
```

Open [localhost:3000](http://localhost:3000).

Task assessment and AI website checks run in FastAPI. With an empty `AEVLO_AI_TOKEN`, `npm run dev` starts a private Python process on a free loopback port and creates a temporary shared token. Restart dev after upgrading or editing Python. For separate services, configure `AI_SERVICE_URL` and a matching `AEVLO_AI_TOKEN` for web and worker. The Python service needs that token and `OMNI_API_KEY`. See [AI setup and verification](docs/ai/PROGRESS.md) for production settings and offline tests.

The authenticated Knowledge panel accepts TXT, Markdown and PDF files and can answer questions with source citations. The base schema uses `npm run db:migrate:knowledge`. Optional vector search is off by default. To install pgvector storage on a database that supports the extension, run `npm run db:migrate:knowledge-vectors`, then set `KNOWLEDGE_VECTOR_SEARCH=1` and `KNOWLEDGE_EMBEDDING_KEY` in the Python service environment. Enabling it sends document chunks and search questions to OpenAI's `text-embedding-3-small` API at 512 dimensions, so review privacy and API costs first. Without the opt-in, retrieval remains lexical. These scoped installers do not update the general Drizzle migration ledger.

The current local app runs at [localhost:3000](http://localhost:3000), and Inngest's dashboard runs at [localhost:8288](http://localhost:8288). Drizzle Studio opens at [local.drizzle.studio](https://local.drizzle.studio) while its local process is running.

The setup script creates an ignored `.env.local` with a random authentication secret and preserves an existing file. No database or OAuth account is needed to preview the current screens.

The development launcher lets local configuration replace inherited values that exactly match `.env.example` placeholders. Real shell overrides keep priority, and production uses Next.js's normal environment order. Keep `NEXTAUTH_SECRET` stable across restarts; changing it invalidates existing login cookies and requires signing in again. A browser extension may inject `cz-shortcut-listen` on the body; the root layout tolerates those body attributes during hydration.

### Configure optional services

Use [.env.example](.env.example) as the configuration reference. Replace placeholders with your own values; never commit real credentials.

| Service | Configuration |
| --- | --- |
| Authentication | `NEXTAUTH_URL` and a securely generated `NEXTAUTH_SECRET` |
| Google sign-in | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` |
| GitHub sign-in | `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` |
| PostgreSQL | `DATABASE_URL` |
| Omni agent chat and scheduled routines | `OMNI_API_KEY` (server-only, Responses API only) |
| Composio tools | `COMPOSIO_API_KEY` (server-only; individual app consent is separate) |
| Local Playwright | `BROWSER_LOCAL_ENABLED=1`, then `npm run browser:install` |
| Cloud Steel | `STEEL_API_KEY` (server-only) |
| Inngest cloud | `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` |

Add `OMNI_API_KEY=your-provider-key` to an ignored `.env` or `.env.local` and restart `npm run dev`. Chat, task assessment, scheduled routines, and browser planning use `gpt-6.3-astra` through `https://sub.omniai.cc/v1/responses`. Agent model requests accept only the Responses API and do not fall back to Chat Completions or another provider. The key is server-only. OpenAI tracing is disabled, Responses storage is disabled, and the provider receives the saved instructions and current conversation context for each request. HTTP 429 responses retry up to ten total attempts. Other eligible failures retry up to eight total attempts, within the existing five-minute retry-admission budget. A missing key leaves chat unavailable with a configuration message while the rest of the workspace remains usable.

Add `COMPOSIO_API_KEY=your-composio-key` to an ignored `.env` or `.env.local` and restart the server for tool connections. The key is resolved only in server requests. Account authorization remains an interactive step for each required service. Tool retrieval uses `@composio/core` 0.32.0 and a native Agents SDK bridge; the incompatible older Agents provider adapter is not forced into the dependency tree.

Add OAuth credentials to `.env.local`, restart the development server, and register these local callback URLs with the corresponding provider:

- `http://localhost:3000/api/auth/callback/google`
- `http://localhost:3000/api/auth/callback/github`

Set `DATABASE_URL` in an ignored `.env.local` or `.env` file, or export it in your shell. The database scripts load the app's development environment before Drizzle starts, replacing inherited example placeholders while preserving real shell overrides. Connected database commands report missing or example credentials directly instead of starting Studio against a fallback database. Restart Studio after changing these settings. Apply the schema with `npm run db:push` before testing OAuth sign-in.

The app connects to Neon (`*.neon.tech`) through its official WebSocket driver on port 443, including interactive transactions and row locks. Other PostgreSQL hosts use the TCP driver. A Neon `CONNECT_TIMEOUT` on port 5432 can occur even when the database is healthy and accessible on port 443; Drizzle Studio and generic Drizzle schema commands still require their own direct PostgreSQL connection. The scoped Steel and browser-routine installers use Neon WebSocket transactions for Neon hosts.

`drizzle/0001_agent_tools_and_routines.sql`, its snapshot and journal preserve the generated tools/session/routines schema. The existing configured database was inspected and strict verbose push reported **No changes detected**. Generating a migration does not apply it to a database or establish that an existing database's migration ledger has been populated.

```sh
npm run db:generate
npm run db:push
npm run db:studio
```

Only run database commands after configuring the intended database. Chapter 14 adds `drizzle/0003_scheduled_routine_runs.sql` and Chapter 15 adds `drizzle/0004_agent_chat_history.sql`, with their snapshots and journal entries. A new database needs the migration chain before execution. For local jobs, run `npm run inngest:dev` alongside the app. Local Inngest does not need cloud credentials. Verify registration of **Discover Due Routines**, **Execute Saved Routine** and **Prune Expired Agent History**. Daily cleanup at 03:00 UTC recovers abandoned requests and prunes expired routine and monitor details. Saved chat never expires. Registration alone does not establish completed delivery.

For an existing installation, run `npm run db:migrate:browser-summaries`, `npm run db:migrate:chat-sessions` and `npm run db:migrate:agent-memory` in that order before starting the workspace or worker. These commands verify or install the archive and browser summaries (0014–0015), sessions (0016) and memory profiles (0017). Each command runs in a transaction and stops on incompatible definitions. Archived messages that predate session IDs remain in History.

Each saved chat reply creates a PostgreSQL checkpoint in the same transaction. After the response, a tool-free model call updates the previous cumulative summary and the current tab’s one-line label using only new, redacted turns. A completed checkpoint replaces its temporary delta. The next request includes the latest completed summary plus any newer active turns verbatim. If summarization is interrupted, the next job processes pending ancestors first. Archived context is bounded and redacted. Historical text cannot authorize actions. Reopening a chat restores its own checkpoint and displays earlier messages without reactivating past action cards.

Each agent keeps a bounded browser session summary with task outcomes, limitations and source domains. Closing a browser saves the summary to conversation memory. The workspace displays up to 24 recent session cards. Older cards and cards from a previous chat remain in the archive. Summaries provide historical context only. Sign-in forms, screenshots and individual keystrokes stay out of the summary table. Deleting the agent removes its summaries.

### Memory Manager

Open **Memory** in an agent’s chat header. Saved entries, review suggestions and settings belong to that agent and its signed-in owner. The browser fetches them on demand with caching disabled. The app keeps one revisioned PostgreSQL profile per agent. An outdated edit returns HTTP 409. Use **Refresh** inside the panel to compare your draft with the latest version. If the entry was deleted or the conversation moved to another checkpoint, you can still copy your draft. Closing the panel discards unsaved text.

- **Saved** lets you add, search, edit, pin and delete up to 40 entries. Pin up to five for every chat request. The chat assessor and reply model receive up to 12 reviewed entries, ranked by pins, overlap with the current request, standing preferences or constraints, and recency. The latest request takes precedence over saved preferences, which take precedence over historical recaps. Memories cannot authorize actions. The profile is excluded from scheduled runs and direct browser model inputs.
- **Delete memory only** removes the selected entry. Older messages and recaps can still influence a reply. A later mention can generate a new suggestion.
- **Forget everywhere** also filters matches from this agent’s earlier messages, recaps, archived browser context and future suggestions. Matching pending suggestions disappear. Other matching saved entries stay visible as **Excluded from replies**. Original messages, existing checkpoints and browser records stay intact. A message you send now can still use the detail for that turn, and a reply already in progress may have read earlier context.
- **Review** holds up to 12 proposals. The existing checkpoint request may quote up to two short, complete statements from new user messages. Approve, edit or dismiss them. Editing a proposal can replace an older memory atomically. Correcting or removing an entry skips suggestions from queued checkpoints and the reply already in progress. The server filters common sensitive patterns and exact duplicates. Avoid entering secrets. A proposal never becomes a saved entry automatically.
- **Chat context** shows the current cumulative recap and any additional archived context. Correct or clear a completed recap while the agent is idle. A new conversation can share the preceding conversation’s checkpoint until its first reply. Editing that recap affects both. Earlier checkpoints and original chats remain available.
- **Settings** independently control saved memory use, suggestions and historical context. All three start enabled. Pausing historical context leaves the active transcript in use and keeps generating recaps. Clearing saved memories and proposals leaves original messages, recaps and browser results intact. Information there can still influence answers. Review the current recap or turn off historical context as needed.

Before confirming **Forget everywhere**, check the highlighted words and add up to five alternate phrases, one per line. Each phrase is a separate match. The server checks for all its significant words in any order, with limited spelling and language variants. Common words can exclude unrelated sentences and paraphrases can be missed. The filter uses salted word fingerprints stored in the agent’s profile without another model call. These fingerprints are private matching data, not encryption. Filters remain active after **Clear all** or a settings change and prevent saving matching text again. If an unfinished task contains excluded instructions, start a new conversation and restate its full requirements.

### AI workflow review

Ask questions directly in the saved agent's main chat. Use `/docs What is the attendance policy?` to require document evidence. A cited answer includes the filename, PDF page or passage number and a verified quote. The chat transcript retains the answer and quotes even if a document is later removed. Normal chat falls back to general answers if no evidence is found. The dedicated Knowledge dialog remains available.

For private multilingual search run `npm run ai:models` and install the vector schema on the intended database with `npm run db:migrate:knowledge-vectors`. Restart development. The downloaded MiniLM model enables local search automatically for the dev launcher. Set `KNOWLEDGE_LOCAL_SEARCH=1` on web and Python for separate services. Local search uses a separate 384-dimensional table and needs no embedding provider key. Explicit OpenAI search takes precedence. Tesseract on PATH enables OCR of scanned pages. Configure installed languages with `KNOWLEDGE_OCR_LANGUAGES`. See [AI release](docs/ai/RELEASE.md) for container setup.

Knowledge answers can pause for approval in a read-only LangGraph workflow. On an approved database, run `npm run db:migrate:knowledge-workflows` to verify or install the base knowledge and workflow tables. Enable `KNOWLEDGE_WORKFLOW_REVIEW=1` on web and restart. Reviews expire after ten minutes. The default path remains direct answering. The optional embedding provider can receive text before answer approval when vector search is enabled.

Use `npm run ai:quality`, `npm run ai:experiments` and `npm run ai:benchmark` for offline checks. The [AI release guide](docs/ai/RELEASE.md) covers service readiness, privacy, configuration, latency measurements, failure recovery and rollback.

### Standalone routine worker

The standalone Node service reuses the app's Inngest functions and routine executor. Build with `npm run build:worker`, retain production `node_modules` beside `build/`, and start with `npm run start:worker`. It serves `/health` and signed `/api/inngest` requests on port 3001 by default (`HOST` and `PORT` are configurable). The worker reads its process environment and does not load the app's local environment files.

The app owns scheduled execution by default. At production cutover, set `AEVLO_INNGEST_OWNER=worker` on **both** services and register **only the worker's** `/api/inngest` URL in Inngest. The app endpoint then returns 503. The app still saves schedules and publishes manual requests with its event key. The Docker worker claims queued occurrences, controls remote Steel through Playwright CDP, saves receipts, performs cleanup and handles configured reports. Interactive chat and live browser controls stay on the app.

The default schedule keeps seven functions and three minute crons. For request-based hosting, set `AEVLO_WORKER_SCHEDULE=compact` on the worker. This adds **Check for Due Worker Jobs** and changes the three scans to event triggers. One query every minute checks for due schedules, queued work, expired leases, pending deliveries and browser cleanup. An idle check opens no browser. The polling can keep a database or container warm. Re-sync the single registration after changing modes.

Production jobs also require a non-placeholder PostgreSQL URL and event key at startup. `/health` reports process liveness; `/ready` reports configuration readiness separately, using static issue codes and variable names. Readiness does not contact the database or providers and does not prove hosted registration. Provider advisories identify missing workload configuration; review model, Steel and connected-tool credentials for the routines you intend to enable.

For an isolated health smoke check, set `AEVLO_WORKER_JOBS_ENABLED=0` and start the built worker without credentials. Health reports `jobsEnabled: false`, and `/api/inngest` rejects requests; no database, provider or routine registration is loaded in this mode. This checks packaging and startup, rather than production execution.

Build the non-root Node 22 Steel image with `docker build --target cloud -t aevlo-worker:cloud .`. The default `docker build -t aevlo-worker .` also installs Chromium for hosts with a display. Supply secrets separately at runtime. The worker allows **1,200 seconds** for requests and shutdown. Configure a longer ingress timeout and, where supported, `--stop-timeout 1200` for controlled shutdown.

Preview Cloud Run deployment from PowerShell with `./scripts/deploy-worker-cloud-run.ps1 -ProjectId my-project -ImageTag (git rev-parse HEAD)`. Only `-Deploy` builds, pushes and creates or updates the service. The [release runbook](docs/worker-release.md) covers secret mappings, signed endpoint verification, the 10-second Cloud Run termination limit and rollback. Deploying the service does not change app ownership or sync Inngest.

Run `npm run smoke:worker-container` on a Docker host to verify the default image with jobs disabled on a random loopback port. The **Worker release checks** workflow also tests the cloud image with synthetic signed requests in both schedule modes and runs the complete migration chain against disposable PostgreSQL. It keeps the images on the runner and does not deploy production.

Stale-run reconciliation waits 20 minutes so a maximum-duration occurrence can finish browser work, cleanup and reporting. The scheduler's 15-minute lateness policy is unchanged. Steel requests a 20-minute session with an 18-minute provider inactivity timeout, retaining the three-minute close margin. The effective timeout returned by Steel remains authoritative when the account plan supplies a shorter lifetime.

Each occurrence has a 20-minute execution lease and an execution ID checked before dispatch and finish. Browser mutations commit a bounded intent record before calling the provider; acknowledgment must persist before another action. The journal stores action kinds and ownership tokens, without typed values, coordinates or executable replay arguments. A verified terminal browser receipt is saved before cleanup, and confirmed cleanup is saved afterwards. If the initial receipt save cannot be confirmed, cleanup preserves the session for review. Duplicate events leave live workers alone. After expiry, a confirmed browser-only receipt can settle without opening the browser again; unconfirmed actions, cleanup or delivery require review. Recovery never repeats an external action or closes a newer browser session.

Completed immediate browser replies offer **Make this a routine**. It reads the owned saved reply and opens the existing composer with its original task, selected provider and a public website origin. Review the website route, inputs, reporting tools and schedule, then enter the visible confirmation to require on future runs. Capture does not create or activate a routine; **Create** saves inactive. History disclosures show actual step results, browser source descriptions, recovery and reported integration-model token usage. Missing usage stays unknown. Private details and checkpoints expire after 72 hours on terminal runs, while occurrence tombstones remain.

### Browser setup

For browser execution, apply `drizzle/0006_normal_mercury.sql`, `drizzle/0008_steel_browser_sessions.sql` and `drizzle/0009_quiet_kabuki.sql` through your migration workflow. On an existing configured database, `npm run db:migrate:browser` installs the browser table, `npm run db:migrate:steel` adds the Steel session registry, and `npm run db:migrate:browser-routines` adds nullable task-lease columns and saved routine browser settings without changing old profiles, sessions, history or routine rows. The browser-routine installer verifies the reviewed migration and existing column definitions, and adds only missing columns on a repeat or partial run. These scoped manual installers do not populate Drizzle's general migration ledger; reconcile its tracking before a general migration runner attempts an already installed migration. The earlier Firecrawl migration remains historical and does not supply the Steel registry. A new database needs the full schema first. Add `STEEL_API_KEY` to an ignored environment file and restart the app. For local mode, install Chromium with `npm run browser:install` and set `BROWSER_LOCAL_ENABLED=1`. A hosted deployment runs Playwright on its host; opening a browser on the user's PC requires the app to run on that PC.

```sh
npm run db:migrate:browser
npm run db:migrate:steel
npm run db:migrate:browser-routines
npm run db:migrate:browser-cookies
npm run db:migrate:browser-closure
npm run db:migrate:routine-checkpoints
npm run db:migrate:website-monitors
npm run db:migrate:browser-summaries
```

`db:migrate:browser-cookies` verifies and installs only the new encrypted-cookie table and expiry index from `drizzle/0010_browser_session_cookies.sql`. It leaves existing browser, agent, routine and conversation tables unchanged. It is safe to repeat against the same schema and uses the same scoped manual migration approach described above; it does not update Drizzle's general migration ledger or regenerate earlier schema snapshots.

Run `npm run db:migrate:browser-closure` before using browser inactivity reporting on another deployment. It adds only the nullable closed-session identity and closure reason columns from `drizzle/0011_browser_closure.sql`, and is safe to repeat. The existing ten-minute idle policy retires the matching secure sign-in card, clears its credential fields and reports inactivity in chat. Manual stops and fixed session deadlines retain their own reasons. A portal that requires sign-in or CAPTCHA still gets the existing secure card with its CAPTCHA image and input.

Before deploying routine recovery, apply `drizzle/0012_routine_browser_checkpoints.sql` through your migration workflow or run the scoped `npm run db:migrate:routine-checkpoints` installer against the intended database. It verifies and adds the nullable execution ID, execution lease, browser checkpoint and history detail columns; repeat runs check the existing definitions. As with the other scoped installers, it does not populate Drizzle's general migration ledger. Local verification does not apply this schema to a configured production database.

Before deploying monitoring, apply `drizzle/0013_website_monitors.sql` or run `npm run db:migrate:website-monitors` against the intended database. The scoped installer verifies the reviewed SQL and existing definitions, adds only missing monitor schema, and preserves existing routine, conversation and browser data. It is safe to repeat and does not populate Drizzle's general migration ledger.

The fresh-database journal includes twenty migrations `0000`–`0019`, including cookie storage (`0010`), browser closure (`0011`), website monitors (`0013`), chat sessions (`0016`), memory profiles (`0017`), agent knowledge (`0018`) and knowledge workflows (`0019`). The optional vector store is installed separately by the hash-verified `db:migrate:knowledge-vectors` installer. Existing databases that already recorded `0012` will not receive newly listed earlier migrations automatically. Verify them with their scoped installers, and reconcile any manually installed schema with the migration ledger before switching to a general migration runner. No existing database tracking is rewritten by this source change.

Cookie captures use their capture-start time to prevent delayed writes from overwriting newer authentication. Logout and profile reset retain a non-secret removal timestamp for seven days, so an older pending capture cannot restore the removed login state.

Keep Inngest running with **Reconcile Steel Browser Sessions** registered. It reconciles up to two sessions per scan, using one session per durable step. Run `npm run browser:cleanup` for a manual batch. The app's Inngest route declares `maxDuration = 300` seconds. Long scheduled tasks require the standalone worker. Tool-only occurrences allow 50 seconds. Browser occurrences allow the saved duration plus 45 seconds for cleanup and, when connected tools are configured, 120 seconds for reporting. The maximum of 1,065 seconds fits within the standalone worker budget. A large backlog after an outage can outlast the early-close margin. The ownership registry survives agent deletion, keeps connection URLs out of storage, and retries failed closes. Creation uses owner-scoped metadata and one SDK attempt to avoid automatic duplicate sessions. A lost creation response is recovered only from matching ownership metadata. Unresolved creation remains fenced until its bounded lifetime has passed. Steel charges for browser time.

Steel browser status checks share a process-local snapshot for up to 30 seconds and coalesce simultaneous requests. Creation and close invalidate it, and durable ownership/closing checks still run before browser access. A throttled status request pauses further reads for one minute; it does not mark the browser closed or restart a website action. An interrupted initial status check retains the accepted browser for attachment retry. Explicit Close can still attempt an owned session's release during that pause. Provider rate, concurrency and account limits still apply across app workers.

Browser screenshot planning uses the same endpoint/key/model as chat by default. Optional `BROWSER_MODEL`, `BROWSER_BASE_URL`, `BROWSER_API_KEY` and `BROWSER_MODEL_API` overrides are documented in `.env.example`. The model must support screenshot input and JSON action output. Steel's proxy and automatic CAPTCHA-solving features are optional and disabled by this app (`useProxy: false`, `solveCaptcha: false`); enabling those provider features requires Steel's $10 account verification. The existing user-entered image CAPTCHA card also supports blocked scheduled sign-in handoffs. Unsupported verification requires browser takeover; routine work still needs a separate authorized occurrence.

The December 12 worker release-readiness checkpoint passed the full automated suite: **1,447 passed, 15 optional checks skipped, and no failures**. TypeScript and changed-file ESLint also passed. This local receipt covers the readiness checks, container-smoke command regressions, migration manifest and existing routine recovery tests. Actual Docker image execution and the fresh PostgreSQL migration chain are checked separately by **Worker release checks**; intended-database application, hosted registration and live Steel acceptance remain production release gates.

The earlier browser-routine implementation was covered by the historical December 9 full-suite result: 1,260 passed, 15 optional checks skipped, and no failures. Changed-file lint and app-source TypeScript also passed at that checkpoint; its final production build was unverified. This receipt predates the standalone worker and saved website bindings and does not establish the complete Milestone 2 release gate. The slow HTTP 524 regression ran red under the old admission budget and green after expansion. Earlier December 7 and 8 receipts remain historical evidence with their original scopes.

The 13:14 IST scheduled run failed HTTP 524 after about 3.9 minutes, without retry before budget expansion. The 13:32 run produced a Steel CAPTCHA card (200, 2,637 bytes) after the reviewer manually opened the login modal; autonomous modal opening is unverified. The card expired and the session closed before submission; login POST returned stale 409 with no website submission. The reviewer opened login in a fresh session and queued an explicit Run now.

That manual run started at 13:45:08 IST on December 8 and ended at 13:49:57 IST, succeeded after user login, and verified personalized GLA Student Corner at `/Home/Index`. It overlapped the user's chat and legitimately held the shared fence, causing busy responses; the reviewer acknowledged the interference. Terminal routine cleanup closed the browser; the schedule was inactive with no next run. Attendance extraction and the live post-submit observation UI remain unverified; a final production build remains unverified. Earlier live results are preserved in [Milestone 2 verification](docs/sections/browser-routines-verification-2026-12-07.md).

Steel verification on December 6, 2026: the full suite passed with four parallel workers, **907 passed and 12 optional checks skipped**. TypeScript, ESLint and the production build passed. Live API and app-runtime probes verified CDP control, viewer access, synthetic sign-in and extraction, screenshots, reconnection, and cookies/local storage restored after explicit Close and reopen. Close confirms Steel's terminal release and the exact profile writer's `READY` state. A reloaded pending Close retains the owned session identity so Stop remains available while other actions are disabled. GLA's supplied URL opens, but its initial page hides the login form; full authenticated attendance extraction and long-term website session expiry remain unverified. [Steel verification details](docs/sections/steel-browser-migration-verification-2026-12-06.md) records the evidence and limits.

Historical Firecrawl milestone 1 verification on December 6, 2026: the complete suite passed with four parallel workers (`node --test --test-concurrency=4 tests/*.test.mjs`), with 851 tests passed and 12 optional checks skipped. Lint, typecheck and the production build passed. A live Firecrawl runtime test verified navigation, extraction, screenshot capture, cookie/local-storage reuse after explicit close and reopen, fresh-profile reset, and confirmed closure of both test sessions. These results do not establish Steel behavior. Website-specific login expiry and the full GLA agent workflow still need separate verification.

The historical December 6 Firecrawl usage-limit follow-up passed 877 tests with 12 optional skips, plus lint, typecheck and the production build. Its focused regressions cover status throttling, cross-worker cache freshness, accepted-session retry, insufficient credits, owned Close and cancellation. No paid Firecrawl sessions were created for that investigation; actual provider limits still apply.

## Product presentation

Open [localhost:3000/presentation](http://localhost:3000/presentation) for the interactive walkthrough. Its sample actions use authored content and only update the presentation. Arrow keys navigate slides; **G** opens the slide map, **N** opens presenter notes, and **F** toggles full screen.

To generate the offline version:

```sh
npm run presentation:export
```

The export writes [output/aevlo-presentation.html](output/aevlo-presentation.html) with its scripts, styles and fonts embedded. Download and open the HTML in a browser; it does not need the development server or an internet connection.

## Development checks

```sh
npm test
npm run lint
npm run typecheck
npm run build
```

Run the production build with `npm start`.

The 2026-11-30 checkpoint passed **451 automated tests**, with 11 optional checks skipped, plus TypeScript, lint and a Next.js 16.4.6 production build. Twelve live PostgreSQL checks verified agent ownership, routine management, nested transactions, concurrent execution, chat retention, continuation receipts and isolated migration fixtures. The chat-history check passed on a focused rerun after one connection drop. The app's actual saved-agent query also succeeded through the Neon WebSocket driver.

Optional database checks use `AEVLO_DATABASE_TEST=1`, `AEVLO_ROUTINE_DATABASE_TEST=1` or `AEVLO_CHAT_HISTORY_DATABASE_TEST=1` with a configured database. Their fixtures are rolled back or removed from isolated generated schemas. Local Inngest and the app's registration endpoint responded successfully; production registration and real connected-service delivery require separate verification. Detailed reference and verification notes remain local.

## Third-party notices

Third-party UI code and fonts retain their respective licenses and attribution. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
