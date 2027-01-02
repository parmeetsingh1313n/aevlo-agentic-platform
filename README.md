<p align="center">
  <img src="app/icon.svg" width="68" height="68" alt="Aevlo mark" />
</p>

<h1 align="center">Aevlo Agentic Platform</h1>

<p align="center">
  A workspace for building AI agents, using connected services and browsers, and scheduling reviewed work.
</p>

<p align="center">
  <a href="https://github.com/parmeetsingh1313n/aevlo-agentic-platform/actions/workflows/ai-quality.yml"><img src="https://github.com/parmeetsingh1313n/aevlo-agentic-platform/actions/workflows/ai-quality.yml/badge.svg?branch=main" alt="AI quality checks" /></a>
  <a href="https://github.com/parmeetsingh1313n/aevlo-agentic-platform/actions/workflows/worker-release.yml"><img src="https://github.com/parmeetsingh1313n/aevlo-agentic-platform/actions/workflows/worker-release.yml/badge.svg?branch=main" alt="Worker release checks" /></a>
  <img src="https://img.shields.io/badge/Node.js-22.22.3%2B-339933?logo=node.js&logoColor=white" alt="Node.js 22.22.3 or later" />
  <img src="https://img.shields.io/badge/Python-3.12--3.13-3776AB?logo=python&logoColor=white" alt="Python 3.12 or 3.13" />
</p>

## What is Aevlo?

Aevlo is an owner-scoped AI agent workspace. Create agents with their own instructions and history, give them access to selected integrations, work with documents in the main chat, and turn reviewed tasks into scheduled routines.

The application is built around durable records and explicit access boundaries. Agents, knowledge documents, browser sessions, routine definitions and execution results are scoped to their owner. Connecting an account, saving a routine or confirming a browser action stays visible in the product workflow.

## Contents

- [Capabilities](#capabilities)
- [Architecture](#architecture)
- [Technology](#technology)
- [Run locally](#run-locally)
- [Configuration](#configuration)
- [Development checks](#development-checks)
- [Security and release status](#security-and-release-status)

## Capabilities

| Area | What it does |
| --- | --- |
| Agent workspace | Create agents, edit saved instructions, chat, restore conversations and inspect run history. |
| Knowledge in chat | Upload PDF, Markdown and text files. Ask questions in the main chat, use `/docs` to restrict an answer to uploaded files, and keep source citations with the conversation. |
| Browser work | Use local Playwright or a Steel cloud browser. Inspect pages, keep a session for secure sign-in or verification, and review the resulting session summary. |
| Integrations | Select and authorize supported services through Composio. The initial catalog includes Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit. |
| Routines | Save reviewed instructions and schedules. New routines start inactive. Inngest runs eligible occurrences and records durable results. |
| Website monitors | Configure read-only checks with five change rules, review a baseline, and inspect check history. Gmail and Slack notifications are optional. |
| Python AI service | Handle task assessment, monitor evaluation, bounded document parsing, optional embeddings and citation-checked knowledge answers. |

## Architecture

```mermaid
flowchart LR
    U[Browser] --> APP[Next.js application]
    APP <--> DB[(PostgreSQL)]
    APP <--> AI[Private FastAPI AI service]
    APP --> MODEL[Configured model provider]
    AI --> MODEL
    APP --> TOOLS[Connected services through Composio]
    APP --> BROWSER[Local Playwright or Steel]
    APP --> JOBS[Inngest]
    JOBS --> WORKER[Next.js route or optional Node worker]
    WORKER --> DB
    WORKER --> BROWSER
    WORKER --> TOOLS
```

Next.js owns authentication, agent ownership, database transitions, integration permissions and browser execution. The Python service receives bounded requests for selected AI work. It does not own the application database or receive browser credentials and connected-account authority.

## Technology

- **Web:** Next.js 16, React 19, TypeScript, Tailwind CSS 4, Base UI and shadcn components
- **AI:** Python 3.12/3.13, FastAPI, Pydantic, LangGraph, ONNX Runtime and the configured Responses API provider
- **Data:** PostgreSQL, Drizzle ORM and optional pgvector stores
- **Execution:** Inngest, Playwright, Steel and Composio
- **Quality:** Node test runner, pytest, Ruff, ESLint, TypeScript and GitHub Actions

## Run locally

### Prerequisites

- Node.js **22.22.3 or later** and npm
- Python **3.12 or 3.13** and [uv](https://docs.astral.sh/uv/)
- PostgreSQL for sign-in, saved agents, chat history, knowledge and routines

### Start the app

```sh
git clone https://github.com/parmeetsingh1313n/aevlo-agentic-platform.git
cd aevlo-agentic-platform
npm ci
npm run ai:setup
node scripts/local-environment.mjs
```

The environment script creates an ignored `.env.local` with a fresh local authentication secret and preserves an existing file. Add your local database URL and, for model-backed chat, your server-side model key to `.env.local`:

```dotenv
DATABASE_URL=postgresql://postgres:your_password@localhost:5432/aevlo
APIXU_API_KEY=your_server_side_provider_key
```

For a **new local development database**, install the current schema and start Next.js:

```sh
npm run db:push
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). During local development, `npm run dev` starts the private Python service on loopback automatically. A model key is needed for AI-generated answers and tasks. Some screens can be previewed without a configured database, but authentication and saved product workflows require PostgreSQL.

Use `npm run db:push` only for a fresh local database. For an existing or production database, verify the migration history and use the documented release process in [AI release guide](docs/ai/RELEASE.md).

### Run scheduled jobs locally

Start this in a second terminal when testing routines and background jobs:

```sh
npm run inngest:dev
```

The local Inngest dashboard is available at [http://localhost:8288](http://localhost:8288).

## Configuration

See [.env.example](.env.example) for the full list. Keep credentials in ignored environment files or your deployment's secret manager. Never add secrets to `NEXT_PUBLIC_` variables.

| Capability | Configuration |
| --- | --- |
| Sign-in and sessions | `NEXTAUTH_URL`, generated `NEXTAUTH_SECRET`, and `DATABASE_URL` |
| Google or GitHub OAuth | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |
| Chat, browser planning, routines and knowledge answers | `APIXU_API_KEY` on web, worker and Python for `gpt-6.2-sol` at `https://apixu.online/v1/responses` |
| Connected integrations | `COMPOSIO_API_KEY`, followed by the user's separate service authorization |
| Cloud browser | `STEEL_API_KEY` |
| Local browser | `BROWSER_LOCAL_ENABLED=1`, then `npm run browser:install` |
| Hosted Inngest | `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` |
| Separate Python process | `AI_SERVICE_URL` and the same random `AEVLO_AI_TOKEN` on the app and service |

OAuth callback URLs for local development are:

- `http://localhost:3000/api/auth/callback/google`
- `http://localhost:3000/api/auth/callback/github`

### Knowledge search

Knowledge retrieval works without an embedding API key. With the default vector flags off, the app uses lexical retrieval. For local semantic search, download the multilingual MiniLM model and install the isolated vector tables:

```sh
npm run ai:models
npm run db:migrate:knowledge-vectors
```

Enable `KNOWLEDGE_LOCAL_SEARCH=1` for the web and Python processes when running them separately. Local embedding runs on CPU and keeps embedding generation on the local service.

OpenAI vector search is a separate opt-in. Set `KNOWLEDGE_VECTOR_SEARCH=1` and `KNOWLEDGE_EMBEDDING_KEY` on the Python service after installing the vector schema. This sends document chunks and search queries to OpenAI and may incur charges. The answer provider still receives the selected question and retrieved passages so it can produce an answer.

## Development checks

```sh
node --test --test-concurrency=4 tests/*.test.mjs
npm run typecheck
npm run lint
npm run ai:test
npm run ai:lint
npm run ai:smoke
```

Useful focused commands include `npm run ai:eval` for the offline routing baseline, `npm run ai:quality` for synthetic release checks, `npm run ai:experiments` for offline memory and role experiments, and `npm run ai:benchmark` for local synthetic measurements. These checks do not establish live provider quality or production acceptance.

## Security and release status

- Browser sign-in and verification use a secure user handoff. Aevlo does not bypass CAPTCHA or other site verification.
- Connected accounts require explicit authorization. Optional vector providers can receive document content, so choose local or remote embedding settings deliberately.
- Knowledge answers are read-only and cite passages selected from the signed-in owner's current agent documents.
- The LangGraph knowledge review flow is opt-in. Approval applies to sending the selected question and passages to the answer provider.
- MCP server and client work is intentionally deferred. Semantic-memory and multi-agent work remains experimental and offline.
- Local checks, Dockerfiles and CI workflows are present. Hosted deployment, live provider quality and production acceptance remain separate release gates.

Read the [AI roadmap](docs/ai/ROADMAP.md), [implementation progress](docs/ai/PROGRESS.md) and [release guide](docs/ai/RELEASE.md) for milestone status, migration details, privacy notes and operational limits.

## License and notices

Third-party UI code and fonts retain their respective licenses and attribution. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). No root-level license file is currently included.
