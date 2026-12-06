<div align="center">

# fstack

**Scaffold a project from a template, then keep it in step as the template evolves.**

[![CI](https://github.com/ajipurn/fstack/actions/workflows/ci.yml/badge.svg)](https://github.com/ajipurn/fstack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776ab.svg)
![macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555.svg)

[Quick start](#quick-start) · [How updates work](#how-updates-work) ·
[The default template](#the-default-template) · [Assess template](#assess-template) · [TypeScript template](#typescript-template) ·
[Rust template](#rust-template) · [Your own templates](#your-own-templates) ·
[Contributing](CONTRIBUTING.md)

</div>

---

Most scaffolders stop once the project exists. After that, every fix to the template has
to be copied by hand into every project made from it, and the projects slowly drift apart.

fstack doesn't stop there. It remembers which template and which version each project came
from. When the template improves, `fstack update` three-way merges the change into the
project, keeps your own edits, and leaves one diff for you to review.

```bash
fstack new acme-console    # a full-stack app, installed and committed
cd acme-console
fstack update              # later: take what the template has gained since
```

## Highlights

- **Updates that respect your code.** Template changes are merged file by file against the
  version the project last got. Your edits stay, renames are followed, and real conflicts
  show up as ordinary `<<<<<<<` markers.
- **Production-shaped default template.** FastAPI + MySQL + React 19, with any LLM
  provider, versioned prompts, per-call cost tracking and background jobs
  ([details](#the-default-template)).
- **Any repo can become a template.** `fstack template add` turns an existing project back
  into a template, in any stack.
- **Private templates stay private.** Templates can live in git repos of your own, such as
  a private overlay on `assess`, and never enter fstack's public repository
  ([details](#private-templates)).
- **Projects run side by side.** Ports come from the project name, so every project gets
  stable ports that don't collide.
- **Secrets from day one.** Each project gets its own access key and encryption key in a
  `backend/.env` only you can read.
- **Cross-platform.** macOS, Linux and Windows, with one task runner (`uv run tasks.py`)
  for all three.

## Quick start

### Requirements

| Tool | Used for |
|---|---|
| [`uv`](https://docs.astral.sh/uv/) | installing fstack, and the Python backend |
| [`bun`](https://bun.sh) or [`pnpm`](https://pnpm.io) | the frontend (`bun` unless you pass `--pm pnpm`) |
| `git` | project history, and what `fstack update` merges against |
| Docker, or Apple [`container`](https://github.com/apple/container) on macOS | local MySQL |

<details>
<summary>Windows: install everything with winget</summary>

```powershell
winget install astral-sh.uv Git.Git Oven-sh.Bun Docker.DockerDesktop
```

</details>

### Install

```bash
uv tool install git+https://github.com/ajipurn/fstack
fstack doctor              # checks your toolchain and lists the templates
```

Export your local MySQL root password once (in `~/.zshrc`, or `setx DB_ROOT_PASSWORD "…"`
on Windows) so new projects get it. Without it, `fstack new` asks; Enter generates a random
one into `backend/.env`, and `db-up` starts the project's own MySQL with it.

```bash
export DB_ROOT_PASSWORD='…'
```

### Create and run a project

```bash
fstack new acme-console
cd acme-console
uv run tasks.py db-up      # MySQL via Apple container or Docker, or the one already running
uv run tasks.py seed       # create the database, migrate, load prompts and model prices
uv run tasks.py dev        # API + web; sign in with APP_ACCESS_KEY from backend/.env
```

On macOS and Linux, `make <task>` is a shortcut for `uv run tasks.py <task>`.
`uv run tasks.py help` lists every task.

## Usage

### `fstack new`

```bash
fstack new acme-console                            # ./acme-console, default template
fstack new "Acme Console" --pm pnpm --accent "#ffbe25"
fstack new crm --database-url "mysql+pymysql://root:secret@127.0.0.1:3306/crm"
fstack new reports -t <template>                   # another template (fstack doctor lists them)
```

It copies the template into `./<name>` and renames it in every spelling. It then picks
ports, writes `backend/.env` and [`.fstack.json`](#fstackjson), installs dependencies and
makes the first commit.

| Flag | Default | |
|---|---|---|
| `--template`, `-t` | `default` | the template to start from, fstack's or a [source's](#private-templates) |
| `--dir` | `./<name>` | where to create the project |
| `--title` | from the name | display name |
| `--pm bun\|pnpm` | `bun` | frontend package manager (Makefile, CI, `packageManager`) |
| `--accent #hex` | `#2f3037` (graphite) | brand color; text on it gets a contrasting color |
| `--database-url` | local MySQL as root; database = project name | `APP_DATABASE_URL` in `backend/.env` |
| `--api-port`, `--web-port` | derived from the name | |
| `--no-install` | | skip installing dependencies |
| `--no-git` | | skip `git init` and the first commit |
| `--force` | | write into a non-empty directory |

A template only asks for what it uses. Flags it doesn't use are ignored with a warning.

### `fstack update`

```bash
uv tool upgrade fstack
fstack update --dry-run    # see what would change
fstack update              # apply it; nothing is committed for you
```

The project needs a clean working tree, so the update lands as a single diff. Then review
`git diff`, resolve any conflicts, run what fstack prints (`setup` after dependency
changes, `migrate` after new migrations), and commit.

| Result | Meaning |
|---|---|
| ✓ added / updated / merged / removed | applied cleanly |
| ✓ renamed | the template moved a file; it moves here too, with your edits |
| ✗ conflict | both sides changed the same lines. Resolve the markers (`git diff --check` lists them). Exit code 1. |
| ! skipped | the template changed a file the project deleted or doesn't track: left as it is |
| ! kept | the template removed a file the project changed: left in place |

fstack never touches files only the project has, ignored files, `.env`, lockfiles,
`node_modules` or caches.

### `fstack doctor`

Checks the toolchain (`uv`, `git`, `bun`, `pnpm`, `node`, Docker or Apple `container`),
whether `DB_ROOT_PASSWORD` is set, and lists the templates this fstack ships and those of
each [source](#private-templates), with any it can't fetch.

## How updates work

```mermaid
flowchart LR
    base["<b>Base</b><br/>the template as the project<br/>last got it"]
    theirs["<b>Theirs</b><br/>the template now"]
    ours["<b>Ours</b><br/>your project today"]
    merge{{"three-way merge<br/>file by file"}}
    out["one reviewable diff<br/>nothing committed"]
    base --> merge
    theirs --> merge
    ours --> merge
    merge --> out
```

Both template versions are rendered with the project's own answers (name, ports, accent,
package manager), so only real changes reach the merge. A file the template renamed is
matched to the project's copy and moved along with your edits. If the project has Alembic
migrations of its own and the template brings new ones, fstack prints the command that
merges the two heads (`python -m app.cli.merge_heads` in the default template's backend).

### `.fstack.json`

`fstack new` writes this file. Commit it. It records which template the project follows,
the fstack commit it last got, and the answers it was made with:

```json
{ "fstack": "0.7.0", "commit": "<fstack git sha>", "template": "default",
  "name": "acme-console", "title": "Acme Console", "api_port": 8410, "web_port": 5510,
  "accent": "#2f3037", "pm": "bun", "pm_version": "1.4.4" }
```

`pm_version` pins `packageManager` as the project got it, so a collaborator's newer bun
doesn't show up as a change.

A project of a [source's](#private-templates) template also records that repo and the
commit it last got, beside fstack's (whose templates its overlay may build on):

```json
{ "fstack": "0.8.0", "commit": "<fstack git sha>",
  "source": { "url": "git@github.com:you/fstack-private.git", "commit": "<its git sha>" },
  "template": "assess-acme", "name": "acme-assess", … }
```

Projects made before fstack 0.2.0 have no `.fstack.json`. `fstack update` starts from their
`chore: scaffold … from fstack …` commit and writes one. Without that commit, pass
`--from <fstack commit or tag>`.

## The default template

A full-stack starting point for LLM-backed internal tools, distilled from several
production FastAPI + React dashboards.

<table>
<tr><td valign="top" width="33%">

**Backend**<br/>
<sub>uv · Python 3.13 · FastAPI · SQLAlchemy Core · MySQL · Alembic</sub>

- One generated access key: dashboard sessions (hashed cookie, CSRF) and
  `Authorization: Bearer` for API clients, with per-IP sign-in throttling
- LLM providers via [llmfy](https://pypi.org/project/llmfy/): OpenAI and any
  OpenAI-compatible URL, Anthropic, Bedrock, Gemini and Cloudflare Workers AI. Keys are
  AES-256-GCM encrypted
- `run_prompt("key", vars, provider=…, model=…)`, with structured output from a pydantic
  schema and one correction round-trip
- Prompt versioning: autosaved drafts, immutable published versions (SHA-256), an active
  pointer and rollback. Prompts as code from `prompts/*.md`
- One row per LLM call: tokens (cache included), cost from models.dev rates, latency and
  prompt version
- Background jobs leased in MySQL; billed calls are never replayed
- Tests on SQLite, including an end-to-end run with a mocked transport

</td><td valign="top" width="33%">

**Frontend**<br/>
<sub>React 19 · Vite 8 · TypeScript 7 · Tailwind v4</sub>

- **Overview**: KPIs, a spend chart and the latest requests
- **Run**: pick a prompt, provider and model and try it
- **Prompts**: versions, editor, diff, publish and activate
- **Usage**: cost, requests and tokens over time by model and prompt, with a drawer per
  call
- **Configure**: providers, models and pricing, and the layout (navigation on top or in
  a sidebar) for the whole workspace
- React Aria Components primitives, TanStack Query and a code-split data router
- A two-row header with gliding tabs, or a sidebar with an inset page sheet; a logo and
  favicon drawn from the project's name and accent; refined button anatomy, 13px type,
  dark mode with a view-transition cross-fade, and reduced motion respected

</td><td valign="top" width="33%">

**Ops**<br/>
<sub>tasks.py · Docker · GitHub Actions</sub>

- `tasks.py` runs every task on any OS; a Makefile mirrors it on macOS and Linux
- Local MySQL with `db-up`: one shared container on Apple `container`, docker compose
  with MySQL 8.4, or the MySQL already listening on 127.0.0.1:3306
- Dockerfiles for the API and an nginx-served SPA
- GitHub Actions checks
- `AGENTS.md` / `CLAUDE.md` conventions and `.claude/launch.json` for coding agents

</td></tr>
</table>

## Assess template

`fstack new my-app -t assess` is the default template plus **report narratives from
ratings**. Import a competency library and each participant's competency ratings and key
action marks from workbooks. A model then writes the participant's paragraphs, one call
each: strengths, development areas, advice and a summary per competency, drawn from the
library's expert-written items, and an executive summary. Each answer is checked before
it's kept (only the items it was offered, every key action covered, no framework codes or
numbers), and the model never sees who the participant is. You review, edit and approve
the paragraphs, and export them as XLSX or JSON.

```bash
fstack new my-app -t assess
cd my-app
uv run tasks.py db-up
uv run tasks.py seed       # the default template's seed, plus the narrative prompts
uv run --directory backend python -m app.cli.narrative_example   # optional: an example framework, six fictitious participants
uv run tasks.py dev
uv run tasks.py worker     # in another terminal: it writes the narratives
```

Add a provider in Configure → Providers, then open **Participants**, pick some and generate
their narratives. The project's README walks through the workflow, and its
`docs/narratives.md` is the spec of the rules.

It's an **overlay** on the default template: it holds only what it adds, and a project gets
both. `fstack update` brings the default template's fixes into the project as well as the
assess template's own. Switching an existing project to another template by editing
`.fstack.json` isn't supported: start from `fstack new -t assess`.

## TypeScript template

`fstack new my-app -t typescript` scaffolds the default template's app on a **Bun + Hono**
backend: Zod/OpenAPI contracts, Drizzle on MySQL, Effect for runs and retries, and the
official OpenAI, Anthropic, Google and AWS SDKs. It has the same features and the same
React dashboard: Configure (providers of every kind with encrypted keys, models.dev and
manual prices, the layout), versioned Prompts with `prompts/*.md`, Run, Usage, and
background jobs on MySQL leases with a worker whose status shows in the header.

```bash
fstack new my-app -t typescript
cd my-app
make db-up      # MySQL via Docker Compose, or the one already on 127.0.0.1:3306
make seed       # creates the database if it's missing, migrates, prompts, prices
make dev
make worker     # background jobs, in another terminal
```

`make help` lists the tasks. They wrap the `bun run` scripts, which you run directly on
Windows.

See the [TypeScript template guide](templates/typescript/README.md) for providers, prompts,
jobs and checks.

## Rust template

`fstack new my-app -t rust` scaffolds a **Rust** API (Axum, SQLx on MySQL,
[genai](https://github.com/jeremychone/rust-genai) for the model) and a **React**
dashboard with the same layout and core UI kit as the other templates (the default
template's list pieces, such as `Table` and `Pagination`, aren't in it yet). Ask the agent a
question: it runs as a durable job whose model turns and tool calls are recorded, so a
restart never asks the model twice; a tool that changes something waits for your
approval; and Usage shows every call's tokens, cost and latency. Configure has what the
other templates have: providers with encrypted keys (OpenAI and OpenAI-compatible URLs
such as Workers AI and Microsoft Foundry, Anthropic, Gemini, and Bedrock with a Bedrock API
key, not AWS access keys), models.dev and manual prices, versioned prompts with
`backend/prompts/*.md`, and the layout. The Agent page picks the provider and model.

```bash
fstack new my-app -t rust
cd my-app
make db-up      # MySQL via Docker Compose, or the one already on 127.0.0.1:3306
make migrate    # creates the database if it's missing, migrates, prompts, prices
make dev
```

Needs Rust 1.94+ and Bun. See the [Rust template guide](templates/rust/README.md) for
providers, prompts, the agent and checks.

## Your own templates

Templates live under [`templates/`](templates), one folder each, and the folder name is the
template's name. A template can be any stack. fstack only needs the starter tokens it
renames, described in [CONTRIBUTING.md](CONTRIBUTING.md#working-on-a-template).

To turn an existing project into a template, run `fstack template add` from an fstack
checkout:

```bash
fstack template add survey --from ~/code/survey-portal --dry-run
fstack template add survey --from git@github.com:acme/survey-portal.git --ref v1.2
```

It takes the repo's committed files and puts the starter tokens back in place of the
project's name (every spelling), ports and accent. It flags anything that looks like a
secret. See [Add a template from a repo](CONTRIBUTING.md#add-a-template-from-a-repo).

## Private templates

fstack's repository is public, so a template in its `templates/` is published. Keep a
private one, such as a client's version of `assess` with integrations that can't be
public, in a git repository of your own and list it as a **source**. fstack then finds its
templates beside its own, and `fstack update` follows both repositories.

1. **Make the repository.** A source holds `templates/<name>/` folders in the same format
   as fstack's (`fstack-template.toml` and the starter tokens). Create it private on GitHub,
   then clone it:

   ```bash
   git clone git@github.com:you/fstack-private.git ~/code/fstack-private
   ```

2. **List it** in `~/.config/fstack/sources.toml` (`$XDG_CONFIG_HOME/fstack/` if set):

   ```toml
   [[source]]
   name = "private"                                  # how fstack names it: --to, messages
   url = "git@github.com:you/fstack-private.git"     # or a checkout: "~/code/fstack-private"
   # ref = "main"                                    # a URL's branch or tag (default: its default branch)
   ```

3. **Add a template.** Turn a project into one with `--to`, which writes into the source's
   checkout (its `url` must be the checkout's path for that), or write an overlay by hand:

   ```bash
   fstack template add client-portal --from ~/code/client-portal --to private
   ```

   ```toml
   # ~/code/fstack-private/templates/assess-acme/fstack-template.toml
   description = "assess plus Acme's integrations"
   extends = "assess"                 # fstack's assess, itself on default

   [deps]
   python = ["zeep>=4.2,<5"]
   ```

   Render an overlay to run it, uncommitted changes included, with
   `uv run scripts/overlay.py assess-acme` in an fstack checkout: it writes to fstack's
   git-ignored `.overlays/assess-acme/`. Commit and push the template when it works.

4. **Use it** as any template: `fstack new acme-assess -t assess-acme`, then
   `fstack update` in the project. `fstack doctor` lists every source's templates.

How sources behave:

- **One namespace.** A name is looked up in fstack and every source. A name in two places
  is an error that names both: rename one.
- **Overlays across repositories.** A source's template may extend one of its own or one of
  fstack's (its own first), and an overlay may extend another overlay, as `assess-acme`
  extends `assess` on `default`. A cycle is refused. It can't extend another source's.
- **Your own git access.** A URL source is fetched into `~/.cache/fstack/sources/` with
  your git credentials (SSH key, credential helper or `gh auth`), by `fstack new`,
  `fstack doctor`, and `fstack update` in its projects. Everyone who makes or updates such
  a project needs read access and the source in their own `sources.toml`; a different
  spelling of the same repository (`https://` or `git@`) and their own `name` are fine.
- **A local checkout** is used as it is, uncommitted changes included (noted in
  `.fstack.json`, as for fstack's own checkout), and `fstack update` takes its current
  commit, pushed or not.
- **Updates follow both histories.** `fstack update` rebuilds the project's old template
  from fstack at its `commit` and the source at its own, and refuses when either is now
  older than that (pull the checkout, or check `ref`).
- **When a source can't be reached** (no access, offline, moved), `fstack new` leaves its
  templates out with a warning, and `fstack update` in one of its projects stops with
  `can't fetch source …` before changing anything. Projects of fstack's own templates never
  fetch a source.

## Try a template before it's released

The installed `fstack` renders the templates of its release. To try the templates in an
fstack checkout, uncommitted changes included, run make in the checkout:

```bash
make try T=typescript        # a project in ~/fstack-try/try-typescript, its database ready
make try-dev T=typescript    # its API and dashboard
make try T=assess            # an overlay, rendered on its base as fstack new does
make try-update P=~/code/my-app   # what `fstack update` would change there (APPLY=1 writes it)
make retry T=typescript      # delete the trial project and its database, make them again
```

`T` is the template (`default` if left out), `TRY` the folder trial projects go in
(`~/fstack-try`) and `NAME` the project's name (`try-<T>`, with the database `try_<t>`).
`make try` and `make try-dev` print the dashboard's address and the access key to sign in
with (`make try-key` prints it again and copies it). `make try-clean` deletes a trial
project's folder and `make try-drop` its database. `make help` lists every task.

## Upgrading fstack

```bash
uv tool upgrade fstack     # latest main
uv tool install --force git+https://github.com/ajipurn/fstack@v0.7.0   # or pin a release
```

[CHANGELOG.md](CHANGELOG.md) lists what each release changes. Its **Template** sections
show what `fstack update` will bring into your projects.

## Troubleshooting

<details>
<summary><b>"no template 'x' in this fstack"</b></summary>

The template was added after you installed. Run `uv tool upgrade fstack`.
</details>

<details>
<summary><b><code>fstack update</code>: "commit or stash your changes first"</b></summary>

The update needs a clean working tree so it lands as one diff.
</details>

<details>
<summary><b><code>fstack update</code>: "the installed fstack … is older than this project's template"</b></summary>

The project was already updated with a newer fstack, and going ahead would undo template
changes. Run `uv tool upgrade fstack`, then update again.
</details>

<details>
<summary><b><code>fstack update</code> exits with code 1</b></summary>

There are conflicts. Resolve the `<<<<<<<` markers (`git diff --check` lists them), then
commit.
</details>

<details>
<summary><b><code>seed</code> gets "Access denied" from MySQL</b></summary>

The password in `APP_DATABASE_URL` (`backend/.env`) isn't your MySQL root password. Fix it
there, and export `DB_ROOT_PASSWORD` so the next project gets the right one.
</details>

## Why "fstack"?

The *f* doesn't stand for one thing. It means whatever you read into it:

- **fullstack.** The default template is a whole app, database to dashboard.
- **faststack.** One command takes you from nothing to a project that runs.
- **foryoustack.** The template is a starting point. Your edits stay yours through every
  update.
- **fstack, like fsociety.** You know what the f means there. It's what you mutter when
  the fifth project has drifted from the template again, and fstack is there to stop that.

Pick your own. fstack works the same whichever one you mean.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the
development setup, how templates work, and how releases are cut.

## License

[MIT](LICENSE) © Aji Purnomo
