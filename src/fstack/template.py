"""Templates: their manifests, and the project files they render into."""

from __future__ import annotations

import itertools
import os
import re
import tomllib
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

from fstack import merge
from fstack.answers import ANSWER_FLAGS, META, SLUG, Answers
from fstack.output import FstackError, shown

TEMPLATES = "templates"  # templates/<name>/ in fstack's repo, fstack/templates/ in the wheel
DEFAULT_TEMPLATE = "default"  # the original FastAPI + React template
MANIFEST = "fstack-template.toml"  # in each template; never copied into projects
PYPROJECT = "backend/pyproject.toml"  # where a feature's `python` requirements are listed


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
class Feature:
    """A part of a template that a project takes or leaves: `[features.<name>]` in its manifest."""

    name: str
    title: str
    about: str  # one line: what a project gets
    paths: tuple[str, ...]  # its files: these, and everything in these folders
    python: tuple[str, ...]  # requirement names it adds to backend/pyproject.toml
    was: tuple[str, ...] = ()  # where it lived before it was a feature (an update's legacy rule)

    def owns(self, rel: str) -> bool:
        return _under(rel, self.paths)

    def found_in(self, tree: Iterable[str]) -> bool:
        """Whether these project files hold the feature: a file where it lives, or where it
        lived before it was a feature."""
        return any(_under(rel, self.paths + self.was) for rel in tree)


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
    features: dict[str, Feature] = field(default_factory=dict)  # in the manifest's order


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
        features = parse_features(spec)
    except (tomllib.TOMLDecodeError, KeyError, TypeError, ValueError) as exc:
        raise FstackError(f"{TEMPLATES}/{name}/{MANIFEST} is malformed: {exc}") from exc
    return Template(name, path, description, asks, install, steps, hints, features)


FEATURE_KEYS = {"title", "about", "paths", "python", "was"}
# A requirement's name at the start of a dependency string (PEP 508).
REQUIREMENT = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?")


def parse_features(spec: dict[str, object]) -> dict[str, Feature]:
    """A manifest's `[features.<name>]` tables, in order. ValueError names what's wrong."""
    tables = spec.get("features", {})
    if not isinstance(tables, dict):
        raise ValueError("`features` holds a [features.<name>] table per feature")
    features: dict[str, Feature] = {}
    for name, table in tables.items():
        if not SLUG.fullmatch(name):
            raise ValueError(f"feature name {name!r} isn't a name like `audio`")
        if not isinstance(table, dict):
            raise ValueError(f"features.{name} isn't a table")
        if unknown := sorted(set(table) - FEATURE_KEYS):
            raise ValueError(f"features.{name} has unknown keys {unknown}")
        key = f"features.{name}"
        title, about = _line(table.get("title"), f"{key}.title"), _line(table.get("about"), f"{key}.about")
        paths = _paths(table.get("paths"), f"{key}.paths")
        if not paths:
            raise ValueError(f"{key}.paths lists none of its files")
        python = _requirements(table.get("python", []), f"{key}.python")
        features[name] = Feature(name, title, about, paths, python, _paths(table.get("was", []), f"{key}.was"))
    held = [(path, feature.name) for feature in features.values() for path in feature.paths]
    for (a, first), (b, second) in itertools.combinations(held, 2):
        if first != second and (_under(a, [b]) or _under(b, [a])):
            raise ValueError(f"features {first} and {second} both hold {b if _under(a, [b]) else a}")
    return features


def _line(value: object, key: str) -> str:
    if not isinstance(value, str) or not value.strip() or "\n" in value:
        raise ValueError(f"{key} must be one line of text")
    return value


def _paths(value: object, key: str) -> tuple[str, ...]:
    """Paths in the template, POSIX style: no leading or trailing `/`, no `.` or `..`."""
    if not isinstance(value, list) or not all(
        isinstance(path, str) and "\\" not in path and all(part not in ("", ".", "..") for part in path.split("/"))
        for path in value
    ):
        raise ValueError(f"{key} {value!r} isn't a list of paths in the template, like backend/app/features/audio")
    return tuple(value)


def _requirements(value: object, key: str) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(name, str) and REQUIREMENT.fullmatch(name) for name in value):
        raise ValueError(f"{key} {value!r} isn't a list of requirement names, like numpy")
    return tuple(value)


def _under(rel: str, paths: Iterable[str]) -> bool:
    return any(rel == path or rel.startswith(f"{path}/") for path in paths)


def _normal(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()  # PEP 503: Py_Yaml is py-yaml


def manifest_features(src: Path) -> dict[str, Feature]:
    """The features the manifest of template folder `src` lists: none in a template from
    before fstack had features."""
    path = src / MANIFEST
    if not path.is_file():
        return {}
    try:
        return parse_features(tomllib.loads(path.read_text(encoding="utf-8")))
    except (tomllib.TOMLDecodeError, ValueError) as exc:
        raise FstackError(f"{MANIFEST} in {src} is malformed: {exc}") from exc


def known_features(template: Template, names: Iterable[str], where: str) -> frozenset[str]:
    """`names`, each a feature of `template`, else an error naming the unknown and the known."""
    chosen = frozenset(names)
    if unknown := sorted(chosen - template.features.keys()):
        listed = ", ".join(repr(name) for name in unknown)
        known = ", ".join(template.features) or "none"
        raise FstackError(f"{where}: the {template.name} template has no feature {listed} (it has: {known})")
    return chosen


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
    manifest, with the starter tokens replaced, and without the features `answers` leave out
    (their files, and their requirements in backend/pyproject.toml). `only` limits it to those
    paths (a checkout's git-ignored files never belong in a project). `fstack update`
    re-renders old revisions with this, so what it makes of a template must never change."""
    rules = answers.replacements()
    features = manifest_features(src).values()
    chosen = [feature for feature in features if feature.name in answers.features]
    left_out = [feature for feature in features if feature.name not in answers.features]
    tree: merge.Tree = {}
    for rel in template_files(src):
        key = rel.as_posix()
        if key == MANIFEST or (only is not None and key not in only) or any(f.owns(key) for f in left_out):
            continue
        entry = read_entry(src / rel)
        text = as_text(key, entry.data)
        if text is not None:
            for pattern, value in rules:
                text = pattern.sub(value, text)
            entry = merge.Entry(text.encode("utf-8"), entry.executable)
        tree[key] = entry
    # A requirement that a chosen feature lists too stays.
    unused = {_normal(n) for f in left_out for n in f.python} - {_normal(n) for f in chosen for n in f.python}
    if unused:
        _edit(tree, PYPROJECT, lambda text: _without_requirements(text, unused))
    set_package_manager(tree, answers)
    return tree


# A line of a TOML array that holds one string, with or without a comma and a comment.
ARRAY_ITEM = re.compile(r"""\s*(?:"([^"]*)"|'([^']*)')\s*,?\s*(?:#.*)?""")


def _without_requirements(text: str, names: set[str]) -> str:
    """pyproject.toml `text` without the lines of [project] `dependencies` that require one
    of `names` (normalized). By name: leaving out `av` keeps `avro`."""
    lines, table, listing = [], "", False
    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        if listing:
            item = ARRAY_ITEM.fullmatch(stripped)
            requirement = item and REQUIREMENT.match(item[1] or item[2] or "")
            if requirement and _normal(requirement[0]) in names:
                continue
            listing = not stripped.startswith("]")
        elif stripped.startswith("["):
            table = stripped
        elif table.startswith("[project]") and re.fullmatch(r"dependencies\s*=\s*\[\s*(?:#.*)?", stripped):
            listing = True
        lines.append(line)
    return "".join(lines)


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
