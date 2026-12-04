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
task. Requires Bun and MySQL 8.

If a MySQL already listens on 127.0.0.1:3306, `make db-up` starts nothing and the project
uses it; otherwise it starts the Compose service in `compose.yaml`. For a MySQL elsewhere,
point `APP_DATABASE_URL` at it and skip `db-up`. The app connects as root and `make seed`
creates the project's database. It can also share a database that already has other
tables: every table here starts with `fstack_ts_`, Drizzle keeps its migrations in
`fstack_ts_migrations`, and migrations never touch tables without the prefix. `fstack new`
fills in root's password from `DB_ROOT_PASSWORD` (export it once in `~/.zshrc`, or `setx`
it on Windows), else `root`; the Compose MySQL gets the same.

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
result.cost_usd  // from models.dev rates, frozen on the fstack_ts_llm_calls row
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

`fstack_ts_llm_calls` holds one row per provider request: tokens (input incl. cache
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
  migration that has been applied.

## Layout

See [AGENTS.md](AGENTS.md) for conventions. `make help` lists every task.
