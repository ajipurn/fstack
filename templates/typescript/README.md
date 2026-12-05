# Fstack Starter

Bun · Hono · Drizzle · MySQL · Effect · React 19 · Vite · TanStack Query · React Aria · Tailwind v4.

## Run it

```bash
make db-up      # MySQL with Docker Compose, or the one already on :3306
make seed       # create the database if missing, migrate, prompts, prices
make dev        # API :8710 + web :5710
make worker     # background jobs, in another terminal
```

`make <task>` wraps the `bun run` scripts in `package.json` (macOS/Linux); on Windows run
them directly (`bun run seed`, `bun run dev`, `bun run worker`). `make help` lists every
task; the one script without a task is `bun run db:merge`, which some updates ask for (see
[Updating from fstack](#updating-from-fstack)). Requires Bun and MySQL 8.

If a MySQL already listens on 127.0.0.1:3306, `make db-up` starts nothing and the project
uses it; otherwise it starts the Compose service in `compose.yaml`. For a MySQL elsewhere,
point `APP_DATABASE_URL` at it and skip `db-up`. The app connects as root and `make seed`
creates the project's database. It can also share a database that already has other
tables: migrations only touch the tables they name, drizzle-kit only sees the tables
`backend/src/schema.ts` defines, by exact name, and the migration history is
`sys_migrations`, so another app's tables are left alone. Another app's table with the same
name as one of these (`master_prompts`, `trans_jobs`, `sys_sessions`, `sys_migrations`…)
would collide, so two fstack projects, of any template, can't share one database. `fstack
new` puts root's password in `APP_DATABASE_URL`: `DB_ROOT_PASSWORD` if you export it (once
in `~/.zshrc`, or `setx` it on Windows) for a MySQL you already run, else one you type or one
it generates. `make db-up` and `make db-down` give the Compose MySQL that password
(`DB_ROOT_PASSWORD` wins when set), never a default like `root`. In a fresh clone, copy
`backend/.env.example` to `backend/.env` and put a password after `root:` in
`APP_DATABASE_URL`: `make db-up` refuses to start MySQL without one. On Windows, set
`DB_ROOT_PASSWORD` to it and run `docker compose up -d --wait mysql`.

Sign in with `APP_ACCESS_KEY` from `backend/.env`, then:

1. **Configure → Providers**: connect OpenAI (or an OpenAI-compatible URL), Anthropic,
   Bedrock (Converse or Mantle), Gemini, Cloudflare Workers AI (account id + API token) or
   Microsoft Foundry (resource + key; OpenAI v1 for GPT, DeepSeek, Grok… or Claude).
   Adding one tests it and loads its model list. Foundry can't list a resource's
   deployments for an API key: type their names, and pick a deployment name on a run.
   Keys are encrypted at rest with `APP_ENCRYPTION_KEY` (AES-256-GCM).
2. **Prompts**: a new project has none. Create one here, or add `backend/prompts/<key>.md`
   and run `make seed`.
3. **Run**: pick a prompt, a provider and a model (temperature and max output tokens
   optional). This page is the project's own: add its inputs and output in
   `frontend/src/features/run/RunPage.tsx` and run with `useRun()`. **Usage** shows
   tokens, cost and latency per call.

**Configure → Layout** puts the navigation on top or in a sidebar, for everyone who signs
in. The header shows whether a worker is running: a dot that pulses while one is online,
with the queued and running jobs in its tooltip. Light and dark mode are in the account
menu.

## Calling a model from code

```ts
import { runPrompt } from "./services/runs";

// In a route, `deps` is the registrar's argument: { db, config, send }.
const result = await runPrompt(deps, "summarize", { text: body, audience: "the board" }, {
  provider: "OpenAI",          // a provider's name (or id) from Configure → Providers
  model: "gpt-5.4-mini",
  userId: customerId,
});
result.data      // typed JSON if the prompt is listed in src/llm/outputs.ts, else null (see result.text)
result.cost_usd  // from models.dev rates, frozen on the trans_llm_calls row
```

`temperature` and `maxTokens` are optional; left out, each model keeps its own default
(Anthropic requires max tokens, so it gets the model's output limit from models.dev).
`retries` (default 2) re-sends failures the provider never processed — rate limits,
overload, refused connections — with exponential backoff; timeouts are never retried.
Pass `signal` to stop a run: no new request or retry starts, and one already sent
finishes and is recorded. In the dashboard, `useRun()` gives `stop()` and `retry()`; jobs
have cancel and retry too. List a prompt in `backend/src/llm/outputs.ts` (a Zod schema)
only if code needs typed JSON back. Long work goes to the worker:
`enqueue(db, "llm.run", { prompt_key, provider_id, model, variables })` from
`src/services/jobs.ts`.

## Access

One key, `APP_ACCESS_KEY`, opens everything. The dashboard trades it for an HttpOnly
session cookie; scripts and other services send it on every request:

```bash
curl -H "Authorization: Bearer $APP_ACCESS_KEY" http://127.0.0.1:8710/api/usage/summary
```

Rotate it with `make key` → paste into `backend/.env` → restart the API. Every browser
session ends; update the scripts that use it.

The development OpenAPI document is at `/api/openapi.json`. Browser sessions send an
`X-CSRF-Token` on writes. To serve the dashboard behind a reverse proxy, keep the UI and
API on the same origin and set `APP_ALLOWED_ORIGINS` to that origin. Set
`APP_ENVIRONMENT=production` when serving over HTTPS: session cookies become secure, the
OpenAPI route goes away, and the API refuses to start without `APP_ENCRYPTION_KEY`.

## Prompt versioning

Drafts autosave; publishing freezes the text, stamps a SHA-256 and (optionally) activates
it. Runs use the prompt's **active** version unless they pin one; rollback = activate an
older one. Every call records the version and digest it used. Deleting a prompt removes
its versions but not its call history; a prompt that still has `prompts/<key>.md` comes
back on the next `make seed`.

## Background jobs

`make worker` runs the job loop as its own process (`APP_WORKER_CONCURRENCY` jobs at a
time, 2 by default); `make dev` doesn't start it. A worker leases each job from MySQL and
renews the lease while it runs. A job whose worker stops becomes `interrupted` and is
never replayed on its own, since the provider may already have billed the request; retry
it if you want it again. Cancelling a job stops its run before the next request.

## Observability

`trans_llm_calls` holds one row per provider request: tokens (input incl. cache
read/write, output), `cost_usd`, the rate snapshot used, latency, status and prompt
version. Prices come from [models.dev](https://models.dev) (`make prices`), only for the
catalogs in use: OpenAI, Anthropic, Google, Bedrock and Workers AI, plus each provider's
pricing catalog, which loads when the provider is saved. Manual overrides survive syncs.
A model without a price shows as **unpriced**, never as $0. Set
`APP_LOG_LLM_PAYLOADS=true` to keep rendered prompts and outputs. **Usage → Clear usage**
deletes every recorded call (prompts, providers and prices stay).

## Checks and migrations

- `make check` runs what CI runs: type-checks the backend, lints the frontend, runs both
  test suites and builds the dashboard.
- Set `TEST_DATABASE_URL` (a `mysql://` URL to a server, no database) to include the MySQL
  integration tests. They create a temporary database each run and use fake providers.
- Edit `backend/src/schema.ts`, then `make revision m=add_widgets` writes a migration to
  `backend/drizzle`. Review the SQL, then apply it with `make migrate`. Never edit a
  migration that has been applied. `make migrate` applies every migration the database
  hasn't had, in the journal's order, and records each in `sys_migrations`.
- Tables are named for what they hold, and their keys take the same prefix: `master_` for
  reference and configuration data people maintain (`master_providers`, `master_prompts`,
  `master_model_prices`), `trans_` for records the app produces as it works
  (`trans_llm_calls`, `trans_jobs`), `sys_` for the framework's own machinery
  (`sys_sessions`, `sys_settings`, `sys_audit_events`, `sys_migrations`…).

## Updating from fstack

After `fstack update`, run `make migrate`. A project made before the master_/trans_/sys_
names gets them from `backend/drizzle/0002_table_names.sql`: it renames the tables and
their keys, keeping every row, and moves the migration history from `fstack_ts_migrations`
to `sys_migrations` in the same step. If it stops partway, fix the cause and run
`make migrate` again: it finishes what's left. Back the database up first and stop the API
and the worker: there is no way back but that backup, and an older build's `migrate` must
never run against the renamed database (it would create a second, empty set of
`fstack_ts_*` tables). `0002_table_names` runs as a stored procedure, so it can check each
step: the database user that runs `make migrate` needs the CREATE ROUTINE and ALTER ROUTINE
privileges for it (root has them), and a MySQL-compatible server without stored procedures
can't run it.

If the project has migrations of its own, the update leaves conflicts in
`backend/drizzle/meta/_journal.json` and `meta/0002_snapshot.json`: both sides added a
`0002`. Resolve the other files first (`schema.ts` above all), then run
`bun run db:merge`. It keeps your journal entries and snapshots, puts fstack's new
migrations after yours, and writes the snapshot the next `make revision` diffs against;
`make revision` should then report no schema changes. A new database runs your migrations
before fstack's, as your existing databases did, and `make migrate` gives existing
databases fstack's migrations whatever their dates (`drizzle-kit check` warns that fstack's
entry is older than yours: drizzle's own migrator would skip it, `make migrate` doesn't).
Leave your applied migrations as they are: they still say `fstack_ts_…`, and run before the
rename. Your own `fstack_ts_*` tables keep their names and keep working; rename them in a
migration of your own when you like.

## Layout

See [AGENTS.md](AGENTS.md) for conventions. `make help` lists every task.
