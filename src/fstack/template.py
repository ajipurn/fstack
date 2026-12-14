"""Templates: their manifests, and the project files they render into."""

from __future__ import annotations

import os
import re
import tomllib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

from fstack import merge
from fstack.answers import ANSWER_FLAGS, META, SLUG, Answers
from fstack.output import FstackError, shown

TEMPLATES = "templates"  # templates/<name>/ in fstack's repo, fstack/templates/ in the wheel
DEFAULT_TEMPLATE = "default"  # the original FastAPI + React template
MANIFEST = "fstack-template.toml"  # in each template; never copied into projects


def templates_root() -> Path:
    packaged = Path(__file__).parent / TEMPLATES
    if packaged.is_dir():
        return packaged
    return Path(__file__).resolve().parents[2] / TEMPLATES


SKIP_DIRS = {
    "node_modules",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    "dist",
    ".data",
    ".git",
    "target",
    ".svelte-kit",
}
SKIP_FILES = {
    ".DS_Store",
    ".env",
    "bun.lock",
    "pnpm-lock.yaml",
    "package-lock.json",
    "uv.lock",
    "tsconfig.tsbuildinfo",
}
BINARY_SUFFIXES = {".png", ".ico", ".jpg", ".jpeg", ".webp", ".woff", ".woff2", ".gif", ".pdf"}


@dataclass(frozen=True)
class Template:
    name: str
    path: Path
    description: str
    asks: tuple[str, ...]  # which of ANSWER_FLAGS it uses
    install: tuple[tuple[str, str], ...]  # (dir, command) run after scaffolding
    next: tuple[tuple[str, str], ...]  # (command, comment) printed at the end
    # (path globs, command, comment): printed after `fstack update` touched a matching file
    update: tuple[tuple[tuple[str, ...], str, str], ...] = ()


def template_names(root: Path) -> list[str]:
    return sorted(p.parent.name for p in root.glob(f"*/{MANIFEST}"))


def load_template(root: Path, name: str) -> Template:
    """Template `name`, from its manifest."""
    path = root / name
    if not SLUG.fullmatch(name) or not (path / MANIFEST).is_file():
        known = ", ".join(template_names(root)) or "none"
        raise FstackError(f"no template {name!r} in this fstack (it has: {known}): `uv tool upgrade fstack`?")
    try:
        spec = tomllib.loads((path / MANIFEST).read_text(encoding="utf-8"))
        asks = tuple(spec.get("answers", []))
        if unknown := sorted(set(asks) - ANSWER_FLAGS.keys()):
            raise ValueError(f"unknown answers {unknown}")
        install = tuple((str(s["dir"]), str(s["run"])) for s in spec.get("install", []))
        steps = tuple((str(cmd), str(comment)) for cmd, comment in spec.get("next", []))
        hints = tuple(_update_hint(hint) for hint in spec.get("update", []))
        description = str(spec.get("description", ""))
    except (tomllib.TOMLDecodeError, KeyError, TypeError, ValueError) as exc:
        raise FstackError(f"{TEMPLATES}/{name}/{MANIFEST} is malformed: {exc}") from exc
    return Template(name, path, description, asks, install, steps, hints)


def _update_hint(hint: dict[str, object]) -> tuple[tuple[str, ...], str, str]:
    paths = hint["paths"]
    if not isinstance(paths, list) or not paths:
        raise ValueError("each update hint needs a list of path globs in `paths`")
    return tuple(str(p) for p in paths), str(hint["run"]), str(hint.get("comment", ""))


def template_files(src: Path) -> Iterator[Path]:
    """Files that belong to a project, relative to `src` (no deps, caches, secrets, locks)."""
    for root, dirs, files in os.walk(src):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(files):
            if name not in SKIP_FILES and name != META:
                yield (Path(root) / name).relative_to(src)


def read_entry(path: Path) -> merge.Entry:
    return merge.Entry(path.read_bytes(), merge.HAS_MODES and os.access(path, os.X_OK))


def as_text(rel: str, data: bytes) -> str | None:
    if Path(rel).suffix.lower() in BINARY_SUFFIXES:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def render_tree(src: Path, answers: Answers, only: frozenset[str] | None = None) -> merge.Tree:
    """The project `answers` make from the template folder `src`, in memory: its files but its
    manifest, with the starter tokens replaced. `only` limits it to those paths (a checkout's
    git-ignored files never belong in a project). `fstack update` re-renders old revisions with
    this, so what it makes of a template must never change."""
    rules = answers.replacements()
    tree: merge.Tree = {}
    for rel in template_files(src):
        key = rel.as_posix()
        if key == MANIFEST or (only is not None and key not in only):
            continue
        entry = read_entry(src / rel)
        text = as_text(key, entry.data)
        if text is not None:
            for pattern, value in rules:
                text = pattern.sub(value, text)
            entry = merge.Entry(text.encode("utf-8"), entry.executable)
        tree[key] = entry
    set_package_manager(tree, answers)
    return tree


def write_tree(tree: merge.Tree, dest: Path) -> None:
    try:
        merge.apply([merge.Change(rel, "added", e.data, e.executable) for rel, e in tree.items()], dest)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc


def snapshot(root: Path) -> merge.Tree:
    """An already rendered project on disk (e.g. its scaffold commit) as a tree."""
    return {rel.as_posix(): read_entry(root / rel) for rel in template_files(root)}


def _edit(tree: merge.Tree, rel: str, change: Callable[[str], str]) -> None:
    if (entry := tree.get(rel)) is not None:
        tree[rel] = merge.Entry(change(entry.data.decode("utf-8")).encode("utf-8"), entry.executable)


def _pnpm_ci(text: str) -> str:
    text = text.replace("- uses: oven-sh/setup-bun@v2", "- uses: pnpm/action-setup@v4\n      - uses: actions/setup-node@v4\n        with: { node-version: 24, cache: pnpm, cache-dependency-path: frontend/pnpm-lock.yaml }")
    return text.replace("bun install --frozen-lockfile", "pnpm install --frozen-lockfile").replace("PM=bun", "PM=pnpm")


def set_package_manager(tree: merge.Tree, answers: Answers) -> None:
    if answers.pm is None:
        return
    pm, field = answers.pm, f'"packageManager": "{answers.pm}@{answers.pm_version or "latest"}"'
    _edit(tree, "frontend/package.json", lambda t: re.sub(r'"packageManager": "[^"]+"', lambda _: field, t))
    _edit(tree, "Makefile", lambda t: re.sub(r"^PM \?= \w+", lambda _: f"PM ?= {pm}", t, flags=re.M))
    if pm == "pnpm":
        _edit(tree, ".github/workflows/check.yml", _pnpm_ci)
