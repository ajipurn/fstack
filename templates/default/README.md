# Fstack Starter

<!-- fstack:with backend frontend -->
FastAPI · MySQL · the providers' SDKs · React 19 · Vite · TanStack Query · pui · Tailwind v4.
<!-- fstack:end -->
<!-- fstack:only backend -->
FastAPI · MySQL · the providers' SDKs. An API with no dashboard of its own.
<!-- fstack:end -->
<!-- fstack:only frontend -->
React 19 · Vite · TanStack Query · pui · Tailwind v4. fstack's dashboard, for an fstack API
that runs elsewhere.
<!-- fstack:end -->

## Run it

```bash
# fstack:with backend
uv run tasks.py db-up     # MySQL: Apple container or Docker, or the one already on :3306
uv run tasks.py seed      # create the database if missing, migrate, prompts, prices
# fstack:end
# fstack:with backend frontend
uv run tasks.py dev       # API :8710 + web :5710
# fstack:end
# fstack:only backend
uv run tasks.py dev       # API :8710
# fstack:end
# fstack:only frontend
uv run tasks.py dev       # web :5710, calling the API on :8710
# fstack:end
# fstack:with backend
uv run tasks.py worker    # background jobs, in another terminal
# fstack:end
```

`tasks.py` runs the same on macOS, Linux and Windows; on macOS/Linux `make <task>` is a
shortcut (`uv run tasks.py dev`). `uv run tasks.py help` lists every task.

<!-- fstack:with backend -->
`db-up` uses whichever runtime is running, Apple's `container` first (macOS). With Apple
container every project shares one `mysql` container; with Docker each project runs its
own from `compose.yaml`. If a MySQL already listens on 127.0.0.1:3306 (`DB_PORT`), from
another runtime or a server you run, `db-up` starts nothing and the project uses it; for
one elsewhere, point `APP_DATABASE_URL` at it. The app connects as root (`APP_DATABASE_URL`) and `uv run tasks.py seed`
creates the project's database. It can also share a database that already has other
tables: migrations only touch the tables `backend/app/db/tables.py` defines, by exact name,
and Alembic keeps its revision in `sys_alembic_version`, so another app's tables and its
`alembic_version` are left alone. Another app's table with the same name as one of these
(`master_prompts`, `trans_jobs`, `sys_sessions`…) would collide, so two fstack projects,
of any template, can't share one database. `fstack new` puts root's password in
`APP_DATABASE_URL`: `DB_ROOT_PASSWORD` if you export it (once in `~/.zshrc`, or `setx` it on
Windows) for a MySQL you already run, else one you type or one it generates. A MySQL
`db-up` creates gets that password (`DB_ROOT_PASSWORD` wins when set), never a default like
`root`. In a fresh clone, copy `backend/.env.example` to `backend/.env` and put a password
after `root:` in `APP_DATABASE_URL`: `db-up` refuses to create MySQL without one. The Apple
container is shared: before you create another project, export `DB_ROOT_PASSWORD` with the
password from the first one's `backend/.env`. Force a runtime with `DB_RUNTIME=docker` in
the environment; use a container with another name via `DB_CONTAINER=…`. `db-down` on Apple
container stops the shared container for every project.

<!-- fstack:end -->
<!-- fstack:with backend frontend -->
Sign in with `APP_ACCESS_KEY` from `backend/.env`, then:

1. **Configure → Providers**: connect OpenAI (or an OpenAI-compatible URL), Anthropic,
   Bedrock (Converse or Mantle), Gemini, Cloudflare Workers AI (account id + API token) or
   Microsoft Foundry (resource + key; OpenAI v1 for GPT, DeepSeek, Grok… or Claude).
   Adding one tests it and loads its model list. Foundry can't list a resource's
   deployments for an API key: type their names, and pick a deployment name on a run.
2. **Prompts**: create one here, or add `backend/prompts/<key>.md` and run
   `uv run tasks.py seed`.
3. **Playground**: talk to any provider's model. Pick a provider and a model, write a
   system message (or start from a published prompt), and send messages, with images
   (attach, drop or paste them) and read-only tools if you like. `{{placeholders}}` get a
   field each. **Save as prompt** keeps the system message and the first user message as
   a new prompt. The conversation stays in the browser; **Usage** shows every request
   with tokens, cost and latency, under the prompt version it started from or
   `:playground`.

<!-- fstack:end -->
<!-- fstack:only backend -->
There is no dashboard here, so set up over the API, with `APP_ACCESS_KEY` from `backend/.env`:

1. **Providers**: fill in `APP_BOOTSTRAP_PROVIDER_KIND` and the lines after it in
   `backend/.env` before the first `uv run tasks.py seed`, or `POST /api/providers`.
2. **Prompts**: add `backend/prompts/<key>.md` and run `uv run tasks.py seed`.

http://127.0.0.1:8710/api/docs lists every route in development. For pages, add fstack's
dashboard to this project with `fstack update --with frontend`, or make one beside it, on the
ports this API expects and with the features it has (`features` in `.fstack.json`):

```bash
fstack new fstack-starter --only frontend --api-port 8710 --web-port 5710 --dir ../fstack-starter-web
```

A dashboard's address has to be in `APP_ALLOWED_ORIGINS`, or the API refuses what it sends.

<!-- fstack:end -->
<!-- fstack:only frontend -->
Sign in with the API's `APP_ACCESS_KEY`. The API is the backend of an fstack project, with the
features this dashboard has pages for (`features` in `.fstack.json`), and it answers only the
dashboards whose address is in its `APP_ALLOWED_ORIGINS`.

- **On this machine**: this makes one that fits as it is. For another, set `API_PORT`, and add
  `http://127.0.0.1:5710` to its `APP_ALLOWED_ORIGINS`.

  ```bash
  fstack new fstack-starter --only backend --api-port 8710 --web-port 5710 --dir ../fstack-starter-api
  ```

- **Elsewhere**: `API_URL=https://api.example.com uv run tasks.py dev`. In PowerShell, run
  `$env:API_URL = "https://api.example.com"` first, then `uv run tasks.py dev`.
- **In Docker**: the image calls `http://api:8000`, a container named `api` on the same network.
  `docker run -e API_URL=https://api.example.com …` points it elsewhere: a scheme and a host,
  with no path. The API counts failed sign-ins per client only if it trusts this container's
  address (`FORWARDED_ALLOW_IPS`, in the backend's Dockerfile).

`fstack update --with backend` adds the API to this project.

<!-- fstack:end -->
<!-- fstack:with frontend -->
A page of the project's own runs a prompt with `useRun()` (`lib/hooks.ts`):
`run.mutate({ prompt_key, provider_id, model, variables })`, `run.stop()`, `run.retry()`;
`useEnqueue()` queues the same as an `llm.run` job for long work.

<!-- fstack:end -->
## Your own features

What you add goes in features of your own, so `fstack update` has nothing of yours to merge in
the files it brings. [AGENTS.md](AGENTS.md) (Features) lists every module one may have.

<!-- fstack:with backend -->
**Settings.** A feature's env vars are the fields of a `Settings` in its `settings.py`, read as
the core's in `backend/app/core/config.py` are: with the `APP_` prefix, from the environment or
`backend/.env`.

```python
# backend/app/features/widgets/settings.py
from pydantic import Field

from app.core.config import FeatureSettings


class Settings(FeatureSettings):
    widgets_url: str = ""  # APP_WIDGETS_URL
    widgets_timeout_seconds: float = Field(default=10, gt=0)
```

```python
# in the feature's service.py
from app.core.config import get_settings
from app.features.widgets.settings import Settings

url = get_settings().feature(Settings).widgets_url
```

Give each a default: the tests and CI start the API without your `.env`. The API and the worker
check them as they start, and a name that the core or another feature already has stops them
there.

<!-- fstack:end -->
<!-- fstack:with frontend -->
**The home page, and the core pages you don't need.** A feature's `module.ts` says which page
the dashboard opens on, and which core pages leave the navigation:

```ts
// frontend/src/features/widgets/module.ts
import type { Module } from "../../app/modules";

export default {
  routes: [{ path: "widgets", lazy: async () => ({ Component: (await import("./WidgetsPage")).WidgetsPage }) }],
  tabs: [{ to: "/widgets", label: "Widgets", group: "Workspace" }],
  home: "/widgets",
  hide: ["overview", "playground"],
} satisfies Module;
```

`home` is any page's path, a core one's too: `/` goes there, and its tab comes first. A role
that can't open it starts on the first page that it can. Overview is then at `/overview`, unless
it is hidden. `hide` takes `overview`, `playground`, `prompts` and `usage`. The others' paths
still open, because pages link to them: what a person may see is their role's to say.

<!-- fstack:end -->
<!-- fstack:with backend -->
## Calling a model from code

```python
from app.services import runs

result = runs.run_prompt(
    "summarize",                # a prompt key from Prompts
    {"text": body, "audience": "the board"},
    provider="OpenAI",          # a provider's name (or id) from Configure → Providers
    model="gpt-5.4-mini",
    user_id=customer_id,
)
result.data        # typed JSON if the prompt is listed in app.llm.outputs, else text
result.cost_usd    # from models.dev rates, frozen on the trans_llm_calls row
```

`temperature` and `max_tokens` are optional; left out, each model keeps its own default
(Anthropic requires max_tokens, so it gets the model's output limit from models.dev). A
model that refuses `temperature` is asked again without it, and remembered.
`retries` (default 2) re-sends failures the provider never processed — overload (after 1,
2, 4 s…), a rate limit (5, 10, 20, 40 s… or the provider's Retry-After, up to 120 s) and
an endpoint that couldn't be reached (5, 10, 20 s…); a run waits 180 s at most in all, and
timeouts are never retried. Requests to one model share a per-process allowance
(`APP_LLM_MAX_IN_FLIGHT`, default 32) that halves on a rate limit and grows back as
requests succeed.
An answer the provider cut off at max_tokens, filtered or empty is never returned. An
empty one is asked once more; a cut-off one too, at `truncation_max_tokens` (default
twice `max_tokens`, at most the model's output limit). With `max_tokens` unset, or
already at the model's limit, a cut-off answer fails at once unless a larger
`truncation_max_tokens` is set.
For JSON prompts, `validate_output=` checks what a schema can't (every id answered once,
quotes found word for word: `app.llm.output.check_ids` / `check_quotes`) and shares the one
correction round-trip; `output="summarize"` reads another prompt's reply with that schema.
In the dashboard, `useRun()` gives `stop()` (no new request or retry starts; one already
sent finishes and is recorded) and `retry()`; jobs have cancel and retry too.
List a prompt in `backend/app/llm/outputs.py` only if code needs typed JSON back. Long work:
`jobs.enqueue(db, "llm.run", {"prompt_key": …, "provider_id": …, "model": …, "variables": {…}})`.

## Background jobs

A handler in `backend/app/workers/handlers.py` gets the payload and a context. It reports
`ctx.progress(done, total, "message")`, shown on **Overview** while it runs; raising
`Cancelled` (`app.core.exceptions`) ends the job as cancelled; writing its own rows, it
records success in that transaction with `ctx.finish(db, result)`, so a job cancelled
meanwhile saves nothing. `jobs.enqueue(…, priority=5)`: higher runs first, then the oldest.
**Run again** on Overview (`jobs.requeue`, `POST /api/jobs/{id}/requeue`) queues a failed,
interrupted or cancelled job as itself — same id, its calls kept, attempts counted — so a
handler can skip what it already did; a job cancelled while it ran waits until that run
has stopped. `jobs.retry` (`POST /api/jobs/{id}/retry`) makes a new job instead.
`calls.by_job(db, ids)` (or `GET /api/usage/jobs?id=…`) totals each job's calls, errors,
tokens and cost, which is null once any call is unpriced.

## Access

The owner's key, `APP_ACCESS_KEY` in `backend/.env`, opens the dashboard and the API, and can
do everything. A feature can give people keys of their own: its `keys.py` says whose a key
is, and such a member's key can do what their role allows. The dashboard trades a key for an
HttpOnly session cookie; scripts and other services send it on every request:

```bash
curl -H "Authorization: Bearer $APP_ACCESS_KEY" http://127.0.0.1:8710/api/usage/summary
```

Rotate the owner's key with `uv run tasks.py key` → paste into `backend/.env` → restart the
API. Every session the owner's key opened ends, members' keys keep working; update the
scripts that use it.

Permissions are code. `backend/app/core/permissions.py` lists them: a `Permission` member
each, and its `PERMISSIONS` entry with the area and title the checklist shows (a feature
lists its own in its `permissions.py`). Every route that takes the key names what it needs
on its decorator:

```python
@router.post("", dependencies=[allowed(Permission.WIDGETS_EDIT)])
def create_widget(body: WidgetWrite, db: DB, actor: Actor): ...
```

`allowed(A, B)` lets a key that holds either one through, `allowed()` every signed-in key,
and any other gets 403. `tests/test_permissions.py` fails on a route that takes the key
without one. A new permission is a `Permission` member and a `PERMISSIONS` entry; the
checklist shows it at once. In the dashboard, `useCan("widgets.edit")` (`app/session.ts`)
hides what a member's role can't do, and `app/access.ts` (or a feature's `access`, in its
`module.ts`) lists what each page needs, so its tab hides and its route says the role can't
open it. The API decides either way.

## Prompt versioning

Drafts autosave; publishing freezes the text, stamps a SHA-256 and (optionally) activates
it. Runs use the prompt's **active** version unless they pin one; rollback = activate an
older one. Every call records the version and digest it used. Deleting a prompt removes
its versions but not its call history; a prompt that still has `prompts/<key>.md` comes
back on the next `uv run tasks.py seed`. A prompt that a feature runs on (its `prompts.py`
says what) shows what uses it, each with a link to its page, and can't be deleted until
that goes.

## Observability

`trans_llm_calls` holds one row per provider request: tokens (input incl. cache read/write,
output), `cost_usd`, the rate snapshot used, latency, status and prompt version.
Prices come from [models.dev](https://models.dev) (`uv run tasks.py prices`), only from the
catalogs of the providers the dashboard connects: OpenAI, Anthropic, Google, Amazon
Bedrock, Microsoft Foundry (`azure`) and Cloudflare Workers AI. A provider's pricing
catalog is one of them, and a model id that several list is billed at its vendor's price
first. Manual overrides survive syncs. Set `APP_LOG_LLM_PAYLOADS=true` to keep rendered prompts and outputs.
**Usage** narrows to one provider; **Clear usage** deletes every recorded call (prompts,
providers and prices stay), and `calls.delete_ids(db, result.call_ids)` only a run's own.

Requests that hear or speak are recorded the same way, with what they did (`capability`:
text, transcribe, speech) and what they were billed for besides tokens: seconds of audio
heard, characters spoken, and how many of the tokens were audio or images. Their prices
(per minute, per 1M characters, and audio and image tokens' own rates) come from
models.dev's per-provider catalog, which
`APP_MODELS_DEV_V2_URL` points at and the price sync reads on a best-effort basis. A model
it doesn't price stays "unpriced" until you set one: `PUT /api/models/manual` takes token
rates, `units` (`audio_minute`, `characters`, `input_audio`, `input_image`…) or both.
**Usage** also narrows to one capability, and Configure → Providers shows how many of a
provider's listed models can transcribe or speak.

## Playground

`POST /api/playground/chat` takes the whole conversation each turn (`messages`, the
`system` message, `variables`, `tools`, optional `prompt_version_id` and the model's
settings) and answers with the model's message, the tools it ran and what it cost.
Images go by stored-file id (`POST /api/uploads/attachments` first), so the request stays
small. The tools a model may call live in `app/services/tools.py` (`TOOLS`), and a
feature's in its own `tools.py`: a function with typed arguments (a pydantic model),
`read_only` or not. The Playground offers only read-only ones and answers up to five rounds
of calls in a turn; a bad argument or a failing tool is the model's to read, not an error.
Every request is a row in Usage, recorded under the prompt version the system message came
from, else `:playground`.

## Files

Uploads and what models make are files: a row in `trans_stored_files`
and the bytes on disk under `APP_DATA_DIR` (`backend/.data/files`, git-ignored), or in an
S3 bucket when `APP_S3_BUCKET` is set (`APP_S3_PREFIX`, `APP_S3_REGION`,
`APP_S3_ENDPOINT_URL` for an S3-compatible service; blank keys use the AWS credential
chain). A file is kept only if its first bytes are a type the app knows (PNG, JPEG, GIF,
WebP; FLAC, MP3, WAV, Ogg, WebM, M4A), whatever its name says, and `GET /api/files/{id}`
serves it back from disk (with Range, so audio seeks) or through a five-minute S3 link.
Uploads stream to `/api/uploads/...` as raw bodies (`upload()` in `lib/api.ts`): an image
is capped at `APP_IMAGE_MAX_MB` (20), and a feature's uploads at limits of their own. In
Docker, mount a volume at `/data` for the API and the worker, or set `APP_S3_BUCKET`.

<!-- fstack:end -->
<!-- fstack:with frontend -->
## pui components

The dashboard's components come from [pui](https://github.com/ajipurn/pui), a React design
system that is a [shadcn registry](https://ui.shadcn.com/docs/registry): their source is in
`frontend/src/components/pui/`, and it is yours to change. Import each from its own path
(`import { Button } from "@/components/pui/button/button"`); its CSS comes with it. pui
follows the dashboard's light and dark theme and draws with its tokens (the `--pui-*` block
at the end of `frontend/src/styles/tokens.css`), and its links go through React Router
(`PuiProvider` in `frontend/src/app/Root.tsx`). Every control and overlay in the dashboard
is pui's; `frontend/AGENTS.md` lists them.

The project has the components the dashboard uses. Add another in `frontend/`, from the
release the others came from:

```sh
npx shadcn@latest add "ajipurn/pui/<name>#v0.5.6"
```

A component that animates also raises `motion` to 15 in `package.json`, which pui doesn't
need and `notch-toast` doesn't take yet: set it back to `^14.10.1` and install again.
`fstack update` brings the components of newer pui releases, merged with your changes. Keep
`THIRD_PARTY_NOTICES.md` in that folder: it holds the licences of code pui borrows.

<!-- fstack:end -->
<!-- fstack:with backend -->
## Updating from fstack

After `fstack update`, run `uv run tasks.py migrate`. If the update brought migrations and
the project has its own, Alembic has two heads: join them with
`uv run python -m app.cli.merge_heads` in `backend/` first. It writes the merge so that a
new database runs your revisions before fstack's new ones, as your existing databases did;
leave your applied revisions as they are.

<!-- fstack:end -->
## Layout

<!-- fstack:with backend frontend -->
See [AGENTS.md](AGENTS.md) for conventions, and [frontend/AGENTS.md](frontend/AGENTS.md) for
the dashboard's. A feature keeps its own README and notes in its folders,
`backend/app/features/<f>/` and `frontend/src/features/<f>/`. `uv run tasks.py help` lists
every task.
<!-- fstack:end -->
<!-- fstack:only backend -->
See [AGENTS.md](AGENTS.md) for conventions. A feature keeps its own README and notes in its
folder, `backend/app/features/<f>/`. `uv run tasks.py help` lists every task.
<!-- fstack:end -->
<!-- fstack:only frontend -->
See [AGENTS.md](AGENTS.md) and [frontend/AGENTS.md](frontend/AGENTS.md) for conventions. A
feature keeps its own notes in its folder, `frontend/src/features/<f>/`. `uv run tasks.py help`
lists every task.
<!-- fstack:end -->
