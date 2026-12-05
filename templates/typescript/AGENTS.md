# Fstack Starter — conventions

Scaffolded with **fstack**. Bun + Hono + Drizzle/MySQL backend, React 19 + Vite dashboard.

## Layout

```
backend/   Bun + Hono API. src/{routes,services,llm,cli}, contracts.ts, schema.ts, worker.ts,
           drizzle/ (migrations), prompts/*.md
frontend/  React + Vite + Tailwind v4. src/{app,features,ui,lib,styles}
```

## Backend rules

- Dependencies flow `routes → services → db/llm`. A route file (`src/routes/<area>.ts`,
  `register<Area>(app, deps, auth)`, listed in `app.ts`) holds no SQL and no business rules.
  `worker.ts` and `cli/` call services. Services never import routes or Hono.
- Services take `(db: Executor, actor, …)`: the pool or a transaction, so the caller decides
  the transaction. They throw `ApiError` (`notFound`, `conflict`, `unprocessable`… in
  `errors.ts`) with a message that is safe to show.
- HTTP request and response contracts are Zod schemas in `contracts.ts`, registered with
  `@hono/zod-openapi`. The frontend imports their types type-only, so the file stays
  browser-safe: no imports besides `@hono/zod-openapi`.
- Queries use Drizzle against `schema.ts`. Schema changes go through `make revision`
  (drizzle-kit), reviewed, then `make migrate`; never edit an applied migration. Ids are
  uuid `char(36)`, timestamps UTC ISO strings (`stamp()`), JSON in `json` columns, and
  rows edited concurrently carry an integer `revision`.
- Name a new table by what it holds, and its index and key names with the same prefix
  (`trans_calls_created`, `sys_sessions_expiry`):
  `master_` reference and configuration data people maintain (providers, prompts, prices);
  `trans_` records the app produces as work happens (calls, jobs);
  `sys_` the framework's own machinery (sessions, login attempts, settings, audit log,
  worker heartbeats, migration bookkeeping: `sys_migrations`).
- The database can be shared with other apps: migrations touch only the tables they name,
  and drizzle-kit only sees the tables `schema.ts` defines, by exact name (`tablesFilter`
  in `drizzle.config.ts`), never "every `sys_*` table". The prefixes don't make names
  unique: another app's table with one of these names (another fstack project's
  `sys_sessions` or `sys_migrations`) would collide, so such a project needs a database of
  its own. A project's own `fstack_ts_*` tables from before `0002_table_names` keep working.
- `src/migrate.ts` applies every journal entry the database hasn't recorded, in journal
  order, not only those newer than the last one applied (drizzle's own rule). After
  `fstack update` brings migrations into a project with its own, run `bun run db:merge`:
  fstack's go after the project's in `drizzle/meta`, so a new database runs the project's
  first, as existing ones did. Leave the project's applied migrations on the old names.
- Auth is one access key (`APP_ACCESS_KEY`): no users, no roles. Protected routes use
  `auth.requireActor`; the actor is `via: "dashboard"` (cookie session, CSRF on writes) or
  `via: "api"` (bearer key).
- Every env var is read in `config.ts` (`readConfig`) and nowhere else.
- Never call a model while holding a DB transaction. Auto-retry only failures the provider
  never processed (rate limit, overload, connection refused; `src/llm/errors.ts`), never a
  timeout — it may already be billed. Jobs that lose their lease become `interrupted`.
- Runs can be stopped: `run(deps, input, { signal })`. The API stops a run when its client
  disconnects, the worker when its job is cancelled. Keep long loops checking the signal.

## LLM rules (provider-agnostic)

- Application code runs a **prompt** on a provider + model:
  `runPrompt(deps, "summarize", { text }, { provider: "OpenAI", model: "gpt-5.4-mini" })`.
  Never import an SDK outside `src/llm/`.
- Temperature and max tokens are optional; unset = the model's own default (never invent one).
- A prompt that must return typed JSON is listed in `src/llm/outputs.ts` (prompt key → Zod
  schema); the run validates it and allows one correction round-trip.
- Only `src/llm/backends.ts` knows SDK specifics (the official OpenAI, Anthropic, Google
  and AWS SDKs; app timeouts, SDK retries off). The runs service retries with Effect.
- Prompts are versioned: draft → published (immutable, SHA-256 digest) → active pointer.
  `prompts/*.md` seeds new prompts; a changed file becomes a *draft* to review in the UI.
- Every provider request is a row in `trans_llm_calls` (tokens incl. cache, cost_usd,
  rate snapshot, latency, prompt version). Cost uses models.dev prices; unknown = NULL
  ("unpriced"), never 0.

## Frontend rules

- Server state lives in TanStack Query (`lib/hooks.ts` owns keys + endpoints). No global
  stores. Response types come from `backend/src/contracts.ts` through `lib/types.ts`.
- UI primitives come from `src/ui` (react-aria-components, OverlayScrollbars, torph,
  notch-toast). Pages compose them; don't restyle primitives inside features. Buttons take
  `onPress` and `isDisabled`; a Menu or Tooltip trigger must be a ui `Button`/`PlainButton`
  (or `Focusable`). Inside `<Field label>` an Input, Textarea, Select or ModelPicker is
  labelled automatically — no ids.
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
- Workspace-wide preferences (the navigation layout today) are `services/settings.ts`
  keys with a default, read with `useSettings()`; Configure → Layout edits them.

## Commands

`make setup · db-up · seed · dev · worker · test · lint · check` (see `make help`); each
wraps a `bun run` script in `package.json`, which is what to run on Windows. Add a task to
`package.json` first, then its `make` target. fstack's templates share one task list, so
`bun run db:merge` (after an `fstack update` that brings migrations, see README) is the one
script without a target. Commits follow Conventional Commits.
