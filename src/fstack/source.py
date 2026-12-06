"""Where templates come from: this fstack's own files, and its git history for the
revisions a project was made from."""

from __future__ import annotations

import importlib.metadata
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tomllib
from dataclasses import dataclass
from pathlib import Path

from fstack import merge
from fstack.answers import SLUG, Answers
from fstack.output import FstackError, step
from fstack.template import (
    DEFAULT_TEMPLATE,
    MANIFEST,
    TEMPLATES,
    Layer,
    Template,
    compose,
    load_template,
    templates_root,
)

LEGACY_DIR = "template"  # where `default` lived before there were several templates


FULL_SHA = re.compile(r"[0-9a-f]{40}")
REV = re.compile(r"\w[\w./@{}^~-]*")  # no leading `-`: never an option to git


@dataclass(frozen=True)
class Source:
    root: Path  # the templates this fstack ships: root/<name>/
    repo: str | None  # git checkout or URL holding the templates' history
    commit: str | None  # the commit `root` is from
    dirty: frozenset[str] = frozenset()  # templates with changes `commit` doesn't have
    files: frozenset[str] | None = None  # in a checkout: the files git doesn't ignore, relative to root

    def template(self, name: str) -> Template:
        return load_template(self.root, name)

    def files_of(self, name: str) -> frozenset[str] | None:
        if self.files is None:
            return None
        prefix = f"{name}/"
        return frozenset(p.removeprefix(prefix) for p in self.files if p.startswith(prefix))

    def layers(self, template: Template) -> list[Layer]:
        """`template`'s folders as this fstack has them, each limited to its own files git sees."""
        return [Layer(t.name, t.path, self.files_of(t.name), t.python) for t in template.layers]

    def render(self, template: Template, answers: Answers) -> merge.Tree:
        """The project `answers` make from `template` as this fstack has it."""
        return compose(self.layers(template), answers)

    def dirty_layers(self, template: Template) -> list[str]:
        """Which of the templates `template` is rendered from have uncommitted changes."""
        return [t.name for t in template.layers if t.name in self.dirty]


def git_output(cwd: Path, *args: str) -> str:
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise FstackError(proc.stderr.strip() or f"git {' '.join(args)} failed")
    return proc.stdout.strip()


def git_list(cwd: Path, *args: str) -> list[str]:
    """A NUL-separated git listing (`-z`), paths kept exactly."""
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True)
    if proc.returncode != 0:
        raise FstackError(proc.stderr.decode(errors="replace").strip() or f"git {' '.join(args)} failed")
    return [p for p in proc.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p]


def installed_source() -> Source:
    root = templates_root()
    checkout = root.parent
    if (checkout / ".git").exists() and shutil.which("git"):  # editable install / run from the repo
        try:
            commit = git_output(checkout, "rev-parse", "HEAD")
            changed = git_list(checkout, "status", "--porcelain", "-z", "--no-renames", "-uall", "--", TEMPLATES)
            listed = git_list(checkout, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", TEMPLATES)
        except FstackError:
            return Source(root, None, None)
        # "XY templates/<name>/…": the templates with uncommitted changes
        dirty = frozenset(entry[3:].split("/")[1] for entry in changed if entry[3:].count("/") >= 2)
        files = frozenset(p.removeprefix(f"{TEMPLATES}/") for p in listed)
        return Source(root, str(checkout), commit, dirty, files)
    try:  # `uv tool install git+…` records the URL and commit (PEP 610)
        raw = importlib.metadata.distribution("fstack").read_text("direct_url.json") or "{}"
        info = json.loads(raw)
    except (importlib.metadata.PackageNotFoundError, json.JSONDecodeError):
        info = {}
    vcs = info.get("vcs_info") or {}
    if vcs.get("vcs") == "git" and info.get("url"):
        return Source(root, info["url"], vcs.get("commit_id"))
    return Source(root, None, None)


def _cached_clone(url: str) -> Path:
    cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "fstack" / "repo.git"
    if not cache.exists():
        step(f"fetching fstack's history from {url}")
        cache.parent.mkdir(parents=True, exist_ok=True)
        git_output(cache.parent, "clone", "--bare", "--quiet", url, str(cache))
    return cache


def _has_commit(gitdir: Path, rev: str) -> bool:
    proc = subprocess.run(["git", "cat-file", "-e", f"{rev}^{{commit}}"], cwd=gitdir, capture_output=True)
    return proc.returncode == 0


def fstack_repo(source: Source, *revs: str) -> Path:
    """A git dir with fstack's history that has every one of `revs`."""
    if source.repo is None:
        raise FstackError(
            "this fstack wasn't installed from git, so older templates can't be fetched; "
            "reinstall with `uv tool install git+https://github.com/ajipurn/fstack`"
        )
    if Path(source.repo).is_dir():  # editable install: the checkout itself, never fetched into
        gitdir = Path(source.repo)
        if missing := [rev for rev in revs if not _has_commit(gitdir, rev)]:
            raise FstackError(f"fstack revision {missing[0]!r} isn't in {gitdir}: pull it first (git -C {gitdir} pull)")
        return gitdir
    gitdir = _cached_clone(source.repo)
    # A branch or tag name may have moved since the last fetch; a full SHA only matters when absent.
    if any(not FULL_SHA.fullmatch(rev) or not _has_commit(gitdir, rev) for rev in revs):
        git_output(gitdir, "remote", "set-url", "origin", source.repo)
        git_output(gitdir, "fetch", "--quiet", "--tags", "--force", "--prune", "origin", "+refs/heads/*:refs/heads/*")
    if missing := [rev for rev in revs if not _has_commit(gitdir, rev)]:
        raise FstackError(f"fstack revision {missing[0]!r} not found in {source.repo}")
    return gitdir


def check_not_older(gitdir: Path, base_rev: str, commit: str) -> None:
    """Refuse when the installed fstack doesn't contain the project's template: the update
    would undo template changes the project already has."""
    proc = subprocess.run(["git", "merge-base", "--is-ancestor", base_rev, commit], cwd=gitdir, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode == 1:
        raise FstackError(
            f"the installed fstack ({commit[:7]}) is older than this project's template ({base_rev[:7]}) "
            "or on another branch, so updating would undo template changes: `uv tool upgrade fstack` first"
        )
    if proc.returncode != 0:
        raise FstackError(proc.stderr.strip() or "git merge-base failed")


def extract(gitdir: Path, rev: str, dest: Path, *paths: str) -> bool:
    """`git archive` of `rev` (optionally only `paths`) unpacked into `dest`."""
    archive = subprocess.run(["git", "archive", "--format=tar", rev, *paths], cwd=gitdir, capture_output=True)
    if archive.returncode != 0:
        return False
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tar:
        tar.extractall(dest, filter="data")
    return True


def checkout_template(gitdir: Path, rev: str, name: str, dest: Path) -> Path:
    """Template `name` as it was at fstack revision `rev`, extracted under `dest`."""
    paths = [f"{TEMPLATES}/{name}"] + ([LEGACY_DIR] if name == DEFAULT_TEMPLATE else [])
    for path in paths:
        if extract(gitdir, rev, dest, path):
            return dest / path
    raise FstackError(f"fstack revision {rev!r} has no {TEMPLATES}/{name}/")


def checkout_layers(gitdir: Path, rev: str, name: str, dest: Path) -> list[Layer]:
    """Template `name` as it was at fstack revision `rev`, extracted under `dest`, as the
    layers to compose: itself, or its base and itself if its manifest then had `extends`."""
    top = checkout_template(gitdir, rev, name, dest)
    parent, python = _composition(top / MANIFEST, name, rev)
    if parent is None:
        return [Layer(name, top)]
    base = checkout_template(gitdir, rev, parent, dest)  # dest/templates/<parent> beside dest/templates/<name>
    return [Layer(parent, base), Layer(name, top, python=python)]


def _composition(manifest: Path, name: str, rev: str) -> tuple[str | None, tuple[str, ...]]:
    """What an old revision's manifest says about composing its template, `extends` and
    [deps] python, read leniently and nothing else: rules tightened since can't strand the
    projects made then. (None, ()) for a standalone template or the legacy template/."""
    if not manifest.is_file():
        return None, ()
    where = f"{TEMPLATES}/{name}/{MANIFEST} at fstack {rev[:7]}"
    try:
        spec = tomllib.loads(manifest.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
        raise FstackError(f"{where} is malformed: {exc}") from exc
    parent = spec.get("extends")
    if parent is None:
        return None, ()
    if not isinstance(parent, str) or not SLUG.fullmatch(parent) or parent == name:
        raise FstackError(f"{where} is malformed: extends {parent!r} isn't another template's name")
    deps = spec.get("deps")
    python = deps.get("python", []) if isinstance(deps, dict) else []
    if not isinstance(python, list) or not all(isinstance(r, str) for r in python):
        raise FstackError(f"{where} is malformed: [deps] python isn't a list of requirements")
    return parent, tuple(python)
