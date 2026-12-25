# Fstack Starter — conventions

<!-- fstack:with backend frontend -->
Scaffolded with **fstack**. FastAPI + MySQL backend on the providers' own SDKs, React 19 + Vite dashboard.
<!-- fstack:end -->
<!-- fstack:only backend -->
Scaffolded with **fstack**. FastAPI + MySQL backend on the providers' own SDKs. No dashboard
here: `fstack update --with frontend` adds it. What these files say of the dashboard, and paths
in `frontend/`, `app/*.ts` and `lib/*.ts`, are about a project that has one.
<!-- fstack:end -->
<!-- fstack:only frontend -->
Scaffolded with **fstack**. React 19 + Vite dashboard for an fstack API that runs elsewhere
(README): `fstack update --with backend` adds one here. Paths in `backend/` are in the API's
project.
<!-- fstack:end -->

## Layout

```
# fstack:with backend
backend/   FastAPI app (uv). app/{api,services,llm,db,core,workers,cli}, prompts/*.md, alembic/
# fstack:end
# fstack:with frontend
frontend/  React + Vite + Tailwind v4. src/{app,features,ui,lib,styles}
# fstack:end
```

<!-- fstack:with backend -->
## Backend rules

- Dependencies flow `api → services → db/core/llm`. Routes hold no SQL and no business rules.
  `workers/` and `cli/` call services. Services never import `api` or FastAPI.
- Services take `(db, actor, ...)`, never commit or roll back, and raise `core/exceptions`
  (`NotFound`, `Conflict`, `Unprocessable`, `ProviderError`…). One transaction per request.
- A request never holds a connection while it waits for a thread: enough of them at once and
  the API answers nobody. `db: DB` takes its connection with its first statement. FastAPI
  checks a route's return type on another thread, so a `def` route that has one opens its own
  `with transaction(url)` instead of taking `DB` (`routes/models.py`).
- SQL is plain text with `?` placeholders through `db.session.Connection`; every `INSERT`
  lists its columns. Reserved words (`key`, `system`) are back-quoted.
- Schema changes go through Alembic only (`uv run tasks.py revision "…"`), never `create_all`,
  never edit an applied revision. Tables: InnoDB, utf8mb4_bin, JSON in LONGTEXT,
  ISO timestamps in UTC (`stamp()`), uuid ids (`uid()`), integer `revision` for optimistic locks.
  What people see as a day is a day of the workspace's time zone (`settings.zone(db)`, the
  `timezone` setting, Asia/Jakarta by default): compare stored times with its midnights in UTC.
- Table names start with what the table holds (new tables too):
  `master_` reference and configuration data people maintain (providers, prompts, prices);
  `trans_` records the app produces as work happens (calls, jobs);
  `sys_` the framework's own machinery (sessions, login attempts, settings, audit log,
  worker heartbeats, migration bookkeeping: `sys_alembic_version`).
- The database can be shared with other apps: Alembic only sees the tables in
  `app/db/tables.py` (and features' `tables.py`), by exact name, never "every `sys_*`
  table", so another app's table with the same name as one of ours would collide (two
  fstack projects can't share one). A table taken out of `tables.py` isn't dropped by
  autogenerate: write `op.drop_table` in the revision. CHECK and foreign key names carry
  the full table name; index names drop the category (`ix_jobs_status`). A project's own
  `fstack_*` tables (the old naming rule) keep working; rename them in a revision of your
  own when you like.
- fstack's schema is one revision, 0013 (its 0001–0012 were merged into it): a new
  database runs it, and fstack's next changes come as 0014 and on. A database still at
  0001–0012 is migrated with fstack 0.12.0's template first; `migrate` stops it with that.
- After `fstack update` adds revisions to a project with its own, join the two heads with
  `uv run python -m app.cli.merge_heads` (in `backend/`): a new database then runs the
  project's revisions first, as existing ones did.
- Auth is access keys. The owner's key (`APP_ACCESS_KEY`) may do everything. Any other key
  is a member's only when a feature's `keys.py` says whose (see Features), and may do what
  the member's role allows; without such a feature, the owner's key is the only key.
  Permissions are code: `app/core/permissions.py` (`Permission`, and its `PERMISSIONS` entry
  with the area and title the dashboard shows; a feature's own come after them in
  `registry()`, see Features). Protected routes take `actor: Actor` — `{"id": "dashboard"}`
  (cookie session) or `{"id": "api"}` (bearer key), with its `member` and `role` (None for
  the owner) and `permissions`, read on every request — and declare what they need on the
  decorator: `dependencies=[allowed(Permission.X)]` (any one of several), `allowed()` for
  every signed-in key. `tests/test_permissions.py` fails on a route that takes the key
  without one; its members are `tests/keys.py`'s (the `keyring` fixture), so it holds with
  or without a feature that gives people keys. The dashboard hides what a role can't do with
  `useCan(...)` (`app/session.ts`) and the pages it can't open with `app/access.ts`; the API
  decides either way.
- A GET that answers JSON gets an `ETag`, a hash of its body, and answers 304 without the body
  to a client that has it (`Unchanged` in `app/main.py`, and `lib/api.ts` in the dashboard).
  Keep what moves by itself (a clock, a lease) out of an answer that a page polls: with it,
  every poll brings the whole answer again.
- New env vars become `Settings` fields (`APP_` prefix), a feature's in its own `settings.py`
  (see Features) — never read `os.environ` elsewhere.
- Never call a model while holding a DB transaction. Auto-retry only failures the provider
  never processed (rate limit, overload, an endpoint never reached; `app/llm/errors.py`),
  never a timeout — it may already be billed. Jobs that lose their lease become `interrupted`.
- Job handlers (`workers/handlers.py`) report `ctx.progress(done, total, message)`. Every
  write about a job from its worker is fenced by the lease (`jobs.finish`, `jobs.report`);
  a handler that writes its own rows finishes in that transaction with `ctx.finish(db, …)`.
  `jobs.requeue` reruns a job under the same id: keep resumable work under `ctx.job_id`
  and check `ctx.lost()` between steps (a cancelled job can't be requeued until its run
  has returned, so two runs of one job never overlap).
- Runs can be stopped: `runs.run(..., stop=callable)`; the API stops a run when its client
  disconnects, the worker when its job is cancelled. Keep long loops checking `stop()`.
- Files (uploads, what models make) go through `services/files.py`: `files.store(path, …,
  accept=files.IMAGES)` keeps a file only if its first bytes are one of the listed types,
  writes the bytes (`core/storage.py`: `APP_DATA_DIR`, or S3 with `APP_S3_BUCKET`) before its
  row and removes them if the row fails; deleting takes the row first and the bytes after
  commit (`files.remove`, then `files.discard`). Storage keys are made by the server, never
  taken from a request.
- Large bodies only under `/api/uploads/` (`routes/uploads.py` and a feature's `uploads.py`,
  the only `MAX_BODY_BYTES` above 1 MiB; nginx passes large bodies there alone): raw-body
  routes with no body parameter, streamed to a temp file with
  `_upload.receive(request, limit)` after `Actor`. Every JSON route keeps 1 MiB, signed
  out too (FastAPI reads a body parameter before the access key is checked).

## LLM rules (provider-agnostic)

- Application code runs a **prompt** on a provider + model:
  `runs.run_prompt("summarize", {"text": ...}, provider="OpenAI", model="gpt-5.4-mini")`.
  Never import an SDK outside `app/llm/`.
- Temperature, max tokens and the reasoning effort (`reasoning_effort`: low, medium, high) are
  optional; unset = the model's own default (never invent one). `ModelSpec.effort` reaches
  each provider its own way in `backends.py` (OpenAI's `reasoning_effort` or
  `reasoning.effort`, Claude's adaptive thinking, Nova's reasoning effort, Gemini 3's level);
  the dashboard offers it on the models its catalog says reason (`effortOf`).
  A model that refuses `temperature` is asked once more without it, and that provider's
  model goes without it for the rest of the process. An OpenAI model that Chat Completions
  refuses for the Responses API (tools while it reasons) is asked once more there, and
  that provider's model stays on it for the rest of the process.
- A prompt that must return typed JSON is listed in `app/llm/outputs.py` (prompt key →
  pydantic model, or a key prefix in `FAMILIES` for variants), or in a feature's
  `outputs.py`; the run validates it and allows one correction round-trip.
  Checks a schema can't express go in `validate_output=` (`output.check_ids`,
  `output.check_quotes`, or your own): raise `OutputInvalid` naming the items at fault
  and the correction tells the model which. `output="<key>"` parses a replacement prompt
  with that key's schema.
- A run never returns an answer the provider cut off (its finish reason, not a token
  count), filtered or empty: the call is recorded as an error. A filtered answer fails at
  once. An empty one is asked once more, and a cut-off one too at `truncation_max_tokens`
  (default twice `max_tokens`, at most the model's models.dev output limit; with
  `max_tokens` unset only when `truncation_max_tokens` is set), without spending the
  correction.
- Requests to one provider model share a per-process throttle (`app/llm/throttle.py`,
  ceiling `APP_LLM_MAX_IN_FLIGHT`): a 429 halves it, successes grow it back, and a run
  waits for a slot. `retries` bounds every kind of retry; each waits on its own schedule
  (`runs.py`): overload 1/2/4 s…, rate limits 5/10/20/40 s… or the provider's Retry-After
  (≤ 120 s), an endpoint that couldn't be reached 5/10/20 s…; a run's waits add up to
  `MAX_WAIT_SECONDS` (180 s) at most. Tests that skip the waits zero all three schedules.
- Only `app/llm/` knows SDK specifics, through the providers' official SDKs (openai,
  anthropic, boto3, google-genai): `backends.py` builds each request's client (our timeout,
  retries off) and holds the types every adapter speaks; `providers/` has one module per wire
  API (OpenAI Chat Completions and Responses, Anthropic Messages, Bedrock Converse, Gemini),
  each a `backends.Provider` that sends a conversation whole (`send`) or streamed (`stream`:
  `Delta`s, then the `Answer`) and reads its text, tool calls, usage, finish reason and any
  reasoning; SDK errors become `errors.ProviderFailure`s. `client.chat_stream` streams a
  conversation; a failure after a piece was shown is never retried (`CallFailed.streamed`).
  A `genai.Client` closes its HTTP client once it is let go: hold it in a variable while it
  answers, never `_google(spec).models…` in one expression.
- Prompts are versioned: draft → published (immutable, SHA-256 digest) → active pointer.
  `prompts/*.md` seeds new prompts; a changed file becomes a *draft* to review in the UI.
- Every provider request is a row in `trans_llm_calls` (tokens incl. cache, cost_usd, rate
  snapshot, latency, prompt version). Cost uses models.dev prices; unknown = NULL
  ("unpriced"), never 0. A model deleted on the Models page (`deleted_at` on its
  `master_model_prices` row) is unknown, and stays deleted through every sync until it is
  restored. A request that hears or speaks records its `capability` and what
  it was billed for in `Usage` (`audio_seconds`, `characters`, the audio and image share
  of its tokens); `pricing.cost_usd` prices those from `unit_rates`, and
  a unit the rates lack leaves the whole call unpriced.
- A conversation (`client.chat(spec, system, turns, tools)`) sends `backends.Turn`s (user
  text and images, assistant text and tool calls, tool results) in each provider's format
  and returns the model's `Reply`: tool calls come back unrun, for the caller to run (or to
  ask a person first). Tools are `services/tools.py` entries (or a feature's `tools.py`
  TOOLS): typed arguments, `read_only` for ones that change nothing, `describe` for the
  sentence a person approves; a tool answers with text, never raises at the model. A tool
  that writes stays idempotent per `(run, step)` (`ToolContext.step` names the step): a
  run that resumes may run a step twice. `runs.call_with_retries` gives any provider
  request a run's throttle, retries and `Recorder` row. Requests that aren't a prompt's
  are recorded under a reserved key that starts with ":" (`:playground`), which no prompt
  key can.
- Transcription and speech are `app/llm/media.py`'s, and `media.supports(kind, base_url,
  capability)` says which providers can. A probe lists each capability's models
  (`master_providers.media_models`) beside the text ones.

<!-- fstack:end -->
<!-- fstack:with frontend -->
## Frontend rules

In `frontend/AGENTS.md`, which agents load when they work under `frontend/`.

<!-- fstack:end -->
## Features

<!-- fstack:with backend -->
A feature plugs into the app with modules named after the registries it fills, instead of
editing them (`app/core/discover.py`), so `fstack update` never merges into the
registries. A feature is a package, `backend/app/features/<f>/`, with an empty
`__init__.py`; a package whose name starts with `_` is none. Without features, every
registry is the core one. The app reads these modules of each feature, in feature order;
the rest (its services, schemas, helpers) is the feature's own:

- `routes.py` with a `router` (prefix `/api/<f>`, or `/api` with each path naming its part;
  every route takes `Actor` and declares `allowed(...)`): `create_app()` mounts it after the
  routes `app/api/router.py` registers (`app/api/modules.py`). Its bodies are capped at
  1 MiB, as every JSON route's are.
- `uploads.py` with a `router` for large raw bodies (a file's bytes, as `upload(path,
  file)` in `lib/api.ts` sends them) and `MAX_BODY_BYTES`, the most it takes. Its prefix
  is under `/api/uploads/` (`/api/uploads/<x>`), and the limit applies under that prefix:
  a path takes the limit of the longest prefix it starts with. Its routes have no body
  parameter and read the body after `Actor`, with `_upload.receive(request, limit)`.
  `create_app()` mounts it after the features' routes.
- `tables.py`: tables on `app.db.tables.metadata`, built like the core ones (`MYSQL`,
  `ts()`, `large_text()`). Their names are plain `master_`/`trans_`/`sys_` ones like the
  core's, with no feature infix (`trans_participants`), so all tables share one namespace.
  No foreign keys into the core tables.
- `handlers.py`: `HANDLERS` (and `CHECKS`) of its job kinds, merged by
  `handlers.registered()` (what the jobs service and the worker read; it may import
  `JobContext` and any service).
- `outputs.py`: an `OUTPUTS` dict, read with `outputs.OUTPUTS` through
  `app.llm.output.registered()` (runs and the prompts service).
- `tools.py`: a `TOOLS` dict of `AppTool`s, merged by `tools.registered()` (the Playground
  and a feature's runs).
- `permissions.py`: a `StrEnum` of its own (`"<f>.view"`) and `PERMISSIONS`, a tuple of
  their `Spec`s. `permissions.registry()` lists the core's, then each feature's: the owner's
  key holds them, `allowed(...)` takes any of them, and a roles checklist shows them. A
  `Spec` with `attaches=True` also lets a role keep and remove the images sent to a model
  with a message (`attaching()` gates those core routes), as `playground.use` does.
- `settings.py`: its env vars, the fields of a `Settings(FeatureSettings)`
  (`app/core/config.py`), read as the core's are: `widgets_url` is `APP_WIDGETS_URL`, from the
  environment or `backend/.env`. The feature's code reads them with
  `get_settings().feature(Settings)`, and `get_settings.cache_clear()` rereads them in a test.
  Give each a default: the tests and CI start the API without your `.env`. A project's own
  settings go in its features' `settings.py`, not in `core/config.py`.
- `prompts.py` with `used_by(db, key)`: what of the feature runs on each prompt (one
  prompt's, given `key`), `{prompt key: [User]}`, each `User` a `label` and the `href` of
  its page. `prompts.used_by()` merges them: the prompts API lists them (`used_by`), and a
  prompt something runs on can't be deleted (409).
- `keys.py`: who a key other than the owner's is (`auth.keyring()` in
  `app/services/auth.py`). `holder(db, key)` answers a `Holder` or None and writes nothing:
  the `member_id` that sessions and audit events keep, the `key_id` fingerprint a session
  keeps of that key, and its `access` (`member`, `role`, `permissions`). `resume(db,
  member_id, key_id)` answers what a session's member may do now, or None once they are
  gone or have a new key, and `signed_in(db, member_id)` hears of each sign-in. The feature
  calls `auth.end_sessions(db, member_id)` in the transaction that removes a member or gives
  them a new key. One feature at most has one; without one, only the owner's key opens
  anything, and a session that names a member is refused.
<!-- fstack:end -->
<!-- fstack:only frontend -->
A feature plugs into the dashboard with one module, instead of editing it, so `fstack update`
never merges into the shell:

<!-- fstack:end -->
<!-- fstack:with frontend -->
- `frontend/src/features/<f>/module.ts`: `export default { routes, tabs, configure, access,
  home, hide } satisfies Module` (`src/app/modules.ts`): routes beside the core pages, tabs right
  after the Playground (a tab's `useBranch` hook gives its sidebar row a count or the pages
  it folds open to), pages under Configure, each on a path no other page uses
  (`router.test.ts`), and what each page needs (`app/access.ts`). It loads with the shell:
  pages behind `lazy`, icons with `createElement`, types imported as types. It also imports
  the feature's own stylesheet, `<f>.css` beside it (`frontend/AGENTS.md`, Styling).
  A project says there too where its dashboard opens and which core pages it shows, never in
  `router.tsx` or `AppShell.tsx`: `home: "/widgets"` is where "/" goes instead of Overview, and
  `hide: ["overview", "playground"]` takes core pages out of the navigation. Keep a hidden
  page's folder: the router still imports it.
<!-- fstack:end -->

<!-- fstack:with backend -->
The API loads every feature as it starts, and the worker its settings, job kinds, outputs and
tools. A key, permission or setting that two of them define, a setting whose value doesn't fit, a
second `keys.py`, a module without its `HANDLERS`, `OUTPUTS`, `TOOLS`, `PERMISSIONS`, `Settings`,
`used_by` or keys functions, or one that reads its registry while it is imported (an import
cycle) stops them there.
`tests/test_discover.py` imports each feature's modules first in a fresh interpreter,
`test_security` holds every route, a feature's too, to the access key, `test_permissions` to
a permission the registry lists, and `test_files` every large-body prefix to `/api/uploads/`.

<!-- fstack:end -->
A project has the fstack features it was made with, which `.fstack.json` lists, and
`fstack update --with <f>` adds another of `agents`, `audio`, `evals`, `flows` and
`rbac`.

<!-- fstack:only frontend -->
A feature's pages call routes that the API has only with the same feature.

fstack's features keep their own rules and notes in an `AGENTS.md` beside their code, with a
`CLAUDE.md` that holds `@AGENTS.md`: `frontend/src/features/<f>/`. No other file imports one of
them, another of them neither: a project may leave any of them out.

<!-- fstack:end -->
<!-- fstack:with backend -->
fstack's features keep their backend tests in `backend/tests/<f>/`, and their own rules
and notes in an `AGENTS.md` beside their code, with a `CLAUDE.md` that holds `@AGENTS.md`
(as `frontend/` does): `backend/app/features/<f>/` and `frontend/src/features/<f>/`. No
other file imports one of them, another of them neither (`app.features.<f>`, or a path into
`src/features/<f>/`): a project may leave any of them out. fstack's tests fail on such an
import, and its CI checks a project with each of them alone and with none.

Migrations:

- fstack's features keep their revisions in `backend/alembic/versions/<f>/`
  (`alembic.ini` sets `recursive_version_locations`): one chain on branch `<f>`, whose
  first revision follows a core revision. That first revision starts with
  `if adopt(TABLES): return` (`app/db/migrations.py`): a database that has all of its
  tables already (made before the feature had revisions of its own) keeps them, one with
  none gets them, and one with only some stops before anything is changed.
- fstack's revision ids are four digits, 0001–0999, one counter for the core and every
  feature. A project's own revisions, its own features' too, are Alembic's hex, in its own
  chain right in `versions/`. Autogenerate doesn't check that a new table's name is free: a
  revision of yours that makes tables starts with these lines, so it stops before it
  creates anything (MySQL commits each table on its own):

  ```python
  taken = sorted({"master_x", "trans_y"} & set(sa.inspect(op.get_bind()).get_table_names()))
  if taken:
      raise RuntimeError(f"This database already has {', '.join(taken)}: nothing was changed.")
  ```
- Each feature's chain is a head of its own, beside the core's: `uv run tasks.py migrate`
  runs every head. `uv run tasks.py revision "…"` joins the heads first
  (`app.cli.merge_heads`) and migrates to the join, so your revision follows them all.

<!-- fstack:end -->
## Commands

<!-- fstack:with backend -->
`uv run tasks.py setup · db-up · seed · dev · worker · test · lint · check` (see
`uv run tasks.py help`); `make <task>` is the same on macOS/Linux. Backend tests run on
SQLite; with `TEST_DATABASE_URL` (a `mysql://` server URL) the ones taking `any_database`
or `mysql_database` also run on MySQL, each in a scratch database dropped afterwards.
Commits follow Conventional Commits.
<!-- fstack:end -->
<!-- fstack:only frontend -->
`uv run tasks.py setup · dev · test · lint · check` (see `uv run tasks.py help`); `make <task>`
is the same on macOS/Linux. Commits follow Conventional Commits.
<!-- fstack:end -->
