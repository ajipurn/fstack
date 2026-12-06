"""Templates: their manifests, and the project files they render into."""

from __future__ import annotations

import json
import os
import re
import tomllib
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path

from fstack import merge
from fstack.answers import ANSWER_FLAGS, META, SLUG, Answers
from fstack.output import FstackError, shown

TEMPLATES = "templates"  # templates/<name>/ in fstack's repo, fstack/templates/ in the wheel
DEFAULT_TEMPLATE = "default"  # the original FastAPI + React template
MANIFEST = "fstack-template.toml"  # in each template; never copied into projects
APPEND_DIR = "fstack-append"  # in an overlay: fstack-append/<path> is appended to the base's <path>
PYPROJECT = "backend/pyproject.toml"  # where an overlay's [deps] python go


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
    # An overlay's base (`extends`). asks/install/next/update are then the base's, followed
    # by the overlay's own install/next/update.
    base: Template | None = None
    python: tuple[str, ...] = ()  # [deps] python: added to the base's backend/pyproject.toml

    @property
    def layers(self) -> tuple[Template, ...]:
        """The templates a project of this one is rendered from, base first."""
        return (self.base, self) if self.base else (self,)


def template_names(root: Path) -> list[str]:
    return sorted(p.parent.name for p in root.glob(f"*/{MANIFEST}"))


# A PEP 508 requirement in [deps] python: a package name, then extras, versions or markers.
REQUIREMENT = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?(?:[ \[<>=!~;@(][^\"\\\x00-\x1f\x7f]*)?")


def package_name(requirement: str) -> str:
    """The package a PEP 508 requirement names, normalised (PEP 503): `Foo_Bar[x]>=1` → foo-bar."""
    match = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)", requirement)
    return re.sub(r"[-_.]+", "-", match.group(1) if match else requirement.strip()).lower()


def load_template(root: Path, name: str, *, base_of: str | None = None) -> Template:
    """Template `name`, from its manifest. An overlay (`extends`) comes with its base. `base_of`:
    the manifest of the overlay this one is loaded for, which it can't extend (one level)."""
    path = root / name
    if not SLUG.fullmatch(name) or not (path / MANIFEST).is_file():
        known = ", ".join(template_names(root)) or "none"
        raise FstackError(f"no template {name!r} in this fstack (it has: {known}): `uv tool upgrade fstack`?")
    where = f"{TEMPLATES}/{name}/{MANIFEST}"
    try:
        spec = tomllib.loads((path / MANIFEST).read_text(encoding="utf-8"))
        parent = spec.get("extends")
        if parent is not None:
            if not isinstance(parent, str) or not SLUG.fullmatch(parent):
                raise ValueError(f"extends {parent!r} isn't a template name")
            if parent == name:
                raise ValueError("a template can't extend itself")
            if "answers" in spec:
                raise ValueError("an overlay asks what its base asks: remove `answers`")
        python = _python_deps(spec.get("deps"), overlay=parent is not None)
        asks = tuple(spec.get("answers", []))
        if unknown := sorted(set(asks) - ANSWER_FLAGS.keys()):
            raise ValueError(f"unknown answers {unknown}")
        install = tuple((str(s["dir"]), str(s["run"])) for s in spec.get("install", []))
        steps = tuple((str(cmd), str(comment)) for cmd, comment in spec.get("next", []))
        hints = tuple(_update_hint(hint) for hint in spec.get("update", []))
        description = str(spec.get("description", ""))
    except (tomllib.TOMLDecodeError, KeyError, TypeError, ValueError) as exc:
        raise FstackError(f"{where} is malformed: {exc}") from exc
    if parent is None:
        return Template(name, path, description, asks, install, steps, hints)
    if base_of is not None:
        raise FstackError(f"{base_of} is malformed: extends {name}, which extends {parent}: one level only")
    if not (root / parent / MANIFEST).is_file():
        raise FstackError(f"{where} extends {parent!r}, which this fstack doesn't have")
    base = load_template(root, parent, base_of=where)
    # An overlay asks what its base asks; lists concatenate, so the base's steps keep flowing in.
    return Template(
        name, path, description, base.asks, base.install + install, base.next + steps, base.update + hints, base, python
    )


def _python_deps(deps: object, *, overlay: bool) -> tuple[str, ...]:
    """[deps] python: requirements an overlay adds to its base's backend/pyproject.toml."""
    if deps is None:
        return ()
    if not overlay:
        raise ValueError("[deps] is for overlays (`extends`): list dependencies in backend/pyproject.toml")
    if not isinstance(deps, dict):
        raise ValueError("[deps] must be a table")
    if unknown := sorted(set(deps) - {"python"}):
        raise ValueError(f"[deps] {unknown[0]} isn't supported yet")
    python = deps.get("python", [])
    if not isinstance(python, list):
        raise ValueError("[deps] python must be a list of requirements like 'openpyxl>=3.1,<4'")
    for requirement in python:
        if not isinstance(requirement, str) or not REQUIREMENT.fullmatch(requirement):
            raise ValueError(f"[deps] python: {requirement!r} isn't a requirement like 'openpyxl>=3.1,<4'")
    names = [package_name(r) for r in python]
    if twice := sorted({n for n in names if names.count(n) > 1}):
        raise ValueError(f"[deps] python lists {twice[0]} twice")
    return tuple(python)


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


@dataclass(frozen=True)
class Layer:
    """A folder a project is rendered from: a template, or an overlay or its base."""

    name: str
    path: Path
    only: frozenset[str] | None = None  # in a checkout: its files git doesn't ignore; None = all
    python: tuple[str, ...] = ()  # an overlay's [deps] python


Rules = list[tuple[re.Pattern[str], Callable[[re.Match[str]], str]]]


def _render_files(src: Path, rules: Rules, only: frozenset[str] | None) -> merge.Tree:
    """The files of the template folder `src` but its manifest, with the starter tokens replaced."""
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
    return tree


def compose(layers: Sequence[Layer], answers: Answers) -> merge.Tree:
    """The project `answers` make from `layers` (one template, or a base and its overlay), in
    memory. An overlay's file replaces the base's at the same path whole (bytes and x bit),
    its fstack-append/<path> is appended to <path>, and its [deps] python join
    backend/pyproject.toml. `fstack update` re-renders old bases with this, so what a rule
    produces must never change: new behaviour gets a new manifest key."""
    rules, tree = answers.replacements(), {}
    fragments: list[tuple[Layer, str, merge.Entry]] = []
    prefix = f"{APPEND_DIR}/"
    for i, layer in enumerate(layers):
        files = _render_files(layer.path, rules, layer.only)
        if i:  # an overlay: its fstack-append/ adds to the composed files, after every layer
            fragments += [(layer, key.removeprefix(prefix), files.pop(key)) for key in sorted(files) if key.startswith(prefix)]
        tree.update(files)
        _add_python(tree, layer)
    for layer, rel, fragment in fragments:
        _append(tree, layers[0].name, layer, rel, fragment)
    set_package_manager(tree, answers)  # once, on the composed files
    return tree


def render_tree(src: Path, answers: Answers, only: frozenset[str] | None = None) -> merge.Tree:
    """The project `answers` make from the one template folder `src`, in memory. `only` limits
    it to those paths (a checkout's git-ignored files never belong in a project)."""
    return compose([Layer(src.name, src, only)], answers)


def _append(tree: merge.Tree, base: str, layer: Layer, rel: str, fragment: merge.Entry) -> None:
    """`fragment` at the end of the composed `rel`, after one blank line (an empty `rel`
    becomes the fragment alone). `rel` keeps its x bit."""
    target = tree.get(rel)
    if target is None:
        raise FstackError(f"{TEMPLATES}/{layer.name}/{APPEND_DIR}/{rel}: {base} has no {rel}")
    if not target.data:
        data = fragment.data
    else:
        data = (target.data if target.data.endswith(b"\n") else target.data + b"\n") + b"\n" + fragment.data
    tree[rel] = merge.Entry(data, target.executable)


def _add_python(tree: merge.Tree, layer: Layer) -> None:
    """`layer`'s [deps] python as lines just before the closing `]` of [project].dependencies
    in backend/pyproject.toml, in manifest order, minus the packages it already lists (that
    pin wins), then a marker comment line, even when every package was skipped. A text insert,
    not a rewrite: the base's changes land above these lines, the overlay's between them and
    the marker, and a project's `uv add` below the marker, so `fstack update` merges them all
    without conflicts."""
    if not layer.python:
        return
    where = f"{TEMPLATES}/{layer.name}/{MANIFEST}"
    entry = tree.get(PYPROJECT)
    lines = entry.data.decode("utf-8").splitlines(keepends=True) if entry else []
    table, start, end = None, None, None
    for i, line in enumerate(lines):
        if start is None:
            if header := re.match(r"\s*\[\[?([^\[\]]+)\]\]?\s*(?:#.*)?$", line):
                table = header.group(1).strip()
            elif table == "project" and re.match(r"\s*dependencies\s*=\s*\[\s*(?:#.*)?$", line):
                start = i
        elif line.lstrip().startswith("]"):
            end = i
            break
    if entry is None or start is None or end is None:
        raise FstackError(f"{where}: [deps] python needs a multi-line `dependencies = [` in {PYPROJECT}")
    try:
        dependencies = tomllib.loads("".join(lines))["project"]["dependencies"]
    except (tomllib.TOMLDecodeError, KeyError, TypeError) as exc:
        raise FstackError(f"{where}: [deps] python can't read {PYPROJECT} ({exc})") from exc
    try:  # lines[end] must be the `]` that closes it, not one further down
        alone = tomllib.loads("".join(lines[start : end + 1])) == {"dependencies": dependencies}
    except tomllib.TOMLDecodeError:
        alone = False
    if not alone:
        raise FstackError(f"{where}: [deps] python needs the `]` of `dependencies = [` on a line of its own in {PYPROJECT}")
    listed = {package_name(str(dep)) for dep in dependencies}
    entries = [line for line in lines[start + 1 : end] if line.strip() and not line.lstrip().startswith("#")]
    indent = entries[0][: len(entries[0]) - len(entries[0].lstrip(" \t"))] if entries else "    "
    added = []
    for requirement in layer.python:
        if (name := package_name(requirement)) not in listed:
            listed.add(name)
            added.append(requirement)
    marker = f"{indent}# ^ from the {layer.name} template. Keep this line: fstack update merges what you add below it.\n"
    text = "".join([*lines[:end], *(f"{indent}{json.dumps(r, ensure_ascii=False)},\n" for r in added), marker, *lines[end:]])
    try:
        tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:  # the only line that can break it is the one before ours
        raise FstackError(
            f"{where}: [deps] python needs a comma after the last entry of `dependencies` in {PYPROJECT} ({exc})"
        ) from exc
    tree[PYPROJECT] = merge.Entry(text.encode("utf-8"), entry.executable)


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
