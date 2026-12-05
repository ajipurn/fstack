# Changelog

fstack follows [SemVer](https://semver.org). While it is 0.x, a minor release adds features
or template changes a project has to act on (a migration, a new dependency, a
`.fstack.json` change), and a patch release fixes things. **Template** lists what
`fstack update` brings into projects made from that template.

## Unreleased

### fstack

- **`fstack update` no longer reads through a tracked symlink to a file git doesn't track.**
  A tracked link that leads outside the project, into `.git`, or to an untracked or ignored
  file such as `backend/.env` stops the update before anything is read, so a template
  rename can't copy that file's contents into a new project file.
- **`fstack update` refuses a path that goes through a symlink it can't resolve**, such as
  a loop. On older Python 3.12 releases, whose `os.path.realpath` stops at a loop, such a
  path could pass the check that keeps writes inside the project.
- **`fstack new` never makes `root` MySQL's root password.** Without `DB_ROOT_PASSWORD` it
  asks, and Enter (or no terminal to ask on, as in a script) generates a random one into
  `backend/.env`, which `db-up` then starts the project's MySQL with. For a MySQL that
  already runs, export `DB_ROOT_PASSWORD` before `fstack new`.
- **`fstack new --force` refuses a `backend/.env` symlink that leads outside the folder**,
  before writing anything, and only ever creates `.env` as a new file (0600), never
  through a link.
- **A title with terminal control characters is refused** (C0 and C1 controls, DEL, bidi
  overrides and isolates, line separators), whether it comes from `.fstack.json`, the
  files `fstack update` and `fstack template add` read a title from, a README heading,
  `--title` or `--source-title`. Everything fstack prints from a project or a source repo
  shows such characters as escapes (`\x1b`), so a repo can't rewrite or hide what you
  review. Emoji joiners and right-to-left direction marks stay allowed.

### Template (default)

- **The UI kit is built on React Aria Components** (`react-aria-components`) instead of
  Base UI and vaul: Button, Select, ModelPicker (virtualized), Switch, Segmented, Menu,
  Tooltip, Dialog, ConfirmDialog and Drawer keep their APIs, plus new `SearchField`,
  `Disclosure`, `PlainButton`, `Radio`/`RadioGroup` and `Focusable`. Projects must act:
  - `Button` takes `onPress` and `isDisabled` instead of `onClick` and `disabled`.
  - A `Menu` trigger must be a ui `Button` or `PlainButton`; a `Tooltip` child a ui
    `Button` or an element wrapped in `Focusable`. `TooltipProvider` is gone.
  - `Field` drops `htmlFor`: it labels the Input, Textarea, Select or ModelPicker inside.
  - Kit CSS selects react-aria data attributes (`data-hovered`, `data-pressed`,
    `data-focus-visible`, `data-selected`, `data-entering`, `data-exiting`).
  - The Drawer no longer drags to dismiss (Escape, a click outside or × close it).
- **Controls follow one size scale** (`--control-h-xs/sm/-/lg` = 24/28/32/36 px with their
  text and icon sizes): panel heads fit an sm control without growing, so panels side by
  side stay aligned; Segmented and Select match the buttons beside them; menu and subnav
  rows are 32 px; sidebar icons line up with the logo and avatar; `text-[11px]` is now
  `text-2xs`. AGENTS.md lists which size goes where.
- **Tables are named for what they hold** instead of `fstack_`: `master_` for data people
  maintain (`master_providers`, `master_prompts`, `master_prompt_versions`,
  `master_model_prices`), `trans_` for records the app produces (`trans_llm_calls`,
  `trans_jobs`) and `sys_` for the framework's own machinery (`sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `sys_audit_events`, `sys_worker_heartbeats`).
  Alembic keeps its revision in `sys_alembic_version`. Migrations and autogenerate only
  touch the tables in `app/db/tables.py`, by exact name, so a shared database's other
  tables are still left alone, but one with the same name would collide (give each fstack
  project its own database). AGENTS.md has the rule for new tables. Projects must act:
  - Back the database up, stop the API and worker, then run `uv run tasks.py migrate`. It
    moves the revision out of `fstack_alembic_version`, and revision `0004` renames the
    tables and their CHECK and foreign keys, keeping every row. MySQL copies the tables
    whose CHECKs it re-adds (`trans_llm_calls` among them), so a large usage log takes a
    while. There is no way back to 0.6.0 short of the backup.
  - With revisions of your own, `fstack update` leaves two Alembic heads: run
    `uv run python -m app.cli.merge_heads` in `backend/` (`fstack update` prints it). It
    orders the merge so a new database runs your revisions before `0004`, as your existing
    ones did.
  - Raw SQL of your own that names fstack's tables needs the new names. Your own
    `fstack_*` tables keep their names and keep working.
- **The API refuses request bodies over 1 MiB** with a 413, before reading them: by
  `Content-Length`, or by counting a streamed body as it arrives. An unauthenticated client
  can no longer make the single API process read and parse up to 20 MB of JSON. A run's
  `variables` or a job's `payload` that makes a body over 1 MiB is refused too.
- **Sign-in takes a body of at most 16 KiB, and a 422 lists at most 20 issues**, so a login
  padded with thousands of unknown fields can't make the API build and send a validation
  error for each one.
- **Private-network clients can no longer choose the address the login throttle counts.**
  The frontend's nginx sets `X-Forwarded-For` to the address it sees instead of appending
  to the client's, and the API image trusts the header only from Docker bridge networks
  (`172.16.0.0/12`, `192.168.0.0/16`) instead of every private range and localhost.
  Behind another proxy, set `FORWARDED_ALLOW_IPS` to its address or subnet, and never
  publish port 8000.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before.
  Scripts that read the queue or the environment from it must send the key.
- **models.dev prices are checked before they are stored or billed.** A context tier is
  kept only with a whole-number size and the rates that are finite numbers from 0 to 100,000
  USD per 1M tokens (as for a manual price); anything else from models.dev is dropped, and a
  stored rate outside that range counts as unknown. A cost that would overflow is recorded
  as unpriced (NULL) instead of failing the call after it was billed.
- **The development fallback encryption key is created private.** `backend/.data/` is made
  0700 and `encryption.key` is created 0600 in one step (no moment where others can read
  it), and when the API and the worker start at once, the second reads the first's key
  instead of writing its own.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).

### Template (typescript)

- **The same UI kit and size scale as the default template**: React Aria Components instead
  of Base UI and vaul, with the same changes for project code (`onPress`/`isDisabled`,
  react-aria triggers for menus and tooltips, `Field` without `htmlFor`, no drag on the
  Drawer).
- **Tables are named for what they hold** instead of `fstack_ts_`, as in the default
  template: `master_providers`, `master_prompts`, `master_prompt_versions`,
  `master_model_prices`, `trans_llm_calls`, `trans_jobs`, `sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `sys_audit_events` and `sys_worker_heartbeats`, with
  their keys and foreign key prefixed the same way. The migration history is
  `sys_migrations` instead of `fstack_ts_migrations`. `bun run db:migrate` now runs every
  journal entry it hasn't recorded, in journal order (drizzle's migrator skipped one older
  than the last it applied), and refuses a new database that already has a table its
  migrations would make. `drizzle.config.ts` filters on the exact names `schema.ts`
  exports, so a shared database's other tables are still left alone, but one with the same
  name would collide (give each fstack project its own database). Projects must act:
  - Back the database up, stop the API and worker, then run `make migrate`.
    `0002_table_names` renames the tables, their keys and the history in one go and keeps
    every row. It runs as a stored procedure, so the user that migrates needs CREATE
    ROUTINE and ALTER ROUTINE (root has both), and a MySQL-compatible server without stored
    procedures can't run it. There is no way back to 0.6.0 short of the backup.
  - With migrations of your own, `fstack update` leaves conflicts in
    `backend/drizzle/meta/_journal.json` and `meta/0002_snapshot.json`: run
    `bun run db:merge` (`fstack update` prints it). It keeps your entries and snapshots and
    puts the template's after them; then `make migrate`.
  - Raw SQL of your own that names fstack's tables needs the new names. Your own
    `fstack_ts_*` tables keep their names and keep working.
- **The right access key always signs in.** Sign-in compares the key before it looks at
  the failure count, so other people's wrong keys can no longer lock everyone out of the
  dashboard. Past 10 wrong keys in 15 minutes a wrong key still gets 429; the key itself
  (256 random bits from `fstack new`) is what stops guessing.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before.
  Scripts that read the queue or the environment from it must send the key.
- **models.dev prices are checked before they are stored or billed**, as in the default
  template: a context tier is kept only with a whole-number size and the rates that are
  finite numbers from 0 to 100,000 USD per 1M tokens (as for a manual price); anything else
  from models.dev is dropped, and a stored rate outside that range counts as unknown. A cost
  that would overflow is recorded as unpriced (NULL) instead of failing the call after it
  was billed.
- **The development fallback encryption key is created private.** Its folder is made 0700
  and the key file is created 0600 in one step (no moment where others can read it), and
  when the API and the worker start at once, the second reads the first's key instead of
  writing its own.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).

### Template (rust)

- **The dashboard is React instead of SvelteKit**, with the same UI kit, styles and shell as
  the default template: navigation on top or in a sidebar, an account menu with light and
  dark mode and sounds, toasts, and the worker status in the header. Agent lists runs and
  takes a question, a run's page shows its steps and asks for approval, and Usage gains a
  7/30/90-day range, a per-model breakdown and a status filter. `fstack update` removes
  the Svelte files a project left as they were, keeps the ones it changed (move that code
  into `frontend/src/features`), and adds the React ones; run `bun install`. The production
  build is now `frontend/dist/` instead of `frontend/build/`.
- **Configure → Layout**: a new `sys_settings` table
  (`backend/migrations/20261204175919_settings.sql`, apply it with `make migrate`) and
  `GET`/`PUT /api/settings` store the navigation layout for everyone who signs in.
- **The API reports more for the dashboard**: `/api/health` includes `environment`;
  `/api/usage/summary` takes `?days=` (1–365, default 30), scopes its totals to that range,
  lists every day of it (empty days too) and adds `by_model`; `/api/usage/calls` takes
  `?status=ok|error`.
- **Tables are named for what they hold** instead of `fstack_rs_`: `sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `trans_agent_runs`, `trans_agent_steps`,
  `trans_llm_calls` and `trans_notes`, and their keys and foreign key take the same
  prefixes. sqlx records applied migrations in `sys_migrations` instead of
  `_sqlx_migrations`, and the template's new migrations use timestamp versions so they
  can't collide with a project's own `0002_…`. Projects must act: back the database up,
  stop the API, then run `make migrate`. `20261204191036_table_names.sql` renames the
  tables and keeps every row, and the history moves to `sys_migrations` (another app's
  `_sqlx_migrations` stays put). Rename `fstack_rs_` in SQL of your own. The new names
  aren't unique to the project, so another app's table with the same name (another fstack
  project's, say) would collide: give each project its own database.
- **The right access key always signs in**, as in the TypeScript template. Sign-in compares
  the key before it looks at the failure count, so other people's wrong keys can no longer
  lock everyone out of the dashboard. Past 10 wrong keys in 15 minutes a wrong key still
  gets 429; the key itself (256 random bits from `fstack new`) is what stops guessing.
  Sign-in runs at READ COMMITTED, so sign-ins at the same moment no longer deadlock.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before,
  now with `"status": "ok"` beside `ok`. Scripts that read the queue or the environment
  from it must send the key.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).

## 0.6.0 — 2026-12-04

### Template (default)

- **`uv run tasks.py db-up` uses a MySQL that already listens on 127.0.0.1:3306**
  (`DB_PORT`) instead of starting Apple container or Docker Compose, which failed on the
  taken port. `seed` creates the project's database there, as before.
- **The header shows the worker's status instead of a theme toggle**: a dot that pulses
  while a worker is online, with the counts (online, queued, running) in its tooltip, or how
  to start one when it's offline. The sidebar shows the dot alone. `/api/health` is polled
  every 15 seconds. Light and dark mode stay in the account menu.
- `vite.config.ts` imports `src/app/brand.ts` with its extension, so Vite 8 no longer warns
  about `configLoader: 'native'` on `dev` and `build`.

### Template (typescript)

- **The TypeScript template has the default template's features**, on Bun, Hono, Drizzle
  and Effect with the official OpenAI, Anthropic, Google and AWS SDKs:
  - **Configure → Providers**: OpenAI and any OpenAI-compatible URL (chat or responses),
    Anthropic, Bedrock, Gemini, Cloudflare Workers AI and Microsoft Foundry. Keys are
    encrypted at rest (AES-256-GCM, `APP_ENCRYPTION_KEY`); saving tests a provider and
    loads its models. **Models** shows models.dev prices and takes manual ones that a sync
    keeps, and **Layout** puts the navigation on top or in a sidebar for everyone.
  - **Prompts** are versioned: autosaved drafts, immutable published versions with a
    SHA-256 digest, an active version and rollback, and `backend/prompts/*.md` files that
    `make seed` turns into prompts (a changed file becomes a draft).
  - **Run** picks a prompt, its version, a provider and a model, with optional temperature,
    max tokens and retries; rate limits and overloads are retried, timeouts never. Every
    attempt is a row in Usage, with cost from models.dev rates or **unpriced**.
    `runPrompt()` does the same from code, with typed JSON for prompts listed in
    `src/llm/outputs.ts`.
  - **Background jobs** leased in MySQL and a worker (`make worker`) that never replays a
    job whose lease it lost. **The header shows the worker's status** instead of a theme
    toggle: a dot that pulses while one is online, with the queued and running jobs in its
    tooltip, or how to start one. Light and dark mode stay in the account menu.
  - **Usage → Clear usage** deletes the recorded calls.
- **The default template's tasks:** `make seed`, `key`, `prices`, `api`, `web`, `worker`,
  `test`, `lint` and `build` join `setup`, `db-up`, `db-down`, `migrate`, `revision`, `dev`
  and `check`, each wrapping a `bun run` script. `make revision m=add_widgets` names the
  migration. Projects also get `CLAUDE.md`, `.claude/launch.json`, a GitHub Actions
  check and Dockerfiles for the API (the worker runs from the same image) and the
  dashboard behind nginx, like the default template's.
- **Breaking: `APP_LLM_*` is gone.** Providers live in the database now: add yours in
  Configure → Providers, or set `APP_BOOTSTRAP_PROVIDER_KIND`, `…_BASE_URL`, `…_API_KEY`
  and `APP_BOOTSTRAP_MODEL` and run `make seed`. Run `make migrate` (or `make seed`) for
  the new migration, and set `APP_ENCRYPTION_KEY` before serving with
  `APP_ENVIRONMENT=production`. The built-in Summarize prompt is gone too: create prompts in
  the dashboard or in `backend/prompts`.

### Template (rust)

- **The header shows the agent workers' status**: `/api/health` adds `worker` (`online`,
  `workers`, `queued`, `running`), and the header polls it every 15 seconds. The workers run
  inside the API, so they show offline exactly when it doesn't answer.

## 0.5.1 — 2026-12-04

### Template (default)

- **Microsoft Foundry as a provider**: a resource and its key, on Foundry's OpenAI v1
  endpoint (GPT, DeepSeek, Grok…) or its Anthropic endpoint for Claude. Foundry can't list
  a resource's deployments for an API key, so you type their names and pick one on a run.
  A Foundry base URL in the wrong shape is refused with the one it should be.

### Template (typescript)

- **`bun run db:migrate` creates the database if it's missing**, so a MySQL you already
  run works without Compose or a manual `CREATE DATABASE`. The user in `APP_DATABASE_URL`
  needs the right to create it.
- **A Makefile for macOS and Linux.** `make setup`, `db-up`, `db-down`, `migrate`,
  `revision`, `dev` and `check` wrap the `bun run` scripts, and `make help` lists them.
  `make db-up` uses a MySQL that already listens on 127.0.0.1:3306 instead of starting
  Compose. `fstack new` prints the `make` tasks under "Next:".
- `backend/.env.example` and the README show how to point `APP_LLM_BASE_URL` at Microsoft
  Foundry.

### Template (rust)

- **A Makefile for macOS and Linux** with the same tasks (`build` instead of `revision`).
- `backend/.env.example` and the README show how to use Microsoft Foundry.

## 0.5.0 — 2026-12-03

### fstack

- **A template's manifest says what to run after an update.** `update = [{ paths, run,
  comment }]` in `fstack-template.toml` prints `run` when `fstack update` touched a file
  matching one of the `paths` globs. The TypeScript template's `bun install` and
  `bun run db:migrate` hints moved there; the default template keeps its own.
- `Cargo.lock` and `package-lock.json` stay out of new projects like the other lockfiles
  (the project's install writes its own), and `target/` and `.svelte-kit/` are never copied.
- `fstack doctor` checks for `cargo`.

### Template (rust)

- **New template: `fstack new my-app -t rust`.** A Rust API (Axum, SQLx on MySQL, genai) and
  a Svelte dashboard (SvelteKit, static) with access-key sign-in, an **Agent** page and
  **Usage**. Each question is a durable run: model turns and tool calls are journaled steps
  that a restart replays instead of repeating, run by workers inside the API process with
  leases, and `save_note` waits for a person's approval. Every provider request is recorded
  with tokens, cost (from `APP_LLM_*_RATE`) and latency. `bun run check` runs rustfmt,
  clippy, the Rust tests, svelte-check, Vitest and the build; `TEST_DATABASE_URL` adds the
  MySQL integration test. It asks for the API and web ports and the accent.

## 0.4.3 — 2026-12-03

### fstack

- `fstack new` writes `APP_DATABASE_URL` with the MySQL scheme the template's
  `backend/.env.example` uses (`mysql://`, `mysql+pymysql://`…), instead of always
  `mysql+pymysql://`.
- `fstack update` in a TypeScript project prints `bun install` when a `package.json`
  changed and `bun run db:migrate` when the template added Drizzle migrations, instead of
  the default template's `tasks.py` hints. `fstack doctor` notes that the template runs on
  `bun`.

### Template (typescript)

- **New template: `fstack new my-app -t typescript`.** A Bun workspace with a Hono API
  (Zod/OpenAPI contracts, Drizzle on MySQL) and the same React dashboard: access-key
  sign-in, Run for the included Summarize prompt against one OpenAI-compatible model, and
  Overview and Usage with tokens, cost and latency per call. Provider calls retry only on
  429/503, within a 90-second budget. `bun run check` type-checks, tests and builds; set
  `TEST_DATABASE_URL` to add the MySQL integration test. It asks for the API and web ports
  and the accent, not `--pm`.

## 0.4.2 — 2026-11-17

### Template (default)

- **Configure → Layout: navigation on top or in a sidebar**, chosen from the dashboard
  for the whole workspace. The sidebar groups the pages (Workspace, Settings), shows the
  environment under the app's name and the account at its foot, and sets the page on an
  inset sheet; the current page is a raised chip that springs between routes. The switch
  cross-fades, and below 768px the sidebar folds back into the header.
  - Stored in a new `fstack_settings` table (`GET`/`PUT /api/settings`), so **run
    `uv run tasks.py migrate`** after `fstack update` (migration `0003`). Settings with no
    row read as their defaults in `services/settings.py`; adding one needs no migration.
- **The logo and favicon follow the project's name.** Both show its initials ("Acme
  Console" → AC) on the accent, instead of a fixed "F". `APP_NAME` moved to
  `frontend/src/app/brand.ts`; `vite.config.ts` draws the favicon from it and from the
  accent in `tokens.css`, so renaming the app or changing the accent updates both.
  `public/favicon.svg` is gone.

## 0.4.1 — 2026-11-16

### Template (default)

- **Highlighted, copyable payloads in the call drawer** (Usage → a request). System, User
  and Response sit in labelled blocks with syntax highlighting (JSON, also inside prose,
  prompt markdown and `{{placeholders}}`), a **Copy** button, and folding past ~16 lines.
  In the User message, each template variable's value is marked with its name, matched
  against the prompt version's template, so older calls get the marks too. A Response that
  is a JSON document is pretty-printed, and the drawer header copies the whole call as
  JSON. New primitives: `ui/CodeBlock` and `ui/CopyButton`. No migration, no new
  dependency.

## 0.4.0 — 2026-11-16

### Template (default)

- **Tables start with `fstack_`** (`fstack_llm_calls`, `fstack_prompts`…), so a project can
  share a database that already has other tables. Alembic keeps its revision in
  `fstack_alembic_version` and autogenerate only sees `fstack_*` tables, so another app's
  tables and its own `alembic_version` are left alone. CHECK and foreign key names take the
  prefix too (MySQL scopes them to the database); index names don't change.
  - The first `uv run tasks.py migrate` (or `seed`) after `fstack update` renames an
    existing project's tables, CHECK and foreign keys, and moves its revision out of
    `alembic_version`. Data stays as it is.
  - Raw SQL and revisions of your own that name fstack's tables need the new names; tables
    you added yourself keep theirs.
- `fstack_model_prices` keeps only the models.dev catalogs in use: the first-party ones (the
  fallback for gateways and "best match" providers) plus each provider's pricing catalog,
  instead of every catalog (~8,000 rows). Saving a provider loads its catalog when it isn't
  there yet; a failed download still saves the provider. The next `uv run tasks.py prices`
  (or **Sync from models.dev**) drops catalogs no provider uses.
- **Cloudflare Workers AI provider.** A **Workers AI** preset on Configure → Providers takes
  the account id and an API token (Workers AI Read + Edit). It is stored as an
  OpenAI-compatible provider at `https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1`
  (Chat Completions, or Responses for gpt-oss), so there is no migration. **Load models**
  lists the account's Text Generation models through Cloudflare's model search (Workers AI
  has no `/models`), and calls are priced from the `cloudflare-workers-ai` catalog, also
  when the provider's pricing catalog is left blank.
- **No example prompts.** `backend/prompts/rewrite.md` and `summarize.md` and the `Summary`
  output are gone, so a new project starts with an empty Prompts page. `fstack update`
  removes the two files where you left them unchanged; prompts already in the database
  stay. Keep `summarize` structured by listing your own model in `app/llm/outputs.py`.
- **Five pricing catalogs by default**: OpenAI, Anthropic, Google, Bedrock and Cloudflare
  Workers AI (Mistral, xAI and DeepSeek are no longer loaded unless a provider uses them).
  The next `uv run tasks.py prices` drops the ones no provider uses.
- The **OpenRouter** and **Ollama** presets are gone from Configure → Providers; the OpenAI
  preset still takes any OpenAI-compatible URL.
- The Overview page drops the **Setup** checklist; the spend chart takes the full width.
- Tables (latest requests, usage requests, models) no longer sit under a panel header:
  their title and filters are a `SectionHeader` above the panel.
- **Sound is off by default.** The account menu's **Enable sounds** turns it on, and the
  choice is remembered per browser.

## 0.3.0 — 2026-11-10

### fstack

- Runs on Windows. `fstack new` and `fstack update` no longer stop at the first file they
  write (`O_NOFOLLOW` is POSIX-only), keep files byte for byte (no CRLF), read and print
  UTF-8 whatever the console's code page, and run `pnpm.cmd`-style tools. Windows files
  have no executable bit, so there a mode never counts as a change.
- fstack's own files are LF on every OS (`.gitattributes`), so a Windows checkout renders
  templates as they are.
- `fstack doctor` drops `python3` (uv brings Python), lists `make` as an optional shortcut,
  and Apple `container` only on macOS.
- After `fstack update`, the next steps are one command per line and name the project's
  `tasks.py` when it has one.

### Template (default)

- **`tasks.py`** runs every task on macOS, Linux and Windows: `uv run tasks.py dev`,
  `uv run tasks.py help` for the list. It replaces `scripts/mysql.sh` (removed), and the
  Makefile now only forwards to it, so `make dev` still works on macOS and Linux.
- `.gitattributes` keeps the project's files LF on every OS, which `fstack update` merges
  against.
- Docs, error messages, `.claude/launch.json` and CI name `uv run tasks.py <task>`.
- The `revision` task takes the message as words: `uv run tasks.py revision add widgets`
  (`make revision m="add widgets"` still works).

## 0.2.0 — 2026-11-09

### fstack

- `fstack update` merges what changed in a project's template since it was made (or last
  updated) into it, file by file, keeping the project's own edits; overlapping edits get
  conflict markers. `--dry-run`, `--from <rev>`, `--allow-dirty`.
- `fstack new` writes `.fstack.json` (fstack version and commit, template, answers).
  Projects made before it are adopted from their `chore: scaffold …` commit.
- Several templates: each is `templates/<name>/` with an `fstack-template.toml` (answers,
  install and next steps). The original one is `default`; `fstack new -t <name>` picks
  another, and `fstack doctor` lists them.
- `fstack template add <name> --from <path|git url> [--ref <branch|tag|commit>]` turns an
  existing repo into a template (`fstack new` in reverse).
- `fstack update` and `fstack new --force` no longer write or delete through a symlink
  (or a symlinked `.fstack.json`) that leads outside the project or into `.git`; they
  stop with an error and change nothing. Symlinks that stay inside the project work as
  before.
- `fstack new` creates `backend/.env` (MySQL root password, app keys) readable only by
  you from the start, instead of narrowing its permissions after writing it.

### Template (default)

- The theme toggle no longer lags one step behind: the sun/moon icon and the dark-mode
  state showed the previous theme.
- An Anthropic or Google provider saved without an API key is refused instead of quietly
  using the server's `ANTHROPIC_API_KEY` / `GOOGLE_API_KEY` / `GEMINI_API_KEY` (which, for
  Anthropic, went to whatever base URL the provider named). Save the key on the provider.
- Parsing a structured-output reply no longer slows down on a reply that opens a code
  fence and then has a very long run of newlines.

## 0.1.0

First release: `fstack new` and `fstack doctor`, and the FastAPI + llmfy + MySQL + React 19
template.
