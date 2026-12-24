"""Templates: their manifests, and the project files they render into."""

from __future__ import annotations

import itertools
import json
import os
import re
import tomllib
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

from fstack import merge
from fstack.answers import ANSWER_FLAGS, META, SLUG, Answers
from fstack.output import FstackError, shown

TEMPLATES = "templates"  # templates/<name>/ in fstack's repo, fstack/templates/ in the wheel
DEFAULT_TEMPLATE = "default"  # the original FastAPI + React template
MANIFEST = "fstack-template.toml"  # in each template; never copied into projects
PYPROJECT = "backend/pyproject.toml"  # where a feature's `python` requirements are listed
LAUNCH = ".claude/launch.json"  # where a part's `launch` configurations are listed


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
class Part:
    """A part of a template that also makes a project by itself, like its backend:
    `[parts.<name>]` in its manifest. A project has at least one."""

    name: str
    title: str
    about: str  # one line: what it is
    paths: tuple[str, ...]  # its files: these, and everything in these folders
    asks: tuple[str, ...] = ()  # answers that only it uses
    next: tuple[tuple[str, str], ...] = ()  # (command, comment) printed after `fstack new`
    alone: str = ""  # printed too when it is the project's only part
    launch: tuple[str, ...] = ()  # its configurations in .claude/launch.json

    def owns(self, rel: str) -> bool:
        return _under(rel, self.paths)


@dataclass(frozen=True)
class Template:
    """A template as a project with some of its parts uses it: see `load_template`."""

    name: str
    path: Path
    description: str
    asks: tuple[str, ...]  # which of ANSWER_FLAGS it uses
    install: tuple[tuple[str, str], ...]  # (dir, command) run after scaffolding
    next: tuple[tuple[str, str], ...]  # (command, comment) printed at the end
    # (path globs, command, comment): printed after `fstack update` touched a matching file
    update: tuple[tuple[tuple[str, ...], str, str], ...] = ()
    features: dict[str, Feature] = field(default_factory=dict)  # in the manifest's order
    parts: dict[str, Part] = field(default_factory=dict)  # every one, in the manifest's order


def template_names(root: Path) -> list[str]:
    return sorted(p.parent.name for p in root.glob(f"*/{MANIFEST}"))


def load_template(root: Path, name: str, parts: Collection[str] | None = None) -> Template:
    """Template `name`, from its manifest: what a project with only `parts` of it (default:
    every one) is asked, installs and does next."""
    path = root / name
    if not SLUG.fullmatch(name) or not (path / MANIFEST).is_file():
        known = ", ".join(template_names(root)) or "none"
        raise FstackError(f"no template {name!r} in this fstack (it has: {known}): `uv tool upgrade fstack`?")
    try:
        spec = tomllib.loads((path / MANIFEST).read_text(encoding="utf-8"))
        every, features = parse_parts(spec), parse_features(spec)
        chosen = [part for part in every.values() if parts is None or part.name in parts]
        left_out = [part for part in every.values() if part not in chosen]
        asks = _answers(spec.get("answers", [])) + tuple(key for part in chosen for key in part.asks)
        install = tuple(
            (str(s["dir"]), str(s["run"])) for s in spec.get("install", []) if not any(p.owns(str(s["dir"])) for p in left_out)
        )
        steps = _joined([_steps(spec.get("next", [])), *(part.next for part in chosen)])
        hints = tuple(_update_hint(hint) for hint in spec.get("update", []))
        description = str(spec.get("description", ""))
    except (tomllib.TOMLDecodeError, KeyError, TypeError, ValueError) as exc:
        raise FstackError(f"{TEMPLATES}/{name}/{MANIFEST} is malformed: {exc}") from exc
    return Template(name, path, description, asks, install, steps, hints, features, every)


def _answers(value: Iterable[object]) -> tuple[str, ...]:
    asks = tuple(str(key) for key in value)
    if unknown := sorted(set(asks) - ANSWER_FLAGS.keys()):
        raise ValueError(f"unknown answers {unknown}")
    return asks


def _steps(value: Iterable[tuple[object, object]]) -> tuple[tuple[str, str], ...]:
    return tuple((str(cmd), str(comment)) for cmd, comment in value)


def _joined(lists: Iterable[tuple[tuple[str, str], ...]]) -> tuple[tuple[str, str], ...]:
    """These steps in one list, in order. A command that several of them have comes once, with
    their comments joined: `dev` is "api :8100" for a backend and "api :8100 + web :5200" with
    a frontend."""
    comments: dict[str, list[str]] = {}
    for cmd, comment in itertools.chain.from_iterable(lists):
        comments.setdefault(cmd, []).append(comment)
    return tuple((cmd, " + ".join(filter(None, found))) for cmd, found in comments.items())


PART_KEYS = {"title", "about", "paths", "answers", "next", "alone", "launch"}


def parse_parts(spec: dict[str, object]) -> dict[str, Part]:
    """A manifest's `[parts.<name>]` tables, in order. ValueError names what's wrong."""
    parts: dict[str, Part] = {}
    for name, key, table in _tables(spec, "parts", PART_KEYS):
        title, about = _line(table.get("title"), f"{key}.title"), _line(table.get("about"), f"{key}.about")
        paths = _paths(table.get("paths"), f"{key}.paths")
        if not paths:
            raise ValueError(f"{key}.paths lists none of its files")
        alone = _line(table["alone"], f"{key}.alone") if "alone" in table else ""
        launch = tuple(str(configuration) for configuration in table.get("launch", []))
        parts[name] = Part(name, title, about, paths, _answers(table.get("answers", [])), _steps(table.get("next", [])), alone, launch)
    _apart("parts", parts.values())
    return parts


FEATURE_KEYS = {"title", "about", "paths", "python", "was"}
# A requirement's name at the start of a dependency string (PEP 508).
REQUIREMENT = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?")


def parse_features(spec: dict[str, object]) -> dict[str, Feature]:
    """A manifest's `[features.<name>]` tables, in order. ValueError names what's wrong."""
    features: dict[str, Feature] = {}
    for name, key, table in _tables(spec, "features", FEATURE_KEYS):
        title, about = _line(table.get("title"), f"{key}.title"), _line(table.get("about"), f"{key}.about")
        paths = _paths(table.get("paths"), f"{key}.paths")
        if not paths:
            raise ValueError(f"{key}.paths lists none of its files")
        python = _requirements(table.get("python", []), f"{key}.python")
        features[name] = Feature(name, title, about, paths, python, _paths(table.get("was", []), f"{key}.was"))
    _apart("features", features.values())
    if both := sorted(features.keys() & spec.get("parts", {}).keys()):  # `--with` takes either
        raise ValueError(f"{both[0]} is both a part and a feature")
    return features


def _tables(spec: dict[str, object], kind: str, keys: set[str]) -> Iterator[tuple[str, str, dict[str, object]]]:
    """Each `[<kind>.<name>]` table of a manifest: its name, its key and itself."""
    tables = spec.get(kind, {})
    one = kind.removesuffix("s")
    if not isinstance(tables, dict):
        raise ValueError(f"`{kind}` holds a [{kind}.<name>] table per {one}")
    for name, table in tables.items():
        if not SLUG.fullmatch(name):
            raise ValueError(f"{one} name {name!r} isn't a name like `audio`")
        if not isinstance(table, dict):
            raise ValueError(f"{kind}.{name} isn't a table")
        if unknown := sorted(set(table) - keys):
            raise ValueError(f"{kind}.{name} has unknown keys {unknown}")
        yield name, f"{kind}.{name}", table


def _apart(kind: str, owners: Iterable[Part | Feature]) -> None:
    """No file belongs to two of `owners`."""
    held = [(path, owner.name) for owner in owners for path in owner.paths]
    for (a, first), (b, second) in itertools.combinations(held, 2):
        if first != second and (_under(a, [b]) or _under(b, [a])):
            raise ValueError(f"{kind} {first} and {second} both hold {b if _under(a, [b]) else a}")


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


def _manifest_choices(src: Path) -> tuple[dict[str, Part], dict[str, Feature]]:
    """The parts and features the manifest of template folder `src` lists: none in a template
    from before fstack had them."""
    path = src / MANIFEST
    if not path.is_file():
        return {}, {}
    try:
        spec = tomllib.loads(path.read_text(encoding="utf-8"))
        return parse_parts(spec), parse_features(spec)
    except (tomllib.TOMLDecodeError, KeyError, TypeError, ValueError) as exc:
        raise FstackError(f"{MANIFEST} in {src} is malformed: {exc}") from exc


def known_features(template: Template, names: Iterable[str], where: str) -> frozenset[str]:
    """`names`, each a feature of `template`, else an error naming the unknown and the known."""
    return _known(template, "feature", template.features, names, where)


def known_parts(template: Template, names: Iterable[str], where: str) -> frozenset[str]:
    """`names`, each a part of `template`, else an error naming the unknown and the known."""
    return _known(template, "part", template.parts, names, where)


def known_choices(template: Template, names: Iterable[str], where: str) -> frozenset[str]:
    """`names`, each a part or a feature of `template`, else an error as for either."""
    kind = "part or feature" if template.parts else "feature"
    return _known(template, kind, (*template.parts, *template.features), names, where)


def _known(template: Template, kind: str, listed: Iterable[str], names: Iterable[str], where: str) -> frozenset[str]:
    chosen, known = frozenset(names), tuple(listed)
    if unknown := sorted(chosen - set(known)):
        strangers = ", ".join(repr(name) for name in unknown)
        raise FstackError(f"{where}: the {template.name} template has no {kind} {strangers} (it has: {', '.join(known) or 'none'})")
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
    manifest, with the starter tokens replaced, and without the parts and features `answers`
    leave out (their files, a part's blocks in the files the parts share, a feature's
    requirements in backend/pyproject.toml). `only` limits it to those paths (a checkout's
    git-ignored files never belong in a project). `fstack update` re-renders old revisions
    with this, so what it makes of a template must never change."""
    rules = answers.replacements()
    parts, features = _manifest_choices(src)
    kept_parts = parts.keys() if answers.parts is None else parts.keys() & answers.parts
    chosen = [feature for name, feature in features.items() if name in answers.features]
    left_out = [feature for name, feature in features.items() if name not in answers.features]
    absent = [*left_out, *(part for name, part in parts.items() if name not in kept_parts)]
    tree: merge.Tree = {}
    for rel in template_files(src):
        key = rel.as_posix()
        if key == MANIFEST or (only is not None and key not in only) or any(p.owns(key) for p in absent):
            continue
        entry = read_entry(src / rel)
        text = as_text(key, entry.data)
        if text is not None:
            if parts:
                text = _for_parts(key, text, kept_parts, parts.keys())
            for pattern, value in rules:
                text = pattern.sub(value, text)
            entry = merge.Entry(text.encode("utf-8"), entry.executable)
        tree[key] = entry
    drop_requirements(tree, left_out, chosen)
    if gone := {name for part in parts.values() if part.name not in kept_parts for name in part.launch}:
        _edit(tree, LAUNCH, lambda text: _without_launches(text, gone))
    set_package_manager(tree, answers)
    return tree


# A line that starts or ends a block which only some projects get, in a file that the parts
# share: `# fstack:with backend`, `<!-- fstack:only frontend -->`, `# fstack:end`.
MARKER = re.compile(r"\s*(?:# fstack:(\w+)((?: [\w-]+)*)|<!-- fstack:(\w+)((?: [\w-]+)*) -->)\s*")


def _for_parts(rel: str, text: str, kept: Collection[str], known: Collection[str]) -> str:
    """`text` as a project with the parts `kept` gets it. A `with <part>…` block stays when the
    project has all of the parts it names, an `only <part>…` block when it has them and no
    other. The marker lines go either way."""
    lines, block = [], None  # block: whether the open one stays
    for number, line in enumerate(text.splitlines(keepends=True), start=1):
        marker = MARKER.fullmatch(line)
        if marker is None:
            if block is not False:
                lines.append(line)
            continue
        kind, named = marker[1] or marker[3], (marker[2] or marker[4] or "").split()
        opens = kind in {"with", "only"} and bool(named) and set(named) <= set(known)
        if not (opens and block is None or kind == "end" and not named and block is not None):
            raise FstackError(f"{rel}:{number}: {line.strip()} doesn't open or close a block of the parts {', '.join(known)}")
        block = None if kind == "end" else set(named) == set(kept) if kind == "only" else set(named) <= set(kept)
    if block is not None:
        raise FstackError(f"{rel}: its last fstack:with or fstack:only block has no fstack:end")
    return "".join(lines)


def _without_launches(text: str, names: Collection[str]) -> str:
    """.claude/launch.json `text` without the configurations called one of `names`."""
    spec = json.loads(text)
    spec["configurations"] = [c for c in spec["configurations"] if c["name"] not in names]
    return json.dumps(spec, indent=2, ensure_ascii=False) + "\n"


# A line of a TOML array that holds one string, with or without a comma and a comment.
ARRAY_ITEM = re.compile(r"""\s*(?:"([^"]*)"|'([^']*)')\s*,?\s*(?:#.*)?""")


def drop_requirements(tree: merge.Tree, left_out: Iterable[Feature], chosen: Iterable[Feature]) -> None:
    """Takes what the features `left_out` require out of backend/pyproject.toml. A requirement
    that a `chosen` one lists too stays."""
    unused = {_normal(n) for f in left_out for n in f.python} - {_normal(n) for f in chosen for n in f.python}
    if unused:
        _edit(tree, PYPROJECT, lambda text: _without_requirements(text, unused))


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
