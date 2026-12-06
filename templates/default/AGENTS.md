# Fstack Starter — conventions

Scaffolded with **fstack**. FastAPI + llmfy + MySQL backend, React 19 + Vite dashboard.

## Layout

```
backend/   FastAPI app (uv). app/{api,services,llm,db,core,workers,cli}, prompts/*.md, alembic/
frontend/  React + Vite + Tailwind v4. src/{app,features,ui,lib,styles}
```

## Backend rules

- Dependencies flow `api → services → db/core/llm`. Routes hold no SQL and no business rules.
  `workers/` and `cli/` call services. Services never import `api` or FastAPI.
- Services take `(db, actor, ...)`, never commit or roll back, and raise `core/exceptions`
  (`NotFound`, `Conflict`, `Unprocessable`, `ProviderError`…). One transaction per request.
- SQL is plain text with `?` placeholders through `db.session.Connection`; every `INSERT`
  lists its columns. Reserved words (`key`, `system`) are back-quoted.
- Schema changes go through Alembic only (`uv run tasks.py revision "…"`), never `create_all`,
  never edit an applied revision. Tables: InnoDB, utf8mb4_bin, JSON in LONGTEXT,
  ISO timestamps (`stamp()`), uuid ids (`uid()`), integer `revision` for optimistic locks.
- Table names start with what the table holds (new tables too):
  `master_` reference and configuration data people maintain (providers, prompts, prices);
  `trans_` records the app produces as work happens (calls, jobs);
  `sys_` the framework's own machinery (sessions, login attempts, settings, audit log,
  worker heartbeats, migration bookkeeping: `sys_alembic_version`).
- The database can be shared with other apps: Alembic only sees the tables in
  `app/db/tables.py` (and modules' `tables_<m>.py`), by exact name, never "every `sys_*`
  table", so another app's table with the same name as one of ours would collide (two
  fstack projects can't share one). A table taken out of `tables.py` isn't dropped by
  autogenerate: write `op.drop_table` in the revision. CHECK and foreign key names carry
  the full table name (MySQL; SQLite keeps what revisions 0001–0003 named them); index
  names drop the category (`ix_jobs_status`). A project's own `fstack_*` tables from
  before revision 0004 keep working; rename them in a revision of your own when you like.
- After `fstack update` adds revisions to a project with its own, join the two heads with
  `uv run python -m app.cli.merge_heads` (in `backend/`): a new database then runs the
  project's revisions first, as existing ones did. Leave those revisions on the old names.
- Auth is one access key (`APP_ACCESS_KEY`): no users, no roles. Protected routes take
  `actor: Actor` — `{"id": "dashboard"}` (cookie session) or `{"id": "api"}` (bearer key).
- New env vars become `Settings` fields (`APP_` prefix) — never read `os.environ` elsewhere.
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
- Large bodies only under `/api/uploads` (`routes/uploads.py`, the one `MAX_BODY_BYTES`
  above 1 MiB): raw-body routes with no body parameter, streamed to a temp file with
  `_upload.receive(request, limit)` after `Actor`. Every JSON route keeps 1 MiB, signed
  out too (FastAPI reads a body parameter before the access key is checked).

## LLM rules (provider-agnostic)

- Application code runs a **prompt** on a provider + model:
  `runs.run_prompt("summarize", {"text": ...}, provider="OpenAI", model="gpt-5.4-mini")`.
  Never import an SDK outside `app/llm/`.
- Temperature and max tokens are optional; unset = the model's own default (never invent one).
  A model that refuses `temperature` is asked once more without it, and that provider's
  model goes without it for the rest of the process.
- A prompt that must return typed JSON is listed in `app/llm/outputs.py` (prompt key →
  pydantic model, or a key prefix in `FAMILIES` for variants), or in a module's
  `app/llm/outputs_<m>.py`; the run validates it and allows one correction round-trip.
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
- Only `app/llm/backends.py` (and `media.py`) knows SDK specifics (llmfy models, timeouts,
  retries off). `backends.watch` reads each answer's finish reason from the SDK call llmfy makes, so
  it works with a client built per call (as shipped) or shared between calls.
- Prompts are versioned: draft → published (immutable, SHA-256 digest) → active pointer.
  `prompts/*.md` seeds new prompts; a changed file becomes a *draft* to review in the UI.
- Every provider request is a row in `trans_llm_calls` (tokens incl. cache, cost_usd, rate
  snapshot, latency, prompt version). Cost uses models.dev prices; unknown = NULL
  ("unpriced"), never 0. A request that hears or speaks records its `capability` and what
  it was billed for in `Usage` (`audio_seconds`, `characters`, the audio and image share
  of its tokens); `pricing.cost_usd` prices those from `unit_rates`, and
  a unit the rates lack leaves the whole call unpriced.
- A conversation (`client.chat(spec, system, turns, tools)`) sends `backends.Turn`s (user
  text and images, assistant text and tool calls, tool results) in each provider's format
  and returns the model's `Reply`: tool calls come back unrun, for the caller to run (or to
  ask a person first). Tools are `services/tools.py` entries (or a `tools_<m>.py` module's
  TOOLS): typed arguments, `read_only` for ones that change nothing, `describe` for the
  sentence a person approves; a tool answers with text, never raises at the model.
  `runs.call_with_retries` gives any provider request a run's throttle, retries and
  `Recorder` row. Requests that aren't a prompt's are recorded under a reserved key that
  starts with ":" (`:playground`), which no prompt key can.
- Agents (`services/agents.py`) run as `agent.run` jobs. A step of a run (model turn,
  tool call, approval) is written once per name, by the lease holder only
  (`INSERT … SELECT … FROM trans_jobs WHERE … lease_token=?`), and a run replays its
  journal before it asks the model anything. Keep a tool that writes idempotent per
  `(run, step)`: `ToolContext.step` names the step.
- Transcription and speech aren't llmfy's: `app/llm/media.py` calls the providers' SDKs
  for them (the one other module that may), and `media.supports(kind, base_url,
  capability)` says which providers can. A probe lists each capability's models
  (`master_providers.media_models`) beside the text ones. Audio is decoded only by
  `core/audio.py` (PyAV), and only after `services/files.sniff` names an audio or video
  type: FFmpeg's playlist formats can open other files.

## Frontend rules

- Server state lives in TanStack Query. `lib/hooks.ts` owns the keys + endpoints that core
  pages or more than one feature use, and a feature's or module's own
  `features/<m>/hooks.ts` owns the rest. No global stores.
- UI primitives come from `src/ui` (react-aria-components, OverlayScrollbars, torph,
  notch-toast). Pages compose them; don't restyle primitives inside features. Buttons take
  `onPress` and `isDisabled`; a Menu or Tooltip trigger must be a ui `Button`/`PlainButton`
  (or `Focusable`). Inside `<Field label>` an Input, Textarea, Select or ModelPicker is
  labelled automatically — no ids.
- The kit (`src/ui/index.ts`): Button, PlainButton, Input, Textarea, Select, ModelPicker,
  SearchField, Switch, Checkbox, Segmented, Radio, Dropzone, FileButton · Dialog,
  ConfirmDialog, Drawer, Menu,
  Tooltip · Panel, Card, PageHeader, SectionHeader, Tabs, Field, Disclosure, Chip, Dot, Kbd,
  Empty, Skeleton, Spinner, Progress, Stat, BarChart, Meter, CodeBlock, CopyButton, Morph,
  AudioPlayer, ScrollArea · Table, Pagination, ActionBar, SaveBar.
- Lists are a `Table` (react-aria grid: arrow keys, Enter opens a row) with `columns` and
  `rows`: `sortValue` sorts in the browser, `sortable` leaves it to the server; `loading`
  draws skeleton rows, `empty` an `<Empty>` (shown alone when there are no rows),
  `onRowAction` opens a row. Ticks are `selected` + `onSelectedChange`, a Set of ids that
  outlives paging (shift-click or Shift+↑/↓ for a range), with an `ActionBar` for what to
  do with them. Rows that open or tick can't be drag-selected, so values people copy belong
  in the row's detail (`CopyButton`). Plain `.table` markup (the Prompts list) is still fine
  for a short list that doesn't sort, page or tick, but only `Table` rows open from the
  keyboard. Paged lists keep their size with `usePageSize()` and put `Pagination` in the
  panel foot; it moves a page left past the end back to the last one. A form with unsaved
  edits ends with a `SaveBar`. Helpers in `lib/`: `sortRows`, `rangeSelect`, `neighbours` (a
  detail view's previous/next), `pageSize`, `download` (`downloadFile`, `saveBlob`,
  `filenameFrom`; `getFile` in `lib/api.ts` for the bytes).
- Interactive states are react-aria data attributes (`data-hovered`, `data-pressed`,
  `data-focus-visible`, `data-selected`, `data-disabled`); popovers, dialogs and tooltips
  animate from `data-entering` / to `data-exiting`. Style those, not `:hover`/`:focus`.
- Styling: tokens in `styles/tokens.css`, kit classes in `styles/kit.css`, Tailwind utilities
  for layout. Neutral surfaces, one accent, hairline rings — no loud gradients.
- Motion: 120–280 ms, `--ease-out`, interruptible transitions; everything respects
  `prefers-reduced-motion`. Numbers that change use `<Morph>`.
- Text sizes: 13px body, 12px secondary, 20px page titles (`text-2xs` 11 … `text-xl` 20).
- Sizes come from one scale (`styles/tokens.css`): xs 24 / sm 28 / md 32 / lg 36 px, each
  with its text (11/12/13/14) and icon (12/14/16/16) size. Page-header actions are md,
  panel heads, section heads and toolbars sm, panel feet xs. Selects and Segmented take
  the same `size` as the buttons beside them. Form grids are `gap-x-3 gap-y-4`.
- The app's name lives in `src/app/brand.ts`. The logo (`BrandMark`) and the favicon
  (`vite.config.ts`) are drawn from `APP_NAME` and the accent: never hard-code either.
- Workspace-wide preferences (the navigation layout today) are `services/settings.py`
  keys with a default, read with `useSettings()`; Configure → Layout edits them.

## Modules

A feature can plug in by adding files next to a registry instead of editing it
(`app/core/discover.py`), so `fstack update` never merges into the registries. A default
project has none; every hook is then a no-op. `<m>` is the module's name:

- `backend/app/api/routes/<m>.py` with a `router` (prefix `/api/<m>`, every route takes
  `Actor`): `create_app()` mounts it after the routes `app/api/router.py` registers, in
  name order (`app/api/modules.py`). A router served already (registered there, or included
  by one that is) or included by another module's router isn't mounted again; helpers
  that are no router of their own go in a `_name.py` module, never picked up. Bodies are
  capped at 1 MiB: a module that takes larger files sets `MAX_BODY_BYTES`, which applies
  under its prefix, and reads such a body in the endpoint, after `Actor` (`await
  request.body()`; `upload(path, file)` in `lib/api.ts` sends one): a body parameter is
  read before the access key is checked.
- `backend/app/db/tables_<m>.py`: tables on `tables.metadata`, built like the core ones
  (`MYSQL`, `ts()`, `large_text()`). Their names are plain `master_`/`trans_`/`sys_` ones
  like the core's, with no module infix (`trans_participants`), so all tables share one
  namespace. No foreign keys into the core tables. Autogenerate doesn't check that a name
  is free: the module's first revision starts with these lines, so it stops before it
  creates anything (MySQL commits each table on its own):

  ```python
  taken = sorted({"master_x", "trans_y"} & set(sa.inspect(op.get_bind()).get_table_names()))
  if taken:
      raise RuntimeError(f"This database already has {', '.join(taken)}: nothing was changed.")
  ```
- `backend/app/workers/handlers_<m>.py`: `HANDLERS` (and `CHECKS`) of its job kinds, merged
  by `handlers.registered()` (what the jobs service and the worker read; it may import
  `JobContext` and any service).
- `backend/app/llm/outputs_<m>.py`: an `OUTPUTS` dict, read with `outputs.OUTPUTS` through
  `app.llm.output.registered()` (runs and the prompts service).
- `frontend/src/features/<m>/module.ts`: `export default { routes, tabs, configure }
  satisfies Module` (`src/app/modules.ts`): routes beside the core pages, tabs before
  Settings, pages under Configure, each on a path no other page uses (`router.test.ts`). It
  loads with the shell: pages behind `lazy`, icons with `createElement`, types imported as
  types.
- Revisions: fstack's are four digits, default's 0001–0999 and an overlay template's its
  own thousand (1001–1999 for the first); a project's own, its modules' too, are Alembic's hex.

The API and the worker load every module as they start, so a job kind or output key
defined twice, a module without its `HANDLERS` or `OUTPUTS`, or one that reads its registry
while it is imported (an import cycle) stops them there. `tests/test_discover.py` imports
each module first in a fresh interpreter, and `test_security` holds every route, a
module's too, to the access key.

## Commands

`uv run tasks.py setup · db-up · seed · dev · worker · test · lint · check` (see
`uv run tasks.py help`); `make <task>` is the same on macOS/Linux. Backend tests run on
SQLite; with `TEST_DATABASE_URL` (a `mysql://` server URL) the ones taking `any_database`
or `mysql_database` also run on MySQL, each in a scratch database dropped afterwards.
Commits follow Conventional Commits.
