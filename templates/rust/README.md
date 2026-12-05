# Fstack Starter

A Rust API (Axum, SQLx on MySQL, [genai](https://github.com/jeremychone/rust-genai) for the
model) and a React dashboard. Ask the agent a question: it answers with tools, waits for
your approval before it saves anything, and records every model call's tokens, cost and
latency.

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
3. `make migrate` creates the database if it's missing and applies the migrations.
4. Set `APP_LLM_MODEL` and `APP_LLM_API_KEY` in `backend/.env`. genai picks the provider from
   the model's name (`gpt-5.4-mini`, `claude-sonnet-4-6`, `gemini-3-flash`, …). For Ollama,
   OpenRouter, Workers AI or any OpenAI-compatible endpoint, also set `APP_LLM_BASE_URL`.
   For Microsoft Foundry that is `https://<resource>.openai.azure.com/openai/v1`, with the
   resource key and the deployment name as `APP_LLM_MODEL` (models on its OpenAI v1
   endpoint: GPT, DeepSeek, Grok…; Claude on Foundry uses a different API).
5. `make dev` starts the API on :8710 and the dashboard on http://127.0.0.1:5710. Sign
   in with `APP_ACCESS_KEY`. The API doesn't reload on its own: restart `make dev`
   after changing Rust code or `backend/.env`.

Scripts and other services call the API with `Authorization: Bearer <APP_ACCESS_KEY>`:

```bash
curl -H "Authorization: Bearer $APP_ACCESS_KEY" http://127.0.0.1:8710/api/usage/summary
```

## The dashboard

**Agent** takes a question and lists the latest runs; a run's page shows its answer, every
recorded step and what it cost, and asks you to approve or reject a tool call when the
run waits for one. **Usage** shows spend, requests, tokens and latency over 7, 30 or 90
days, per day and per model, with every request below. **Configure → Layout** puts the
navigation on top or in a sidebar, for everyone who signs in. The header shows whether
the agent workers are up: a dot that pulses while they are, with the queued and running
runs in its tooltip. Light and dark mode are in the account menu.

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
tokens (input, output, cached input), cost and latency. It never stores prompts or
answers. Set `APP_LLM_INPUT_RATE` and `APP_LLM_OUTPUT_RATE` (USD per million tokens, and
`APP_LLM_CACHE_READ_RATE` for cached input) to price calls; without them calls show as
unpriced.

## Checks and migrations

- `make check` runs rustfmt, clippy and the Rust tests, then oxlint, the frontend
  tests and the production build (which type-checks it).
- Set `TEST_DATABASE_URL` (a `mysql://` URL whose user may create databases) to add the
  MySQL integration test: it creates a database of its own, runs the API and the workers
  against a scripted model, and drops the database.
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
`APP_ALLOWED_ORIGINS` to that origin and `APP_ENVIRONMENT=production` (secure cookies), and
run `fstack-starter-api migrate` before `fstack-starter-api serve` on deploy.
