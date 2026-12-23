"""Rules the templates fstack ships follow, as functions: test_templates checks the real
templates with them."""

import ast
import posixpath
import re
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from fstack import merge
from fstack.template import MANIFEST, Feature
from fstack.update import MIGRATIONS

# Every key a manifest may have. fstack ignores unknown keys, so a typo (`answer =`) fails here.
MANIFEST_KEYS = {"description", "answers", "install", "next", "update", "parts", "features"}


def manifest_problems(root: Path, name: str) -> list[str]:
    spec = tomllib.loads((root / name / MANIFEST).read_text(encoding="utf-8"))
    return [f"{name}: unknown manifest key {key!r} (a typo?)" for key in sorted(set(spec) - MANIFEST_KEYS)]


@dataclass(frozen=True)
class Revision:
    rel: str
    id: str
    parents: tuple[str, ...]
    labels: tuple[str, ...]


def _names(value: object, what: str, rel: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if isinstance(value, str):
        return (value,)
    if isinstance(value, tuple | list) and all(isinstance(item, str) for item in value):
        return tuple(value)
    raise ValueError(f"{rel}: {what} {value!r} isn't a name, a tuple of them or None")


def revision(source: str, rel: str) -> Revision:
    """An Alembic revision file's `revision`, `down_revision` and `branch_labels`, read
    without running it."""
    found: dict[str, object] = {}
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign):
            targets, value = node.targets, node.value
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets, value = [node.target], node.value
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id in {"revision", "down_revision", "branch_labels"}:
                found[target.id] = ast.literal_eval(value)
    rev = found.get("revision")
    if not isinstance(rev, str):
        raise ValueError(f"{rel} has no `revision = '…'`")
    parents = _names(found.get("down_revision"), "down_revision", rel)
    return Revision(rel, rev, parents, _names(found.get("branch_labels"), "branch_labels", rel))


def _chain(what: str, group: dict[str, Revision]) -> tuple[Revision | None, list[str]]:
    """`group`'s first revision, and the problems if it isn't one chain: each revision but the
    first follows the one before it."""
    children: dict[str, list[Revision]] = {}
    for rev in group.values():
        for parent in set(rev.parents) & group.keys():
            children.setdefault(parent, []).append(rev)
    problems = [f"{rev.rel} follows {', '.join(rev.parents)}: {what} holds no merge" for rev in group.values() if len(rev.parents) > 1]
    problems += [
        f"{' and '.join(sorted(kid.rel for kid in kids))} both follow {parent}: {what} is one chain"
        for parent, kids in sorted(children.items())
        if len(kids) > 1
    ]
    firsts = [rev for rev in group.values() if not set(rev.parents) & group.keys()]
    if len(firsts) != 1:
        listed = ", ".join(sorted(rev.rel for rev in firsts)) or "none"
        return None, [*problems, f"{what} has {len(firsts)} first revisions ({listed}): one chain has one"]
    if not problems:  # each revision has one child at most: follow them from the first
        chain = [firsts[0]]
        while chain[-1].id in children:
            chain.append(children[chain[-1].id][0])
        if len(chain) < len(group):
            problems.append(f"{what} is one chain from {firsts[0].rel}, and a cycle beside it")
    return firsts[0], problems


def alembic_problems(name: str, tree: merge.Tree) -> list[str]:
    """The Alembic history in template `name`, rendered. Core revisions sit right in
    backend/alembic/versions/ and are one chain, with no branch label. Each
    backend/alembic/versions/<f>/ holds feature f's: one chain with branch label f, whose
    first revision follows a core revision. Every id is four digits, 0001-0999, used once."""
    revisions: dict[str, Revision] = {}
    groups: dict[str, dict[str, Revision]] = {"": {}}  # "" is the core
    problems = []
    for rel, entry in sorted(tree.items()):
        if not rel.startswith(MIGRATIONS) or not rel.endswith(".py"):
            continue
        folders = rel.removeprefix(MIGRATIONS).split("/")[:-1]
        rev = revision(entry.data.decode("utf-8"), rel)
        if len(folders) > 1:
            problems.append(f"{rel}: revisions sit in versions/ (the core's) or versions/<feature>/")
            continue
        if not (re.fullmatch(r"\d{4}", rev.id) and 1 <= int(rev.id) <= 999):
            problems.append(f"{rel}: revision {rev.id!r} isn't four digits in 0001-0999")
        if rev.id in revisions:
            problems.append(f"{rel} and {revisions[rev.id].rel} are both revision {rev.id}")
        revisions[rev.id] = rev
        groups.setdefault(folders[0] if folders else "", {})[rev.id] = rev
    for rev in revisions.values():
        problems += [f"{rev.rel} follows {parent}, which no revision is" for parent in rev.parents if parent not in revisions]
    core = groups.pop("")
    for rev in core.values():
        if rev.labels:
            problems.append(f"{rev.rel}: a core revision has no branch label, this one has {', '.join(rev.labels)}")
        problems += [
            f"{rev.rel} follows {parent}, feature {revisions[parent].rel.split('/')[-2]}'s: a core revision follows a core one"
            for parent in rev.parents
            if parent in revisions and parent not in core
        ]
    problems += _chain(f"{name}'s core", core)[1]
    for feature, group in sorted(groups.items()):
        first, found = _chain(f"feature {feature}", group)
        problems += found
        problems += [
            f"{rev.rel}: only feature {feature}'s first revision has a branch label"
            for rev in group.values()
            if rev is not first and rev.labels
        ]
        if first is None:
            continue
        if first.labels != (feature,):
            labels = ", ".join(first.labels) or "none"
            problems.append(f"{first.rel}: feature {feature}'s first revision has branch label {labels}, not {feature}")
        if len(first.parents) != 1 or first.parents[0] not in core:
            follows = ", ".join(first.parents) or "no revision"
            problems.append(f"{first.rel}: feature {feature}'s first revision follows {follows}, not a core revision")
    return problems


# Python naming a feature's modules: an import, or a dotted name in a string (a mock's target).
FEATURE_MODULE = re.compile(r"\bapp\.features\.(\w+)")
# The module a TypeScript file imports, re-exports or mocks: `from "…"`, `import "…"`,
# `import("…")`, `vi.mock("…")`. `import.meta.glob(…)` reads every feature, none by name.
IMPORTED = re.compile(r"""(?:\bfrom|\bimport|\bmock)\s*\(?\s*["']([^"']+)["']""")


def feature_imports(tree: merge.Tree, features: Mapping[str, Feature]) -> list[str]:
    """Each file that imports a feature it isn't part of. The core reaches a feature only
    through the registries it fills (backend/app/core/discover.py, frontend/src/app/modules.ts)
    and no feature imports another, so a project without that feature still runs."""
    problems = []
    for rel, entry in sorted(tree.items()):
        if rel.endswith(".py"):
            named = {m[1] for m in FEATURE_MODULE.finditer(entry.data.decode("utf-8", "replace"))}
        elif rel.endswith((".ts", ".tsx")):
            specs = IMPORTED.findall(entry.data.decode("utf-8", "replace"))
            targets = [posixpath.normpath(posixpath.join(posixpath.dirname(rel), s)) for s in specs if s.startswith(".")]
            targets += [f"frontend/src/{s[2:]}" for s in specs if s.startswith("@/")]
            named = {f.name for f in features.values() for target in targets if f.owns(target)}
        else:
            continue
        own = {f.name for f in features.values() if f.owns(rel)}
        for name in sorted((named & features.keys()) - own):
            problems.append(
                f"{rel} imports feature {name}: reach it through the registries it fills"
                " (backend/app/core/discover.py, frontend/src/app/modules.ts), so a project"
                f" without {name} still runs (a pui component it needs too leaves {name}'s"
                " `paths` in the manifest)"
            )
    return problems


# A class a stylesheet styles: `.name` in a selector (comments dropped first).
STYLED = re.compile(r"\.([A-Za-z][\w-]*)")
CSS_COMMENT = re.compile(r"/\*.*?\*/", re.S)


def feature_styles(tree: merge.Tree, features: Mapping[str, Feature]) -> list[str]:
    """Each class a core stylesheet styles that only one feature's code uses. It belongs in
    that feature's own sheet (frontend/src/features/<f>/<f>.css, which its module.ts
    imports), so a project without the feature doesn't carry it."""
    def owner(rel: str) -> str | None:
        return next((f.name for f in features.values() if f.owns(rel)), None)

    # The words of each part's code (the core's under None), tests left out.
    words: dict[str | None, set[str]] = {}
    for rel, entry in tree.items():
        if rel.endswith((".ts", ".tsx")) and ".test." not in rel:
            words.setdefault(owner(rel), set()).update(re.findall(r"[\w-]+", entry.data.decode("utf-8", "replace")))
    problems = []
    for rel, entry in sorted(tree.items()):
        if not rel.endswith(".css") or owner(rel):
            continue
        text = CSS_COMMENT.sub("", entry.data.decode("utf-8", "replace"))
        styled = {name for selector in re.findall(r"([^{};]+)\{", text) for name in STYLED.findall(selector)}
        for name in sorted(styled):
            users = {part for part, found in words.items() if name in found}
            if len(users) == 1 and None not in users:
                (feature,) = users
                problems.append(f"{rel} styles .{name}, which only feature {feature} uses: move it to its own sheet")
    return problems
