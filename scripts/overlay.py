"""Materialise an overlay template into .overlays/<name>/ to run and check it.

An overlay (`extends` in its fstack-template.toml) holds only what it adds to its base, so
templates/<name>/ doesn't run on its own. This renders the base and the overlay, the way
`fstack new` composes them, into the git-ignored .overlays/<name>/ with the starter answers,
which change nothing (the starter tokens stay). Run it there as you run templates/default.

    uv run scripts/overlay.py reports            # write it
    uv run scripts/overlay.py reports --watch    # and again whenever either template changes

The overlay may be a source's (~/.config/fstack/sources.toml), such as a private one on
assess: a local checkout renders as it is, uncommitted changes included, and a URL source
at its latest commit. It still goes into fstack's .overlays/, which git ignores.

- The base's lockfiles are copied in when missing, so installs start from its pins.
- Only changed files are written, and files the templates dropped are removed. What a
  render never holds stays: .venv, node_modules, .data, .env, lockfiles.
- It's a git repository of its own, so tools that honour .gitignore don't skip it for
  being under fstack's ignored .overlays/ (oxlint otherwise finds no files to lint).
- Edit templates/, not .overlays/. A file changed in .overlays/ since the last sync is left
  as it is and listed (--force overwrites it), and so are files only there, such as a new
  Alembic revision: move them into templates/<name>/.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))  # fstack itself, even outside `uv run`

from fstack import cli, merge  # noqa: E402

OVERLAYS = ROOT / ".overlays"
STATE = ".overlay-sync.json"  # path → sha256 of what the last sync wrote: tells template changes from edits here
LOCKFILES = {"uv.lock", "bun.lock", "pnpm-lock.yaml", "package-lock.json", "Cargo.lock"}


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def starter() -> cli.Answers:
    """Answers that leave every starter token as it is (no ports, accent or pm to set)."""
    return cli.Answers(cli.Names(cli.STARTER["slug"], cli.STARTER["snake"], cli.STARTER["title"]))


def lockfiles(layer: cli.Layer) -> list[str]:
    """The lockfiles in `layer`'s folder that git sees (a render never holds them)."""
    found = []
    for top, dirs, files in os.walk(layer.path):
        dirs[:] = sorted(d for d in dirs if d not in cli.SKIP_DIRS)
        for name in sorted(files):
            rel = (Path(top) / name).relative_to(layer.path).as_posix()
            if name in LOCKFILES and (layer.only is None or rel in layer.only):
                found.append(rel)
    return found


def _remove(dest: Path, rel: str) -> None:
    path = dest / rel
    path.unlink(missing_ok=True)
    parent = path.parent
    while parent != dest and parent.is_dir() and not any(parent.iterdir()):
        parent.rmdir()
        parent = parent.parent


def catalog(previous: cli.Catalog | None = None) -> cli.Catalog:
    """fstack's templates and the sources', read again: fstack and a source's local checkout
    as they are now, a URL source as `previous` fetched it (a watch fetches once). A source
    that can't be read is left out."""
    fetched = {s.name: s for s in previous.sources[1:] if not Path(s.repo or "").is_dir()} if previous else {}
    sources, problems = [cli.installed_source()], []
    for spec in cli.configured_sources():
        try:
            sources.append(fetched.get(spec.name) or cli.open_source(spec))
        except cli.FstackError as exc:
            problems.append((spec.name, str(exc)))
    return cli.Catalog(tuple(sources), tuple(problems))


def where(template: cli.Template) -> str:
    """A template's folder, for messages: templates/<name>/ in fstack, its path in a source."""
    return f"templates/{template.name}/" if template.source == cli.FSTACK else f"{template.path}/"


def sync(name: str, dest: Path, *, force: bool = False, templates: cli.Catalog | None = None) -> dict[str, list[str]]:
    """Bring `dest` up to date with overlay `name` on its base. Returns what it did, by kind."""
    source = templates or catalog()
    template = source.template(name)
    if template.base is None:
        raise cli.FstackError(f"{name} isn't an overlay: it runs in place, in {where(template)}")
    tree = source.render(template, starter())
    dest.mkdir(parents=True, exist_ok=True)
    state = dest / STATE
    last: dict[str, str] = json.loads(state.read_text(encoding="utf-8")) if state.is_file() else {}
    done: dict[str, list[str]] = {"written": [], "removed": [], "edited": [], "only here": [], "locked": []}

    for layer in reversed(source.layers(template)):  # the overlay's lockfile, if it has one, wins
        for rel in lockfiles(layer):
            if not (dest / rel).exists():
                (dest / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(layer.path / rel, dest / rel)
                done["locked"].append(rel)

    synced: dict[str, str] = {}
    for rel, entry in sorted(tree.items()):
        path = dest / rel
        now = path.read_bytes() if path.is_file() else None
        if now is not None and now != entry.data and last.get(rel) != _digest(now) and not force:
            done["edited"].append(rel)  # changed here since the last sync: keep it, and what that sync wrote
            if rel in last:
                synced[rel] = last[rel]
            continue
        if now != entry.data or (merge.HAS_MODES and os.access(path, os.X_OK) != entry.executable):
            merge.write(dest, rel, entry.data, entry.executable)
            done["written"].append(rel)
        synced[rel] = _digest(entry.data)
    for rel in sorted(last.keys() - tree.keys()):
        path = dest / rel
        if not path.is_file():
            continue
        if _digest(path.read_bytes()) == last[rel] or force:
            _remove(dest, rel)
            done["removed"].append(rel)
        else:
            done["edited"].append(rel)
            synced[rel] = last[rel]
    known = tree.keys() | last.keys() | {STATE}
    done["only here"] = sorted(rel.as_posix() for rel in cli.template_files(dest) if rel.as_posix() not in known)
    state.write_text(json.dumps(synced, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    if not (dest / ".git").exists() and shutil.which("git"):
        subprocess.run(["git", "init", "-q", "-b", "main"], cwd=dest, check=False)
    return done


def shown(dest: Path) -> str:
    """`dest` relative to the current folder when it's inside it, else in full."""
    return os.path.relpath(dest) if dest.is_relative_to(Path.cwd().resolve()) else str(dest)


def report(name: str, dest: Path, done: dict[str, list[str]], folder: str | None = None) -> None:
    folder = folder or f"templates/{name}/"
    where = shown(dest)
    counts = ", ".join(f"{len(done[k])} {k}" for k in ("written", "removed") if done[k]) or "up to date"
    cli.ok(f"{where}: {name} on its base, {counts}")
    if done["locked"]:
        cli.step(f"lockfiles copied from the templates: {', '.join(done['locked'])}")
    if done["edited"]:
        cli.warn(f"changed in {where}, left as they are (edit {folder} instead, or --force): {', '.join(done['edited'])}")
    if done["only here"]:
        cli.warn(f"only in {where} (move what you want to keep into {folder}): {', '.join(done['only here'])}")


def snapshot(folders: list[Path]) -> dict[str, tuple[int, int]]:
    """Every file's mtime and size in `folders` (no node_modules, .venv…): what --watch compares."""
    seen = {}
    for folder in folders:
        for top, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs if d not in cli.SKIP_DIRS]
            for name in files:
                path = Path(top) / name
                try:
                    stat = path.stat()
                except OSError:
                    continue
                seen[str(path)] = (stat.st_mtime_ns, stat.st_size)
    return seen


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(line_buffering=True)  # --watch reports show as they happen, piped too
    if os.name == "nt":  # as fstack's own main: ✓ and › print where cp1252 lacks them
        for stream in (sys.stdout, sys.stderr):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("name", help="the overlay: templates/<name>/ with `extends` in its manifest, in fstack or a source")
    parser.add_argument("--watch", action="store_true", help="sync again whenever the overlay or its base changes")
    parser.add_argument("--force", action="store_true", help="overwrite files changed in .overlays/<name>/")
    parser.add_argument("--dest", type=Path, help="where to write it (default: .overlays/<name>/)")
    args = parser.parse_args(argv)
    dest = (args.dest or OVERLAYS / args.name).resolve()
    first = not (dest / STATE).exists()
    try:
        templates = catalog()
        for source, why in templates.problems:
            cli.warn(f"source {source} left out: {why}")
        template = templates.template(args.name)
        report(args.name, dest, sync(args.name, dest, force=args.force, templates=templates), where(template))
    except (cli.FstackError, RuntimeError) as exc:  # RuntimeError: a symlink there leads elsewhere
        cli.fail(str(exc))
        return 1
    if first:
        base = template.layers[0]
        print(f"\n  Run it in {shown(dest)} as you run {where(base)} (CONTRIBUTING.md):")
        print("  backend/.env with a database of its own, then setup, db-up, seed, dev and check.\n")
    if not args.watch:
        return 0
    cli.step(f"watching {where(template)} and its bases (Ctrl-C stops)")
    folders = [t.path for t in template.layers]
    before = snapshot(folders)
    try:
        while True:
            time.sleep(1)
            try:  # the manifest can name another base meanwhile
                folders = [t.path for t in templates.template(args.name).layers]
            except cli.FstackError:
                pass
            now = snapshot(folders)
            if now == before:
                continue
            before = now
            try:
                templates = catalog(templates)  # what git sees in each checkout now
                report(args.name, dest, sync(args.name, dest, force=args.force, templates=templates), where(template))
            except (cli.FstackError, RuntimeError) as exc:  # e.g. a half-edited manifest: wait for the next change
                cli.fail(str(exc))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
