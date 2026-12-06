# Contributing to fstack

fstack is a Python CLI (`src/fstack/`, no dependencies) and the templates it ships
(`templates/<name>/`). For using it, see the [README](README.md).

- [Set up](#set-up)
- [Making a change](#making-a-change)
- [Working on a template](#working-on-a-template)
- [Overlay templates](#overlay-templates)
- [Add a template from a repo](#add-a-template-from-a-repo)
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
   starter tokens. CI runs it on Linux and Windows, and builds and checks a new project
   from the default template and one from the assess template on both.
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

Each `templates/<name>/` is a runnable project named "Fstack Starter", or an
[overlay](#overlay-templates) on one. `fstack new` rewrites these starter tokens, so keep
them intact:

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

To try a template the way a project gets it, rendered from this checkout with uncommitted
changes included, use `make try T=<template>` (see
[Try a template before it's released](README.md#try-a-template-before-its-released)).

The other templates run from their folder the same way: `bun install`, then
`bun run seed` (TypeScript) or `bun run db:migrate` (Rust), and `bun run dev`, in
`templates/typescript` or `templates/rust`; the TypeScript template's worker is
`bun run worker`. For their MySQL integration tests, set `TEST_DATABASE_URL` and run
`bun run check`.

Next to the files, `fstack-template.toml` says what the template is. It is never copied
into projects:

```toml
description = "FastAPI + llmfy + MySQL API and a React dashboard"   # shown by `fstack doctor`
answers = ["api_port", "web_port", "accent", "pm"]   # what `fstack new` asks; the rest stay as they are
install = [{ dir = "backend", run = "uv sync --compile-bytecode" }, { dir = "frontend", run = "{pm} install" }]
next = [["uv run tasks.py dev", "api :{api_port} + web :{web_port}"]]   # printed after `fstack new`
# Optional: printed after `fstack update` when it touched a file matching `paths`.
update = [{ paths = ["backend/migrations/*.sql"], run = "bun run db:migrate", comment = "new migrations" }]
```

A new template, in any stack, is a new folder with that file, and the folder's name is the
template's name. `fstack template add` writes both.

## Overlay templates

An overlay is a template made of what it adds to another one. `extends` in its manifest
names that base, and a project made from it gets both. Because the base renders first,
`fstack update` brings the base's fixes into the overlay's projects too.

```toml
description = "The default template plus reports"   # its own, shown by `fstack doctor`
extends = "default"   # another template in this fstack, which may be an overlay too
next = [["uv run tasks.py worker", "runs the background jobs"]]   # printed after the base's

[deps]
python = ["openpyxl>=3.1.5,<4"]   # added to the base's backend/pyproject.toml
```

What the manifest means:

- **Overlays stack.** The base may be an overlay itself: a project gets the bottom base,
  then each overlay on it, and every overlay's `fstack-append/` fragments after all the
  layers' files, bottom first. A cycle is refused, and a template can't extend itself. A
  [source's](README.md#private-templates) template finds its base in its own repository
  first, then in fstack.
- **No `answers`.** An overlay asks what its base asks, and `.fstack.json` looks the same as
  for the base (with `template` set to the overlay).
- **`install`, `next` and `update` add to the base's.** The base's entries come first,
  then the overlay's. When the base declares no `update` hints (the default template
  doesn't), `fstack update` still prints its built-in `uv run tasks.py setup` hint after
  `backend/pyproject.toml` or `frontend/package.json` changed, whatever the overlay
  declares.
- **`[deps] python`** lists requirements to add to the base's `backend/pyproject.toml`.
  They go just before the closing `]` of `[project].dependencies`, followed by a
  `# ^ from the <overlay> template.` comment line. The base's changes land above the
  overlay's lines, the overlay's own between them and the comment, and a project's
  `uv add` below the comment, so updates merge without conflicts (unless the project
  changed an overlay line, such as its pin, and the overlay changes it too). A package the
  base already lists is skipped (the base's pin wins), and `uv run pytest` tells you to
  drop it from `[deps]`. The base's last dependency needs a trailing comma and the `]` a
  line of its own, as `uv` writes them. `[deps] js` isn't supported yet.
- **`fstack-append/<path>`** is appended to the base's `<path>` after one blank line (an
  empty `<path>` becomes the fragment alone). It's how an overlay adds a section to
  `AGENTS.md` or `README.md` without replacing them. The folder itself never reaches
  projects. A fragment ends the file, where projects add their own sections too, so a
  change at the end of a fragment can conflict with them, as any template change can.

How it renders:

- **Don't replace a base file.** An overlay file at a base file's path wins whole (bytes
  and x bit), so the base's later fixes to it never arrive. `uv run pytest` fails on such
  a file. A change to a base file belongs in `templates/<base>/`, behind a hook the
  overlay can use. As a last resort, list the path under `[overrides]` with the sha256 of
  the base's file (`"backend/app/x.py" = "sha256:…"`; the test prints it, and only the
  tests read it). When the base's file changes, the test fails again until the change is
  ported into the overlay's copy and the pin is updated.
- **Composition is part of the update contract.** Later updates re-render a project's old
  base with today's fstack, from the manifests as they were at that revision. What an
  existing key does must never change, so new behaviour needs a new key. A golden test in
  `tests/test_overlay.py` pins how files are composed.
- **Names are permanent.** Renaming an overlay's folder strands its projects. Switching a
  project to another template by editing `.fstack.json` isn't supported either.
- `fstack template add` from an overlay's project writes a flattened, standalone
  template: no `extends`, the base's `install` and both `next` lists. It no longer gets
  the base's updates.

Alembic revisions share `backend/alembic/versions/`, so ids are split by template:

- **0001–0999** for the default template and **1001–1999** for an overlay of it, four
  digits each. `alembic revision --rev-id 1002 -m …` takes the id. Other templates, and
  overlays of them, keep the ids they have; the one-head check still applies.
- **Joins.** When the default template adds a revision, every overlay with revisions adds,
  in the same commit, an empty join revision with the next id in its range. Its
  `down_revision` is the tuple of both heads, the base's new one first, such as
  `<date>_1003_after_0006.py` with `down_revision = ("0006", "1002")`. Without it, the
  overlay's projects get two heads. In that order Alembic can still run a project's own
  revision on `1002` before `0006`, which `python -m app.cli.merge_heads` needs (the other
  order makes it refuse). `uv run pytest` checks each template has exactly one head and
  names the join file to add. When the overlay changes its schema in that commit anyway,
  its real revision can follow both heads instead.
- **Never edit a revision that has shipped.** Databases have already run it, so changing
  its `down_revision` (or anything else) corrupts them. Add a new revision instead.

An overlay folder doesn't run on its own. `scripts/overlay.py` renders it on its base into
the git-ignored `.overlays/<name>/`, with the starter tokens kept:

```bash
uv run scripts/overlay.py reports            # once, into .overlays/reports
uv run scripts/overlay.py reports --watch    # and again whenever either template changes
```

Run it there as you run `templates/default`, with a `backend/.env` that uses a database of
its own. Edit `templates/`, not `.overlays/`. A file you changed in `.overlays/` is left
as it is and listed until `--force`, and so are files only there, such as a revision
`alembic revision` just wrote: move them into `templates/<name>/`. The script copies the
base's lockfiles once and never touches `.venv`, `node_modules`, `.data` or `.env`.

A change to the default template that touches what an overlay builds on has to keep the
overlay's projects working too: render one with `fstack new demo -t <overlay>` and run its
`uv run tasks.py check`.

## Add a template from a repo

```bash
fstack template add survey --from ~/Developer/Projects/survey-portal --dry-run
fstack template add survey --from ~/Developer/Projects/survey-portal
fstack template add board --from git@github.com:acme/acme-board.git
fstack template add board-v1 --from https://github.com/acme/acme-board.git --ref v1.2
fstack new demo -t survey --dir /tmp/survey-demo  # try it, then commit templates/survey
```

This works in an fstack checkout (editable install). Commit the new template and open a
pull request so the team gets it. A template that mustn't be public goes into a
[source's](README.md#private-templates) checkout instead: `--to <source>`.

It is `fstack new` in reverse.

1. **What it takes.** The repo's committed files at its latest commit, or at the branch,
   tag or commit `--ref` names. It never takes `.env` or `.fstack.json`.
2. **What it replaces.** The project's own name in every spelling fstack uses
   (`survey-portal`, `survey_portal`, "Survey Portal"), its ports and its accent go back
   to the [starter tokens](#working-on-a-template). That way `fstack new -t survey`
   renames them for each new project.
3. **Where the answers come from**, in this order:
   1. The repo's `.fstack.json`.
   2. Its files, when fstack made the repo.
   3. A guess:
      - the name from `package.json` / `pyproject.toml` / `go.mod` / `Cargo.toml`, or the
        folder
      - the title from the README heading
      - the ports from the Makefile (`API_PORT ?=`, `WEB_PORT ?=`) or `vite.config`

   Fix a wrong guess with `--source-name`, `--source-title`, `--api-port`, `--web-port`
   or `--accent`.
4. **The install steps.** The original template's, or read from the repo (`uv sync`,
   `{pm} install`, `go mod download`, `cargo fetch`).

It reports these and leaves them to you:

- what looks like a secret
- other spellings of the name (`SurveyPortal`)
- paths with the name in them (fstack never renames paths)
- starter tokens the repo already had

A git URL is cloned with your own git credentials, so private repos work. Names too common
to replace safely (`app`, `api`, `web`…) are refused.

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
