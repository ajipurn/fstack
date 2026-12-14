"""Rules the templates fstack ships follow, as functions: test_templates checks the real
templates with them."""

import ast
import re
import tomllib
from pathlib import Path

from fstack import merge
from fstack.template import DEFAULT_TEMPLATE, MANIFEST
from fstack.update import MIGRATIONS

# Every key a manifest may have. fstack ignores unknown keys, so a typo (`answer =`) fails here.
MANIFEST_KEYS = {"description", "answers", "install", "next", "update"}


def manifest_problems(root: Path, name: str) -> list[str]:
    spec = tomllib.loads((root / name / MANIFEST).read_text(encoding="utf-8"))
    return [f"{name}: unknown manifest key {key!r} (a typo?)" for key in sorted(set(spec) - MANIFEST_KEYS)]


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


def alembic_problems(name: str, tree: merge.Tree) -> list[str]:
    """The Alembic history in template `name`, rendered: ids used once, parents that exist,
    exactly one head. In the default template, ids are fstack's four digits, 0001-0999 (other
    templates keep the ids they have)."""
    revisions: dict[str, tuple[str, tuple[str, ...]]] = {}
    problems = []
    for rel, entry in sorted(tree.items()):
        if not rel.startswith(MIGRATIONS) or "/" in rel.removeprefix(MIGRATIONS) or not rel.endswith(".py"):
            continue
        rev, parents = revision(entry.data.decode("utf-8"), rel)
        if rev in revisions:
            problems.append(f"{rel} and {revisions[rev][0]} are both revision {rev}")
        revisions[rev] = (rel, parents)
        if name == DEFAULT_TEMPLATE and not (re.fullmatch(r"\d{4}", rev) and 1 <= int(rev) <= 999):
            problems.append(f"{rel}: revision {rev!r} isn't four digits in 0001-0999")
    for rel, parents in revisions.values():
        problems += [f"{rel} follows {parent}, which no revision is" for parent in parents if parent not in revisions]
    heads = sorted(set(revisions) - {parent for _, parents in revisions.values() for parent in parents})
    if len(heads) > 1:
        problems.append(f"{name} has {len(heads)} heads ({', '.join(heads)}): one revision must follow them all")
    elif revisions and not heads:
        problems.append(f"{name}'s revisions have no head (a cycle)")
    return problems
