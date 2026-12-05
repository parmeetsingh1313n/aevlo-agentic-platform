# Aevlo Agentic Platform

Aevlo is an early-stage workspace foundation for AI agents, connected tools, and everyday routines.

**Development assisted by [Claude Code](https://claude.com/claude-code)** for implementation, testing, and repository maintenance. Claude Code is a development tool here, not an application runtime integration.

## What's included

- Branded home, sign-in, and sign-up pages.
- Google and GitHub OAuth sign-in with database-backed user profiles and safe callback handling.
- Light/dark themes, local typography, and responsive layouts.
- A protected workspace, signed-in account menu, database-backed agent creation, and owner-scoped saved-agent navigation.
- Responsive agent chat with a multiline composer and General, Tools, Schedule, History, and Settings panels.
- Saved agent configuration with explicit Save, inline validation, draft protection, and recovery from conflicting edits.
- Authenticated Agent SDK conversations using `gpt-6.1-sol` through FreeGG's Responses endpoint, with thinking, retry, Stop, and fresh-message controls after errors.
- A choice before each new action task: act automatically, local Playwright, or cloud Browserbase, with per-agent saved browser profiles and a Browser panel for login and takeover.
- Persisted Composio integration selection, account authorization links, verified status, and explicit account disconnection for seven initial services.
- Guided questions with selectable answers and custom text when a missing detail changes the result.
- Routine drafts with validated local schedules and inline integration suggestions using the existing enable/connection workflow.
- Explicit routine saving, durable Schedule entries, reviewed updates, confirmed activation/deactivation and exact deletion.
- Interactive example routines with one-shot auth previews, homepage playback controls, and reduced-motion support.
- PostgreSQL/Drizzle persistence and Inngest background execution for saved routines.
- Saved conversations, restored structured replies, searchable routine execution logs, and routine results in chat, with a three-day history window.
- An interactive product presentation with diagrams, sample workflows, presenter notes, keyboard navigation, and a standalone HTML export.
- Automated checks for theme contrast, homepage entry points, schema shape, font integrity, and local setup.

## Project status

The workspace supports saved configuration, Composio integrations, guided questions, routine proposals, reviewed routine management and background execution. Each agent has one owner-scoped PostgreSQL conversation, reload restoration, a History tab and routine results in chat. Revision checks prevent stale tabs from overwriting messages; request identities and atomic appends protect concurrent chat and routine results. The three-day window retains complete conversation turns within message and size bounds. Routine definitions require explicit Create/Update, and new records remain inactive. Marketplace expansion and production deployment remain planned work.

Successful Google or GitHub sign-in saves a profile in PostgreSQL's `users` table. Repeat sign-ins update the same email's profile without creating duplicate rows. Sessions use JWTs; OAuth tokens are not stored in this table.

Sign-in opens `/workspace` by default. `/workspace/create-agent` saves the agent's name, DiceBear avatar, and optional instructions to PostgreSQL, then opens its owner-protected `/workspace/[agentId]` page. Saved agents appear in the sidebar.

The agent page includes a persistent configuration editor. Edit the name, DiceBear avatar, and combined instructions/description, then choose **Save changes** to persist them. The form preserves newer typing during saves, keeps drafts on failure, and offers recovery when another session changes the agent. Ctrl/Cmd+S also saves. Unsaved edits are protected during navigation.

Example conversations are labeled and excluded from saved/model history. The authenticated chat endpoint loads the owner's saved name and instructions before calling the configured model through the Agent SDK. Save instruction changes before chatting. Messages, guided answers, routine proposals and integration suggestions restore from PostgreSQL when the agent opens or reloads. Unsaved composer text and local card edits remain browser drafts; restoring a proposal does not save its routine definition. **New conversation** clears saved chat with a revision check. Saved routines restore separately in Schedule; Create/Update performs the explicit persistence request. You can send a fresh message after an error. **Stop** requests cancellation of the current run; typing a correction enables **Stop and send**, which waits for confirmed cancellation before submitting the correction. A gateway timeout retains the request identity so Stop can still target unfinished work. Failed or incomplete Stop keeps the draft and blocks another run until cancellation is confirmed. Check any already-submitted action's result before repeating it.

**Tools** opens on the connected-account inventory. Choose **Manage integrations** to view the catalog, enable a service or recover account access. Enabling saves the selection immediately; choose **Connect**, then **Authorize** when consent is needed. An existing active account becomes ready without another consent link. Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit are included. The app checks status when you return and while authorization is pending; **Refresh** remains available. Unknown status offers refresh and a deliberate Connect choice without claiming consent. **Disconnect** explains the shared-account consequence and removes the matching account connection after confirmation, retaining the agent's enabled preference. Another authorized account can leave the toolkit Connected.

In **Schedule**, inspect saved instructions and local schedules, choose **Edit** to prepare a reviewed chat update, and confirm activation/deactivation or deletion. An identical create/update replay is safe, and a conflicting version requires reviewing the latest saved row. Activating makes future automatic occurrences eligible. **Run now** requests one immediate occurrence after confirmation while preserving the scheduled next run and active state. Minute discovery allows up to 15 minutes of lateness and skips older missed occurrences. Duplicate events and lost replies reuse durable run identities. An uncertain result requires checking the connected service before repeating the work.

In **History**, inspect manual and scheduled runs, filter by status, search loaded results, expand full output/error details and load earlier entries. Terminal routine results also appear in chat with the routine name and time, including routines that deliver elsewhere. These entries are display-only and excluded from model input. Expired terminal log payloads are scrubbed while minimal occurrence identities remain to prevent old work from executing again. Unfinished runs remain visible until they settle.

The same controls appear on chat suggestions and share their request state with the Tools tab. For an immediate task, the agent first asks for missing details. Sending email requires the recipient address and actual message or strategy details. When account access is the remaining blocker, the waiting task automatically continues once every required integration is verified ready; no additional “continue” message is needed. A single-use server receipt preserves the original request and answers and prevents duplicate continuation. **Cancel waiting task**, a new request, or a new conversation cancels pending work. Connection-only requests and routine drafts keep their existing deliberate controls. If a disconnect or dispatched action has an uncertain result, verify it before trying again.

Manual routine execution and receipt lookup use authenticated, owner-scoped APIs. Production use also requires real service configuration and a securely generated authentication secret.

## Browser tasks

Before a new immediate action such as checking availability, filling a form, sending a message, or making an authorized booking, chat asks how to run it. **Act automatically** lets the agent choose connected tools or an available Playwright or Browserbase browser. **Local Playwright** uses the computer hosting this app. **Cloud Browserbase** uses a remote browser with a live view. When the task needs website work, the agent launches the chosen browser and drives it within the supplied task details. Missing details and login takeover retain that choice for the unfinished task. A different task asks again. Explanations do not need a method choice.

Open **Browser** from the chat header or the configuration preview to inspect either provider. The agent starts browsers for website tasks after method selection in chat. The panel shows status and an existing session's preview or live view; it lets you navigate, stop the browser, refresh status, or reset its saved profile. **Reconnect live view** repairs a missing or stale Browserbase viewer without resetting the profile. Local takeover happens in the separate Playwright window; cloud takeover happens in the live view. Website profiles are separate for each agent and provider. Stopping or the ten-minute idle timeout keeps the profile; **Reset profile** confirms removal of its saved logins. Browserbase requests a thirty-minute session lifetime; a later task can start a new session with the saved context. Browser work currently runs from interactive chat; scheduled routines use connected integrations. Playwright and Browserbase are the only active browser providers, and the workspace has no VM Desktop entrypoint. Legacy desktop APIs, runtime files and saved data are retained separately.

For a search task such as GLA8085, the browser opens the initial Google search directly, then gives the planner the actual page text and observed links. A supplied safe portal URL opens directly. Ambiguous website choices can appear as selectable questions. When a recognizable sign-in form is visible, the dedicated sign-in card collects the username and password and fills that form through the browser. Supported image CAPTCHAs appear in the same card: enter the visible text, and the app fills all three fields and submits once. Credentials, CAPTCHA images and answers stay out of chat history and model planning. The app checks the sign-in result and continues after verification. OTP, interactive verification and unsupported CAPTCHAs require takeover in the browser, followed by **continue** in chat. An unsupported or changed sign-in form also requires browser review.

Selecting Playwright or Browserbase skips unrelated integration discovery. Browser results return directly from a validated receipt, and login or verification pauses preserve the unfinished task and its selected method. A safe **Retry** reuses the saved method and original instructions without adding another selection message. Stale requests and uncertain action outcomes cannot dispatch again. Local Playwright uses its own saved Chromium profile per agent; it cannot select an existing personal Chrome profile.

The default provider is now FreeGG's Responses API with `gpt-6.1-sol`. Live FreeGG compatibility and the resumed GLA portal sign-in/attendance test are pending; changing providers alone does not establish end-to-end success. Assessment allows five minutes, each browser planning response three minutes, browser work fifteen minutes, and the executor sixteen minutes. Assessment/planner output budgets are 4096/8192 tokens. The chat route declares twenty-two minutes within a twenty-three-minute pending-history lease, subject to deployment platform limits. Active cancellation runs in the app process; PostgreSQL request checks prevent cancelled late results from overwriting saved chat. Cancellation across multiple server processes is not guaranteed. [December 4 Step/Kimi verification](docs/sections/step-kimi-browser-chat-verification-2026-12-04.md), [MiniMax-M4 verification](docs/sections/minimax-m4-model-verification-2026-12-03.md), [auto model verification](docs/sections/auto-model-verification-2026-12-03.md), and [browser pipeline verification](docs/sections/browser-pipeline-verification-2026-12-03.md) preserve earlier provider results. Current progress is recorded in [the verification ledger](docs/progress.md).

## Stack

Next.js 16 · React 19 · TypeScript · Tailwind CSS 4 · shadcn/Base UI · NextAuth · Drizzle ORM · PostgreSQL · OpenAI Agents SDK with `gpt-6.1-sol` · Composio · Playwright · Browserbase · Inngest

## Run locally

Use Node.js **22.22.3 or newer** and npm. The installed Composio core package is ESM-only.

```sh
npm ci
node scripts/local-environment.mjs
npm run dev
```

Open [localhost:3000](http://localhost:3000).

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
| FreeGG agent chat and scheduled routines | `AGENT_API_KEY` (server-only; legacy `NEW_API_KEY` also accepted) |
| Composio tools | `COMPOSIO_API_KEY` (server-only; individual app consent is separate) |
| Local Playwright | `BROWSER_LOCAL_ENABLED=1`, then `npm run browser:install` |
| Cloud Browserbase | `BROWSERBASE_API_KEY` and `BROWSERBASE_PROJECT_ID` (server-only) |
| Inngest cloud | `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` |

Add `AGENT_API_KEY=your-provider-key` to an ignored `.env` or `.env.local` and restart `npm run dev`. The SDK reads the key when a chat request runs and also accepts the earlier `NEW_API_KEY` name when `AGENT_API_KEY` is unset or blank. Chat, task assessment and scheduled routines default to `gpt-6.1-sol` at `https://freegg.app/v1/responses`; use `AGENT_BASE_URL=https://freegg.app/v1`, `AGENT_MODEL=gpt-6.1-sol` and `AGENT_MODEL_API=responses` for explicit configuration. A copied `/responses` endpoint is normalized to its base URL. Legacy providers can explicitly select `AGENT_MODEL_API=chat_completions` with their own base URL and model; there is no automatic endpoint fallback. These values and the key are server-only. `AGENT_API_KEY1` remains unused by this endpoint. OpenAI tracing is disabled, Responses storage is disabled, and the provider receives the saved instructions and current conversation history for each request. A missing key leaves chat unavailable with a configuration message while the rest of the workspace remains usable.

Add `COMPOSIO_API_KEY=your-composio-key` to an ignored `.env` or `.env.local` and restart the server for tool connections. The key is resolved only in server requests. Account authorization remains an interactive step for each required service. Tool retrieval uses `@composio/core` 0.32.0 and a native Agents SDK bridge; the incompatible older Agents provider adapter is not forced into the dependency tree.

Add OAuth credentials to `.env.local`, restart the development server, and register these local callback URLs with the corresponding provider:

- `http://localhost:3000/api/auth/callback/google`
- `http://localhost:3000/api/auth/callback/github`

Set `DATABASE_URL` in an ignored `.env.local` or `.env` file, or export it in your shell. The database scripts load the app's development environment before Drizzle starts, replacing inherited example placeholders while preserving real shell overrides. Connected database commands report missing or example credentials directly instead of starting Studio against a fallback database. Restart Studio after changing these settings. Apply the schema with `npm run db:push` before testing OAuth sign-in.

The app connects to Neon (`*.neon.tech`) through its official WebSocket driver on port 443, including interactive transactions and row locks. Other PostgreSQL hosts use the TCP driver. A Neon `CONNECT_TIMEOUT` on port 5432 can occur even when the database is healthy and accessible on port 443; Drizzle Studio and schema commands still require their own direct PostgreSQL connection.

`drizzle/0001_agent_tools_and_routines.sql`, its snapshot and journal preserve the generated tools/session/routines schema. The existing configured database was inspected and strict verbose push reported **No changes detected**. Generating a migration does not apply it to a database or establish that an existing database's migration ledger has been populated.

```sh
npm run db:generate
npm run db:push
npm run db:studio
```

Only run database commands after configuring the intended database. Chapter 14 adds `drizzle/0003_scheduled_routine_runs.sql`; Chapter 15 adds `drizzle/0004_agent_chat_history.sql`, with their snapshots/journal entries. The additive schemas are present in the configured database, with existing agent/routine data preserved; a new database needs the schema before execution. For local jobs, run `npm run inngest:dev` alongside the app. Local Inngest does not need cloud credentials. Verify registration of **Discover Due Routines**, **Execute Saved Routine** and **Prune Expired Agent History**. Cleanup runs daily at 03:00 UTC; read-time retention hides expired payloads before cleanup. Registration alone does not establish completed delivery.

### Browser setup

For browser execution, apply `drizzle/0006_normal_mercury.sql` through your migration workflow, or use `npm run db:migrate:browser` for the additive browser table on an existing configured database. A new database needs the full schema first. Install Chromium with `npm run browser:install`, enable local mode in `.env.local`, and restart the app. A hosted deployment runs Playwright on its host; opening a browser on the user's PC requires the app to run on that PC. Browserbase needs both server credentials and supports saved contexts. Browser screenshot planning defaults to the same FreeGG Responses endpoint/key/model as chat; optional `BROWSER_MODEL`, `BROWSER_BASE_URL`, `BROWSER_API_KEY` and `BROWSER_MODEL_API` overrides are documented in `.env.example`. The selected route must support screenshot input and JSON action output.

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
