<div align="center">

# fstack

**Scaffold a project from a template, then keep it in step as the template evolves.**

[![CI](https://github.com/ajipurn/fstack/actions/workflows/ci.yml/badge.svg)](https://github.com/ajipurn/fstack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776ab.svg)
![macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555.svg)

[Quick start](#quick-start) · [How updates work](#how-updates-work) ·
[The default template](#the-default-template) ·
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
- **The whole app, or half of it.** `fstack new` makes a backend and a dashboard in one
  project, or either one alone, and `fstack update` can add the other half later.
- **Production-shaped default template.** FastAPI + MySQL + React 19, with any LLM
  provider, versioned prompts, per-call cost tracking and background jobs
  ([details](#the-default-template)).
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
fstack new acme-console --with agents --with rbac  # two of its features, asking nothing
fstack new acme --only backend --dir acme-api      # the API alone
fstack new acme --only frontend --dir acme-web     # the dashboard alone, for that API
fstack new "Acme Console" --pm pnpm --accent "#ffbe25"
fstack new crm --database-url "mysql+pymysql://root:secret@127.0.0.1:3306/crm"
fstack new reports -t <template>                   # another template (fstack doctor lists them)
```

It copies the template into `./<name>` and renames it in every spelling. It then picks
ports, writes `backend/.env` and [`.fstack.json`](#fstackjson), installs dependencies and
makes the first commit.

The default template has two parts, and a project can be both or one of them:

| Project | `--only` | What it is |
|---|---|---|
| Fullstack | | the API and the dashboard in one repository |
| Backend | `backend` | the API alone. Providers and prompts are set up in `backend/.env`, `prompts/*.md` and the API |
| Frontend | `frontend` | the dashboard alone, for an fstack API that runs elsewhere. It can't work without one |

On a terminal, `fstack new` asks which one, before it writes anything. Without a terminal,
or with `--with` and no `--only`, the project is fullstack. To add the other part later, run
`fstack update --with frontend` or `--with backend`.

A backend and a frontend made with the same name fit together on your machine as they are:
they get the same ports, and the API accepts the dashboard's address. If you choose the ports,
give both projects the same `--api-port` and `--web-port`. For an API elsewhere,
run the dashboard with `API_URL=https://…`, and add the dashboard's address to the API's
`APP_ALLOWED_ORIGINS`. The project's README has the details, Docker too.

A project gets only the template's features that you pick. The default template has
five: Agents (`agents`), Audio (`audio`), Evals (`evals`), Flows (`flows`), and Members &
roles (`rbac`). On a terminal, `fstack new` then shows a checklist of them with none ticked.
Press Enter without ticking any to get the core alone. `--with <feature>` picks a feature
without the checklist, and you can repeat it. Without a terminal and without `--with`, the
project gets no features. To add a feature later, run `fstack update --with <feature>`. Each
feature has code in both parts, and a project gets its part's: give a dashboard only features
that its API has.

| Flag | Default | |
|---|---|---|
| `--template`, `-t` | `default` | the template to start from |
| `--dir` | `./<name>` | where to create the project |
| `--title` | from the name | display name |
| `--pm bun\|pnpm` | `bun` | frontend package manager (Makefile, CI, `packageManager`) |
| `--accent #hex` | `#2f3037` (graphite) | brand color; text on it gets a contrasting color |
| `--database-url` | local MySQL as root; database = project name | `APP_DATABASE_URL` in `backend/.env` |
| `--api-port`, `--web-port` | derived from the name | |
| `--only backend\|frontend` | the list on a terminal, else both | one part of the template alone |
| `--with <feature>` | the checklist on a terminal, else none | a feature to include (repeatable) |
| `--no-install` | | skip installing dependencies |
| `--no-git` | | skip `git init` and the first commit |
| `--force` | | write into a non-empty directory |

A template only asks for what it uses, and a part for what that part uses. Flags they don't
use are ignored with a warning.

### `fstack update`

```bash
fstack update --dry-run    # see what would change
fstack update              # apply it; nothing is committed for you
fstack update --with audio # also add a feature the project doesn't have yet
fstack update --with frontend # or the part it was made without
```

Installed with `uv tool install`, fstack upgrades itself first (`uv tool upgrade fstack`) and
runs the update under the new version, so the project gets the newest template. If the upgrade
fails (offline, say), it warns and updates with the fstack it has. `--no-upgrade` skips it;
an editable install never upgrades itself.

The project needs a clean working tree, so the update lands as a single diff. Then review
`git diff`, resolve any conflicts, run what fstack prints (`setup` after dependency
changes, `migrate` after new migrations), and commit.

An update keeps the project's features. The files of a feature the project doesn't have
never show up. `--with <feature>` adds a feature: its files come in as added, with its
requirements in `backend/pyproject.toml` and its migrations, so run what fstack prints.
fstack can't remove a feature. If you delete its folders yourself, an update brings only its
new revisions, and `--with <feature>` brings it back whole. Keep the revisions it has
(`backend/alembic/versions/<feature>/`), since your databases ran them. Its tables stay until
a revision of your own drops them.

The same goes for parts. A backend never gets the dashboard's files until you add it with
`--with frontend`, and the reverse. A part comes with the features the project has, and a
new backend with its `backend/.env`. fstack can't remove a part.

| Result | Meaning |
|---|---|
| ✓ added / updated / merged / removed | applied cleanly |
| ✓ renamed | the template moved a file; it moves here too, with your edits |
| ✗ conflict | both sides changed the same lines. Resolve the markers (`git diff --check` lists them). Exit code 1. |
| ! skipped | the template changed a file the project deleted or doesn't track, or has a new one for a folder the project deleted: left as it is |
| ! kept | the template removed a file the project changed: left in place |

A conflict shows three versions: yours, the template's as you last got it, and the
template's now. The middle one says what each side did, and is missing when both sides added
the file. Here the project deleted a line that the template then changed:

```
<<<<<<< project
||||||| fstack 0.15.0 (b888603)
    agents = agents_by_prompt(db)
=======
    users = used_by(db)
>>>>>>> fstack 0.16.1 (bf523ff)
```

`fstack update` also says when it breaks the history of your migrations, with exit code 1: a
revision of yours needs one that the template removed, or two revisions have the same id. Fix
that before you run `migrate`. The [changelog](CHANGELOG.md) says which revision took a
removed one's place.

fstack never touches files only the project has, ignored files, `.env`, lockfiles,
`node_modules` or caches.

### `fstack doctor`

Checks the toolchain (`uv`, `git`, `bun`, `pnpm`, `node`, Docker or Apple `container`),
whether `DB_ROOT_PASSWORD` is set, and lists the templates this fstack ships.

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
package manager, parts and features), so only real changes reach the merge. A file the template
renamed is matched to the project's copy and moved along with your edits. If the project
has Alembic migrations of its own and the template brings new ones, fstack prints the
command that joins the heads (`python -m app.cli.merge_heads` in the default template's
backend).

### `.fstack.json`

`fstack new` writes this file. Commit it. It records which template the project follows,
the fstack commit it last got, and the answers it was made with:

```json
{ "fstack": "0.16.1", "commit": "<fstack git sha>", "template": "default",
  "name": "acme-console", "title": "Acme Console", "api_port": 8410, "web_port": 5510,
  "accent": "#2f3037", "pm": "bun", "pm_version": "1.4.4",
  "parts": ["backend", "frontend"], "features": ["agents", "audio"] }
```

`pm_version` pins `packageManager` as the project got it, so a collaborator's newer bun
doesn't show up as a change. `parts` and `features` list what the project has of each, and
`fstack update --with` adds to them. A project without `parts` was made before 0.16.0, when
there was no choice. Its next update writes down the parts whose folders it has: both, unless
you deleted `backend/` or `frontend/`.

Projects made with fstack 0.12.0 or older have no `features`. Their first update with a
newer fstack gives them the features whose files they have. A project made with fstack
0.8.0 to 0.12.0 keeps Agents and Audio, unless you deleted them. It gets Members & roles only
when you add it with `--with rbac`.

Projects made before fstack 0.2.0 have no `.fstack.json`. `fstack update` starts from their
`chore: scaffold … from fstack …` commit and writes one. Without that commit, pass
`--from <fstack commit or tag>`.

## The default template

A full-stack starting point for LLM-backed internal tools, distilled from several
production FastAPI + React dashboards. Its backend and its frontend also make a project each
([`fstack new`](#fstack-new)). Agents, Audio, Evals, Flows, and Members & roles are
features: a project has the ones picked with [`fstack new`](#fstack-new).

<table>
<tr><td valign="top" width="33%">

**Backend**<br/>
<sub>uv · Python 3.13 · FastAPI · SQLAlchemy Core · MySQL · Alembic</sub>

- One generated access key: dashboard sessions (hashed cookie, CSRF) and
  `Authorization: Bearer` for API clients, with per-IP sign-in throttling
- LLM providers through their official SDKs: OpenAI (Chat Completions or Responses) and any
  OpenAI-compatible URL, Anthropic, Bedrock, Gemini and Cloudflare Workers AI, whole or
  streamed. Keys are AES-256-GCM encrypted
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
- **Playground**: a conversation with any provider's model, with a system message,
  images and read-only tools
- **Agents**: tool-using runs on an input with images, a journal that survives restarts,
  and approval for tools that change something
- **Flows**: multi-step model work in code on llmfy's FlowEngine (steps in order, side by
  side and joined, by condition), drawn as a diagram, each step a prompt run, resumable from
  what finished
- **Evals**: a prompt's versions and other models on the same cases, side by side, graded by
  rules or a judge model, with what got worse first
- **Audio**: a recordings library with a waveform player, transcription with word times,
  and text-to-speech
- **Prompts**: versions, editor, diff, publish and activate
- **Usage**: cost, requests and tokens over time by model and prompt, with a drawer per
  call
- **Configure**: providers, models and pricing, and the appearance for the whole
  workspace: navigation on top or a sidebar, and pui's accent, density, corners and scale
- pui components (their source, copied from its shadcn registry), TanStack Query and a
  code-split data router
- A two-row header with gliding tabs, or a sidebar (a rail of spaces, and a panel with your
  agents and prompts) beside an inset page sheet; a logo and favicon drawn from the
  project's name and accent; refined button anatomy, 13px type, dark mode with a
  view-transition cross-fade, and reduced motion respected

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

## Run the default template from a checkout

The installed `fstack` renders the default template of its release. To run the one in an
fstack checkout, uncommitted changes included, run it where it is: once, copy
`templates/default/backend/.env.example` to `backend/.env` and fill it in, then

```bash
uv run templates/default/tasks.py setup
uv run templates/default/tasks.py db-up
uv run templates/default/tasks.py seed
uv run templates/default/tasks.py dev
```

To see a project the way `fstack new` makes it from the checkout, run
`uv run fstack new my-app --dir /tmp/my-app` there.

## Upgrading fstack

```bash
uv tool upgrade fstack     # latest main
uv tool install --force git+https://github.com/ajipurn/fstack@v0.16.1   # or pin a release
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
