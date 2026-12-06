"""Rules the templates fstack ships follow, as functions: test_templates checks the real
templates with them, and test_overlay checks they catch mistakes in a fixture overlay."""

import ast
import hashlib
import re
import tomllib
from pathlib import Path

from fstack import merge
from fstack.source import Source
from fstack.template import (
    APPEND_DIR,
    DEFAULT_TEMPLATE,
    MANIFEST,
    PYPROJECT,
    Template,
    load_template,
    package_name,
    template_files,
)
from fstack.update import MIGRATIONS

# Every key a manifest may have. fstack ignores unknown keys, so a typo (`extend =`) fails here.
MANIFEST_KEYS = {"description", "answers", "install", "next", "update", "extends", "deps", "overrides"}
DEPS_KEYS = {"python"}
APPEND = f"{APPEND_DIR}/"


def manifest(root: Path, name: str) -> dict:
    return tomllib.loads((root / name / MANIFEST).read_text(encoding="utf-8"))


def files(root: Path, name: str, only: frozenset[str] | None) -> set[str]:
    """Template `name`'s files as fstack renders them, but its manifest."""
    found = (rel.as_posix() for rel in template_files(root / name))
    return {rel for rel in found if rel != MANIFEST and (only is None or rel in only)}


def manifest_problems(root: Path, name: str) -> list[str]:
    spec = manifest(root, name)
    problems = [f"{name}: unknown manifest key {key!r} (a typo?)" for key in sorted(set(spec) - MANIFEST_KEYS)]
    deps = spec.get("deps", {})
    if isinstance(deps, dict):
        problems += [f"{name}: unknown [deps] key {key!r}" for key in sorted(set(deps) - DEPS_KEYS)]
    return problems


def overlay_problems(source: Source, name: str) -> list[str]:
    """How template `name` sits on its base, if it's an overlay. Other templates must not
    have an overlay's pieces: their fstack-append/ would reach projects as it is."""
    root = source.root
    template = load_template(root, name)
    spec = manifest(root, name)
    own = files(root, name, source.files_of(name))
    fragments = {rel.removeprefix(APPEND) for rel in own if rel.startswith(APPEND)}
    if template.base is None:
        problems = [f"{name} isn't an overlay: [{key}] is for overlays" for key in ("deps", "overrides") if key in spec]
        return problems + ([f"{name} isn't an overlay: its {APPEND} would be copied into projects"] if fragments else [])

    base = template.base.name
    theirs = files(root, base, source.files_of(base))
    overrides = spec.get("overrides", {})
    shadowed = {rel for rel in own if not rel.startswith(APPEND)} & theirs
    problems = []
    for rel in sorted(shadowed):
        pin = "sha256:" + hashlib.sha256((root / base / rel).read_bytes()).hexdigest()
        if rel not in overrides:
            problems.append(
                f"templates/{name}/{rel} replaces {base}'s, which then stops getting {base}'s fixes: change it in "
                f'templates/{base}, or as a last resort pin it in [overrides]: "{rel}" = "{pin}"'
            )
        elif overrides[rel] != pin:
            problems.append(f"{base} changed {rel}, which {name} overrides: port the change into templates/{name}/{rel}, then pin {pin}")
    problems += [f"[overrides] {rel}: {name} doesn't replace it: drop the pin" for rel in sorted(set(overrides) - shadowed)]
    problems += [f"templates/{name}/{APPEND}{rel}: {base} has no {rel}" for rel in sorted(fragments - theirs)]
    if template.python:
        pyproject = root / base / PYPROJECT
        listed = tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"].get("dependencies", []) if pyproject.is_file() else []
        packages = {package_name(requirement) for requirement in listed}
        for requirement in template.python:
            if (package := package_name(requirement)) in packages:
                problems.append(f"{base} now lists {package}: drop it from templates/{name} [deps]")
    return problems


def revision(source: str, rel: str) -> tuple[str, tuple[str, ...]]:
    """An Alembic revision file's `revision` and `down_revision`, read without running it."""
    found: dict[str, object] = {}
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign):
            targets, value = node.targets, node.value
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets, value = [node.target], node.value
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id in {"revision", "down_revision"}:
                found[target.id] = ast.literal_eval(value)
    rev, down = found.get("revision"), found.get("down_revision")
    if not isinstance(rev, str):
        raise ValueError(f"{rel} has no `revision = '…'`")
    if down is not None and not isinstance(down, str | tuple | list):
        raise ValueError(f"{rel}: down_revision {down!r} isn't a revision, a tuple of them or None")
    return rev, () if down is None else (down,) if isinstance(down, str) else tuple(map(str, down))


def numbered(template: Template) -> bool:
    """Whether fstack's four-digit Alembic ids apply: in the default template and its overlays
    (other templates keep the ids they have)."""
    return DEFAULT_TEMPLATE in {layer.name for layer in template.layers}


def alembic_problems(name: str, tree: merge.Tree, overlay: set[str], numbered: bool) -> list[str]:
    """The Alembic history in a rendered template: ids used once, parents that exist, exactly
    one head. With fstack's numbering (`numbered`), ids are four digits: 0001-0999 for the
    base's files, 1001-1999 for the files in `overlay` (the overlay's own)."""
    revisions: dict[str, tuple[str, tuple[str, ...], bool]] = {}
    problems = []
    for rel, entry in sorted(tree.items()):
        if not rel.startswith(MIGRATIONS) or "/" in rel.removeprefix(MIGRATIONS) or not rel.endswith(".py"):
            continue
        rev, parents = revision(entry.data.decode("utf-8"), rel)
        if rev in revisions:
            problems.append(f"{rel} and {revisions[rev][0]} are both revision {rev}")
        mine = rel in overlay
        revisions[rev] = (rel, parents, mine)
        low, high = (1001, 1999) if mine else (1, 999)
        if numbered and not (re.fullmatch(r"\d{4}", rev) and low <= int(rev) <= high):
            problems.append(f"{rel}: revision {rev!r} isn't in {'the overlay' if mine else 'the base'}'s range {low:04}-{high:04}")
    for rel, parents, _ in revisions.values():
        problems += [f"{rel} follows {parent}, which no revision is" for parent in parents if parent not in revisions]
    heads = sorted(set(revisions) - {parent for _, parents, _ in revisions.values() for parent in parents})
    if len(heads) > 1:
        ours = [rev for rev in heads if revisions[rev][2]]
        theirs = [rev for rev in heads if not revisions[rev][2]]
        if ours and theirs:
            ids = [int(rev) for rev, (_, _, mine) in revisions.items() if mine and re.fullmatch(r"\d{4}", rev)]
            label = f"{max(ids) + 1:04}" if numbered and ids else "<id>"
            problems.append(
                f"{name} has {len(heads)} heads ({', '.join(heads)}): add {MIGRATIONS}<yyyymmdd>_{label}_after_"
                f"{'_'.join(theirs)}.py to the overlay with revision = '{label}' and down_revision = "
                f"{tuple(theirs + ours)!r}, and empty upgrade/downgrade (never edit a revision that has shipped)"
            )
        else:
            problems.append(f"{name} has {len(heads)} heads ({', '.join(heads)}): one revision must follow them all")
    elif revisions and not heads:
        problems.append(f"{name}'s revisions have no head (a cycle)")
    return problems
