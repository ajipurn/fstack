# Fstack Starter

A Rust API (Axum, SQLx on MySQL, [genai](https://github.com/jeremychone/rust-genai) for the
model) and a React dashboard. Ask the agent a question: it answers with tools, waits for
your approval before it saves anything, and records every model call's tokens, cost and
latency. Providers, prices and the agent's prompt are set in the dashboard.

## Start locally

Requires Rust 1.94+, Bun, and MySQL 8.

`make help` lists the tasks. They wrap the `bun run` scripts in `package.json`; on Windows,
run those directly (`bun run db:migrate`, `bun run dev`).

1. `make setup` if dependencies haven't been installed. fstack writes `backend/.env` with a
   fresh `APP_ACCESS_KEY` when it creates the project.
2. `make db-up` starts MySQL with Docker Compose, with root's password from
   `APP_DATABASE_URL` in `backend/.env` (`DB_ROOT_PASSWORD` wins when set), never a default
   like `root`. `fstack new` put there the `DB_ROOT_PASSWORD` you exported, or one you typed
   or it generated. In a fresh clone, copy `backend/.env.example` to `backend/.env` and put
   a password after `root:` there: `make db-up` refuses to start MySQL without one. On
   Windows, set `DB_ROOT_PASSWORD` to that password and run
   `docker compose up -d --wait mysql`. If a MySQL already listens on 127.0.0.1:3306,
   `make db-up` leaves Compose alone and the project uses that one. For a MySQL elsewhere,
   point `APP_DATABASE_URL` at it and skip this step.
3. `make migrate` creates the database if it's missing, applies the migrations, and seeds:
   the prompts in `backend/prompts/*.md` and the model prices from models.dev.
4. `make dev` starts the API on :8710 and the dashboard on http://127.0.0.1:5710. Sign
   in with `APP_ACCESS_KEY`. The API doesn't reload on its own: restart `make dev`
   after changing Rust code or `backend/.env`.
5. **Configure → Providers → Add provider**: pick OpenAI, Anthropic, Gemini, Bedrock,
   Workers AI or Microsoft Foundry, paste the key, and Load models. Then pick the provider
   and a model on the **Agent** page and ask.

Scripts and other services call the API with `Authorization: Bearer <APP_ACCESS_KEY>`:

```bash
curl -H "Authorization: Bearer $APP_ACCESS_KEY" http://127.0.0.1:8710/api/usage/summary
```

## The dashboard

**Agent** picks the provider and model new runs use (for everyone in the workspace), takes a
question and lists the latest runs; a run's page shows its answer, the provider, model and
prompt version it ran on, every recorded step and what it cost, and asks you to approve or
reject a tool call when the run waits for one. **Usage** shows spend, requests, tokens and
latency over 7, 30 or 90 days, per day and per model, with every request below.
**Configure** has Providers, Models & pricing, Prompts, and Layout, which puts the
navigation on top or in a sidebar, for everyone who signs in. The header shows whether
the agent workers are up: a dot that pulses while they are, with the queued and running
runs in its tooltip. Light and dark mode are in the account menu.

## Providers

A provider is a connection to a model API (`master_providers`). Its key is encrypted with
AES-256-GCM under `APP_ENCRYPTION_KEY` (the row's id as associated data) and never sent
back to the browser: the dashboard shows a hint such as `sk-••••wxyz`. A stored key is only
sent to the kind and base URL it was saved for, so changing either asks for the key again.
Saving a provider tests it: the API asks the provider for its model list, which costs no
tokens, and keeps the list for the model pickers.

| Kind | Endpoint | Key |
| --- | --- | --- |
| OpenAI | `api.openai.com`, or any OpenAI-compatible base URL (Ollama, vLLM, OpenRouter…); Responses (the default for OpenAI) or Chat Completions. A model that takes function tools only on Responses, as gpt-6-luna does while it reasons, is sent there by itself | API key (optional for local servers) |
| Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1`, models from the account's catalog | API token |
| Microsoft Foundry | `https://<resource>.openai.azure.com/openai/v1` (GPT, DeepSeek, Grok…) or `https://<resource>.services.ai.azure.com/anthropic` (Claude); type the deployment names, which a key can't list | resource key |
| Anthropic | `api.anthropic.com` | API key |
| Google Gemini | `generativelanguage.googleapis.com` | API key |
| Amazon Bedrock | Converse in a region, or Mantle (Bedrock's OpenAI-compatible endpoint) | Bedrock API key |

The Rust template reaches Bedrock with a **Bedrock API key** only: genai sends it as a bearer
token. It can't sign requests with AWS access keys, a profile or the default credential
chain, which the default and TypeScript templates can use. Bedrock's model list comes
from its control plane with the same key.

Set `APP_ENCRYPTION_KEY` (32 bytes as hex or base64; `fstack new` writes one, `openssl rand
-hex 32` makes another). Production refuses to start without it; elsewhere a key in
`backend/.data/encryption.key` stands in, created on first use and ignored by git. Keep the
key: changing it makes the saved keys unreadable, and you enter them again.

## Prompts

The agent's instructions are the `agent` prompt: its system text, and a user template in
which `{{question}}` is what the person asked. Configure → Prompts versions it: a draft
autosaves, publishing makes an immutable version stamped with a SHA-256 digest of its
text, and the active version is what new runs use; activating an older one rolls back. A
run keeps the version it was queued with, and every model call records the version and its
digest. Prompts of your own live here too, for code that needs them.

`backend/prompts/*.md` holds prompts as files: `---` front matter (`key`, `name`,
`description`), then `<!-- system -->` and `<!-- user -->` sections. `make migrate` turns a new
file into a published, active v1, and a changed file into a draft to review and publish in
the dashboard (it leaves a prompt alone when it already has a draft).

## How the agent works

Each question is a run in `trans_agent_runs`, worked on by agent workers inside the API
process (`APP_AGENT_WORKERS`, 2 by default).

- **Durable.** Every model turn and tool call is a step whose result is written to the
  run's journal (`trans_agent_steps`). A worker that picks a run up replays the journal
  from the top, so after a crash, restart or deploy the run carries on from the first step
  without a row, and no model turn is asked (or billed) twice. A run whose worker stopped is
  picked up again once its 45-second lease runs out.
- **Approval.** `save_note` waits for a person: the run stops as `waiting`, the dashboard
  shows Approve and Reject, and the decision becomes a step of its own.
- **Retries.** A model request is tried up to three times when the provider answers 429 or
  5xx. Other errors, and requests that time out after two minutes, fail the run.

Add a tool in `backend/src/tools.rs`: its definition, whether it needs approval, and what it
does. Make tools that change something safe to run twice, as `save_note` is: a worker can
stop after the work but before the step is recorded.

## Usage and pricing

`trans_llm_calls` holds one row per provider request, successful or not: provider, model,
prompt version and digest, tokens (input, cached input read and written, output), cost, the
rates it was priced at, and latency. It never stores prompts, answers or keys.

Prices come from [models.dev](https://models.dev) (USD per million tokens, with context
tiers), kept in `master_model_prices` for the catalogs in use: the first-party ones plus
each provider's (its pricing catalog, which defaults from its kind and URL). Saving a
provider loads a catalog that isn't there yet; Configure → Models & pricing → Sync reloads
them all. **Set a price** there for a model models.dev doesn't list (a local model, a
Foundry deployment) or one you pay another rate for: a sync keeps it. A call is priced when
it's made and keeps that cost: history is never re-priced. A call whose model has no price
shows as unpriced, never $0.

## Checks and migrations

- `make check` runs rustfmt, clippy and the Rust tests, then oxlint, the frontend
  tests and the production build (which type-checks it).
- Set `TEST_DATABASE_URL` (a `mysql://` URL whose user may create databases) to add the
  MySQL integration test: it creates a database of its own, runs the API and the workers
  against a scripted model, and drops the database.
- **From `APP_LLM_*`**: projects from before Configure → Providers set the model in
  `backend/.env`. `make migrate` applies `20261205051816_configure.sql` (it adds tables and
  columns and keeps every row) and, when the project has no provider yet, turns
  `APP_LLM_MODEL`, `APP_LLM_API_KEY` and `APP_LLM_BASE_URL` into one that becomes the
  agent's, with `APP_LLM_INPUT_RATE`, `APP_LLM_OUTPUT_RATE` and `APP_LLM_CACHE_READ_RATE` as
  a manual price. It says so; then remove `APP_LLM_*` from `backend/.env`, which runs no
  longer read. Add `APP_ENCRYPTION_KEY` first if you want the key encrypted under it rather
  than the local key file.
- Add a migration as `backend/migrations/<version>_name.sql`, with the current UTC time
  as its version (`date -u +%Y%m%d%H%M%S`), and apply it with `make migrate`. A timestamp
  sorts after the migrations you have and can't take a version the template's own
  migrations use; an older project's `0002_…` files keep their numbers. MySQL commits
  each DDL statement on its own, so keep a migration small enough to fix by hand: if one
  fails, `make migrate` says how to finish it and mark it done in `sys_migrations`.
- Tables are named for what they hold: `master_` for reference data people maintain,
  `trans_` for what the app records as it works (`trans_agent_runs`, `trans_llm_calls`),
  `sys_` for the framework's machinery (`sys_sessions`, `sys_settings`, and
  `sys_migrations`, where sqlx records the applied migrations). A project from before
  these names gets them from `make migrate`: `20261204191036_table_names.sql` renames
  its tables, keeping every row, and its migration history moves from
  `_sqlx_migrations` to `sys_migrations`. Back the database up first and stop the old
  API: there is no way back but that backup, and an older build's `migrate` must never
  run against the renamed database (it would create a second, empty set of tables).
- The migrations only touch the tables they name, so the project can share a database
  with other apps, as long as none of them has a table with one of these names. One that
  does (another fstack project's `sys_sessions` or `sys_migrations`, say) would collide:
  give such a project a database of its own.

## Production

`bun run build` builds the API binary (`backend/target/release/fstack-starter-api`) and the
dashboard (`frontend/dist/`, a static site: serve `index.html` for every path it lacks).
Serve both from one origin behind a reverse proxy that sends `/api` to the API, set
`APP_ALLOWED_ORIGINS` to that origin, `APP_ENVIRONMENT=production` (secure cookies) and
`APP_ENCRYPTION_KEY`, and run `fstack-starter-api migrate` before `fstack-starter-api serve`
on deploy, from the folder that holds `prompts/` (or `backend/prompts/`). `migrate` also
downloads the prices from models.dev: without network access it says so, calls stay
unpriced until a Sync, and nothing else fails.
