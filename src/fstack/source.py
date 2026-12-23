"""Where templates come from: this fstack's own files, and its git history for the
revisions a project was made from."""

from __future__ import annotations

import importlib.metadata
import io
import json
import os
import re
import subprocess
import tarfile
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path, PurePath

from fstack import merge
from fstack.answers import Answers
from fstack.output import FstackError, shown, step
from fstack.template import DEFAULT_TEMPLATE, TEMPLATES, Template, load_template, render_tree, templates_root
from fstack.tools import find, program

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
    local: bool = False  # `repo` is this fstack's own checkout (editable install), not a URL

    def template(self, name: str, parts: Collection[str] | None = None) -> Template:
        return load_template(self.root, name, parts)

    def render(self, template: Template, answers: Answers) -> merge.Tree:
        """The project `answers` make from `template` as this fstack has it: in a checkout,
        only the files git doesn't ignore."""
        only = None
        if self.files is not None:
            prefix = f"{template.name}/"
            only = frozenset(p.removeprefix(prefix) for p in self.files if p.startswith(prefix))
        return render_tree(template.path, answers, only)


def git_output(cwd: Path, *args: str) -> str:
    proc = subprocess.run([program("git"), *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise FstackError(proc.stderr.strip() or f"git {' '.join(args)} failed")
    return proc.stdout.strip()


def git_list(cwd: Path, *args: str) -> list[str]:
    """A NUL-separated git listing (`-z`), paths kept exactly."""
    proc = subprocess.run([program("git"), *args], cwd=cwd, capture_output=True)
    if proc.returncode != 0:
        raise FstackError(proc.stderr.decode(errors="replace").strip() or f"git {' '.join(args)} failed")
    return [p for p in proc.stdout.decode("utf-8", errors="surrogateescape").split("\0") if p]


def installed_source() -> Source:
    root = templates_root()
    checkout = root.parent
    if (checkout / ".git").exists() and find("git"):  # editable install / run from the repo
        try:
            commit = git_output(checkout, "rev-parse", "HEAD")
            changed = git_list(checkout, "status", "--porcelain", "-z", "--no-renames", "-uall", "--", TEMPLATES)
            listed = git_list(checkout, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", TEMPLATES)
        except FstackError:
            return Source(root, None, None)
        # "XY templates/<name>/…": the templates with uncommitted changes
        dirty = frozenset(entry[3:].split("/")[1] for entry in changed if entry[3:].count("/") >= 2)
        files = frozenset(p.removeprefix(f"{TEMPLATES}/") for p in listed)
        return Source(root, str(checkout), commit, dirty, files, local=True)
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
    proc = subprocess.run([program("git"), "cat-file", "-e", f"{rev}^{{commit}}"], cwd=gitdir, capture_output=True)
    return proc.returncode == 0


def fstack_repo(source: Source, *revs: str) -> Path:
    """A git dir with fstack's history that has every one of `revs`."""
    if source.repo is None:
        raise FstackError(
            "this fstack wasn't installed from git, so older templates can't be fetched; "
            "reinstall with `uv tool install git+https://github.com/ajipurn/fstack`"
        )
    # Only the editable install's own checkout: a URL read as a path would be relative to the
    # current directory, i.e. whatever the project being updated puts there.
    if source.local:  # editable install: the checkout itself, never fetched into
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
    proc = subprocess.run([program("git"), "merge-base", "--is-ancestor", base_rev, commit], cwd=gitdir, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode == 1:
        raise FstackError(
            f"the installed fstack ({commit[:7]}) is older than this project's template ({base_rev[:7]}) "
            "or on another branch, so updating would undo template changes: `uv tool upgrade fstack` first"
        )
    if proc.returncode != 0:
        raise FstackError(proc.stderr.strip() or "git merge-base failed")


def extract(gitdir: Path, rev: str, dest: Path, *paths: str) -> bool:
    """`git archive` of `rev` (optionally only `paths`) unpacked into `dest`: its folders and
    regular files, never a link. A project's scaffold commit is whoever made the clone's to
    write, and on Python 3.12 before 3.12.11 and 3.13 before 3.13.4 a chain of symlinks gets
    past tarfile's `data` filter and writes anywhere (CVE-2025-4517): with no link unpacked,
    no path can lead through one, and none may name a place outside `dest` by itself."""
    archive = subprocess.run([program("git"), "archive", "--format=tar", rev, *paths], cwd=gitdir, capture_output=True)
    if archive.returncode != 0:
        return False
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tar:
        members = [member for member in tar.getmembers() if member.isfile() or member.isdir()]
        for member in members:
            name = PurePath(member.name)
            if name.anchor or ".." in name.parts:
                raise FstackError(f"{shown(member.name)} in {shown(rev)} leads outside the folder it's unpacked in: refusing to unpack it")
        tar.extractall(dest, members=members, filter="data")
    return True


def checkout_template(gitdir: Path, rev: str, name: str, dest: Path) -> Path:
    """Template `name` as it was at fstack revision `rev`, extracted under `dest`."""
    paths = [f"{TEMPLATES}/{name}"] + ([LEGACY_DIR] if name == DEFAULT_TEMPLATE else [])
    for path in paths:
        if extract(gitdir, rev, dest, path):
            return dest / path
    raise FstackError(f"fstack revision {rev!r} has no {TEMPLATES}/{name}/")
