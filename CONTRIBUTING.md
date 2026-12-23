# Contributing to fstack

fstack is a Python CLI (`src/fstack/`, whose one dependency, `questionary`, draws
`fstack new`'s feature checklist) and the templates it ships (`templates/<name>/`). For
using it, see the [README](README.md).

- [Set up](#set-up)
- [Making a change](#making-a-change)
- [Working on a template](#working-on-a-template)
- [Releasing](#releasing)

## Set up

```bash
git clone https://github.com/ajipurn/fstack ~/Developer/Projects/fstack
cd ~/Developer/Projects/fstack
uv tool install --force --editable .
uv run pytest
```

With an editable install, the `fstack` command runs this checkout, on whatever branch is
checked out.

- Template edits apply to the next `fstack new` right away. Files git ignores in
  `templates/` are never copied.
- `fstack doctor` shows the checkout's commit and which templates have uncommitted
  changes.

## Making a change

1. Branch from `main`, and open a pull request.
2. Add a line to [CHANGELOG.md](CHANGELOG.md) under `## Unreleased` at the top (add the
   heading if it isn't there):
   - **fstack** for CLI changes.
   - **Template (name)** for template changes. These are what `fstack update` brings into
     projects, so call out migrations, new dependencies and `.env` changes.

   Merging an `## Unreleased` section into `main` releases it ([Releasing](#releasing)). A
   change that shouldn't release on its own, like CI or contributor docs, leaves
   CHANGELOG alone and goes out with the next release.
3. Make sure `uv run pytest` passes. It renders every template and fails on leftover
   starter tokens, and on a file that imports a feature it isn't part of
   (`feature_imports` in `tests/template_rules.py`). CI runs it on Linux and Windows, and
   builds and checks a new project from the default template: with every feature on both,
   and on Linux with none, with each feature alone, and with its backend and its frontend
   alone.
   - Windows has no file modes or easy symlinks: tests that need them use `@posix_only`.
   - Read and write text with `encoding="utf-8"` (and `newline="\n"` when writing): the
     Windows default is the local code page and CRLF.
   - Every template ships a Makefile with at least `help`, `setup`, `db-up`, `db-down`,
     `migrate`, `dev` and `check` (a test checks). It only forwards to the template's own
     runner, which works on every OS: `tasks.py` in the default template, the
     `package.json` scripts in the others. Add a task there first, then its target.
4. Merge with a **merge commit**, never squash or rebase. Projects record the fstack commit
   they came from in `.fstack.json`, and `fstack update` needs that commit to stay in
   `main`'s history.

**Commit template changes before you try them on a project.**

- `.fstack.json` records the fstack commit, so a later update can't rebuild uncommitted
  edits.
- `fstack update` refuses while the project's template has uncommitted changes, unless you
  pass `--allow-dirty`. It then notes this in `.fstack.json`.
- `fstack new` warns about uncommitted changes.

## Working on a template

Each `templates/<name>/` is a runnable project named "Fstack Starter". `fstack new`
rewrites these starter tokens, so keep them intact:

| Token | Becomes the project's |
|---|---|
| `fstack-starter`, `fstack_starter`, `Fstack Starter` | name: slug, snake case, title |
| `8710`, `5710` | API and web ports |
| `#2f3037` | accent (the text color marked `/* fstack:accent-ink */` follows it) |

To run the default template, copy `backend/.env.example` to `backend/.env` once and fill it
in (its comments say how). Then:

```bash
uv run templates/default/tasks.py setup
uv run templates/default/tasks.py db-up
uv run templates/default/tasks.py seed
uv run templates/default/tasks.py dev
```

`.claude/launch.json` has `template-api` and `template-web` for Claude Code previews.

To see a project the way `fstack new` makes it from this checkout, uncommitted changes
included, run `uv run fstack new my-app --dir /tmp/my-app`.

pui's components are copied into the default template
(`templates/default/frontend/src/components/pui/`), never edited there. To take another
release of [pui](https://github.com/ajipurn/pui), or after the template's code imports a
component it didn't have:

```bash
uv run python scripts/pui.py v0.5.6
```

It replaces the copies with that release's, through the shadcn CLI, names the release in the
template's docs, and says which npm packages `frontend/package.json` should list. A
component that only one feature imports belongs in that feature's `paths`.

Next to the files, `fstack-template.toml` says what the template is. It is never copied
into projects:

```toml
description = "FastAPI + MySQL API on the providers' own SDKs, and a React dashboard"   # shown by `fstack doctor`
answers = ["api_port", "web_port"]   # what `fstack new` asks; the rest stay as they are
install = [{ dir = "backend", run = "uv sync --compile-bytecode" }, { dir = "frontend", run = "{pm} install" }]
next = [["uv run tasks.py help", "every task"]]   # printed after `fstack new`
# Optional: printed after `fstack update` when it touched a file matching `paths`.
update = [{ paths = ["backend/migrations/*.sql"], run = "bun run db:migrate", comment = "new migrations" }]

# Optional: a part that also makes a project by itself, one table each. `fstack new` asks for
# all of them or one (`--only frontend`).
[parts.frontend]
title = "Frontend"   # the list shows "Frontend — <about>"
about = "the dashboard alone, for an fstack API that runs elsewhere"
paths = ["frontend"]   # files and folders it holds; an install step in them goes with it
answers = ["accent", "pm"]   # what only it asks
next = [["uv run tasks.py dev", "web :{web_port}"]]   # a command two parts have is printed once, with both comments
alone = "it calls the API on :{api_port}"   # printed when the project has no other part
launch = ["web"]   # its configurations in .claude/launch.json

# Optional: a feature a project picks or leaves out, one table each, in the checklist's order.
[features.audio]
title = "Audio"   # the checklist shows "Audio — <about>"
about = "record or upload audio, transcribe it, and make speech"
paths = ["backend/app/features/audio", "frontend/src/features/audio"]   # files and folders it holds
python = ["av", "numpy"]   # requirements it adds to backend/pyproject.toml, by name
was = ["backend/app/api/routes/audio.py"]   # where it was before: older projects with it keep it
```

A new template is a new folder with that file, and the folder's name is the template's
name.

A file outside every part's `paths` is in every project. Give it what each project needs:

- `tasks.py` lists a task only when the folder it works in is there (`@task("web", FRONTEND)`).
- Other text files mark the lines that only some projects get. Each marker is a comment on a
  line of its own, `# …` or `<!-- … -->`, and blocks don't nest:

  ```yaml
  # fstack:with frontend
  - uses: oven-sh/setup-bun@v2
  # fstack:end
  ```

  `fstack:with backend frontend` keeps the block in a project that has both parts,
  `fstack:only backend` in one that has the backend and nothing else.

A test in one part can't read the other's files, unless it is skipped without them
(`HAS_REGISTRY` in `frontend/src/test/session.ts`). A new shared file goes in `SHARED`
(`tests/test_templates.py`).

A feature's `paths` must hold all of its files, and no other feature's. A project that
leaves the feature out gets none of them, and none of its `python` requirements.
`uv run pytest` fails on a `backend/app/features/<f>/` that no feature lists, and on a
listed path that the template lacks.

The default template's Alembic revisions have four-digit ids, 0001–0999, from one counter
for the core and every feature. Core revisions sit in `backend/alembic/versions/` and form
one chain. A feature's revisions sit in `backend/alembic/versions/<feature>/` and form one
chain on a branch named after the feature, whose first revision follows a core revision.
The template holds no merge revision, so Alembic can see several heads. `uv run pytest`
checks all of this.

To add a revision, migrate your database to every head (`uv run alembic upgrade heads`).
Then run one of these commands in `templates/default/backend`, with the next id.
`<core head>` is the newest revision directly in `versions/`.

- A core revision:

  ```bash
  uv run alembic revision --autogenerate --rev-id 0017 --head <core head> --splice -m "…"
  ```

- A feature's revision. Alembic writes the file into `versions/`: move it into
  `versions/audio/`.

  ```bash
  uv run alembic revision --autogenerate --rev-id 0017 --head audio@head -m "…"
  ```

- A feature's first revision, which starts its branch. Move the file into
  `versions/audio/`, and start its `upgrade()` with `if adopt(TABLES): return`
  (`app/db/migrations.py`).

  ```bash
  uv run alembic revision --autogenerate --rev-id 0017 --head <core head> --splice --branch-label audio -m "…"
  ```

Autogenerate writes every difference between the tables and your database: keep only the
changes that belong to the revision. `--splice` lets a revision follow a core revision that
a feature's branch already follows.

Never edit a revision that has shipped. Databases have already run it, so changing its
`down_revision` (or anything else) corrupts them. Add a new revision instead.

## Releasing

Releases are automatic. Versions are `vX.Y.Z` tags on `main`, following
[SemVer](https://semver.org); the version is set in one place, `src/fstack/__init__.py`,
and CI sets it.

When CI passes on `main` and CHANGELOG.md has an `## Unreleased` section, the
[Release workflow](.github/workflows/release.yml) runs `scripts/release.py`. It:

- picks the bump from the Conventional Commits since the last tag: a breaking change
  (`feat!:`, `BREAKING CHANGE:`) is major (minor while fstack is 0.x), `feat` is minor,
  anything else is a patch. Numbers never roll over: 0.5.10 follows 0.5.9.
- bumps at least as much as the heading asks: `## Unreleased (minor)` for a `fix` that
  projects still have to act on (a migration, a new dependency, a `.fstack.json` change),
  `## Unreleased (major)` to leave 0.x.
- sets `__version__`, dates the section and updates the version README shows.

The workflow then commits `chore(release): X.Y.Z`, tags `vX.Y.Z`, pushes both to `main` and
publishes the GitHub release with the section as its notes.

- `python3 scripts/release.py --dry-run` says what the next release would be.
- If `main` moved on before a release ran, the next CI run releases it. To release by hand,
  run **Release** from the Actions tab on `main` and pick at least a bump.
- Afterwards, tell the team to run `uv tool upgrade fstack`, read the CHANGELOG, and run
  `fstack update` in their projects.

Versions are for people: what changed, what to pin, `fstack update --from v0.1.0`.
`fstack update` itself goes by commits, so a project made between releases updates fine.
