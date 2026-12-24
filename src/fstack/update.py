"""`fstack update`: merge what the template gained since into a project."""

from __future__ import annotations

import argparse
import ast
import fnmatch
import re
import subprocess
import tempfile
from collections.abc import Collection, Iterable
from dataclasses import replace
from pathlib import Path

from fstack import __version__, merge
from fstack.answers import META, SLUG, Answers, infer_answers, json_object, parse_answers, read_meta, write_meta
from fstack.new import ENV_EXAMPLE, env_password, say_env, write_env
from fstack.output import FstackError, ok, shown, step, styled, warn
from fstack.source import (
    REV,
    Source,
    check_not_older,
    checkout_template,
    extract,
    fstack_repo,
    git_list,
    git_output,
    installed_source,
)
from fstack.template import (
    DEFAULT_TEMPLATE,
    Feature,
    Part,
    Template,
    drop_requirements,
    known_choices,
    known_features,
    known_parts,
    read_entry,
    render_tree,
    snapshot,
)
from fstack.tools import find, program

SCAFFOLD_SUBJECT = re.compile(r"^chore: scaffold (\S+) from fstack (\S+)$")
DEPENDENCY_FILES = {"backend/pyproject.toml", "frontend/package.json"}
# The default template's `merge heads`, which orders a new database the way existing ones ran.
MERGE_HEADS = "backend/app/cli/merge_heads.py"
MIGRATIONS = "backend/alembic/versions/"
REPORT = {
    "added": ("32", "✓"),
    "updated": ("32", "✓"),
    "merged": ("32", "✓"),
    "renamed": ("32", "✓"),
    "removed": ("32", "✓"),
    "conflict": ("31", "✗"),
    "skipped": ("33", "!"),
    "kept": ("33", "!"),
}


def scaffold_commit(root: Path) -> tuple[str, str] | None:
    """The first commit `fstack new` made: (sha, fstack version)."""
    for sha in git_output(root, "rev-list", "--max-parents=0", "HEAD").split():
        if match := SCAFFOLD_SUBJECT.match(git_output(root, "log", "-1", "--format=%s", sha)):
            return sha, match.group(2)
    return None


def project_template(meta: dict[str, object] | None) -> str:
    """The template a project was made from (before there were several: the default)."""
    name = DEFAULT_TEMPLATE if meta is None else meta.get("template", DEFAULT_TEMPLATE)
    if not isinstance(name, str) or not SLUG.fullmatch(name):
        raise FstackError(f"{META}: template {name!r} isn't a template name")
    return name


def parts_in(root: Path, template: Template) -> frozenset[str]:
    """The parts whose folders the project at `root` has files in: for one made before the
    template had parts, whose team may have deleted one. Every part when that finds none."""
    tracked = git_list(root, "ls-files", "-z")
    found = {name for name, part in template.parts.items() if any(rel.startswith(f"{path}/") for path in part.paths for rel in tracked)}
    return frozenset(found or template.parts)


def deleted_features(features: Iterable[Feature], base: merge.Tree, tracked: Collection[str]) -> list[Feature]:
    """The `features` that the template a project last got has code of, and the project none.
    Revisions don't count: the project's databases ran them, so they stay when the rest goes."""
    code = [rel for rel in base if not rel.startswith(MIGRATIONS)]
    kept = [rel for rel in code if rel in tracked]
    return [feature for feature in features if feature.found_in(code) and not feature.found_in(kept)]


def resolve_base(
    root: Path, source: Source, template: Template, meta: dict[str, object] | None, from_rev: str | None, tmp: Path
) -> tuple[merge.Tree, Answers, str]:
    """The template as the project last got it, the project's answers, and a label for it.
    A project whose .fstack.json lists no features (made before fstack had them) has the ones
    that the template it last got has files of, where each lives or lived before, but those it
    deleted. One that lists no parts has the ones whose folders it still has, and the template
    it last got counts without the others."""
    scaffold = scaffold_commit(root)
    scaffold_dir = tmp / "scaffold"
    if scaffold and not extract(root, scaffold[0], scaffold_dir):
        raise FstackError(f"couldn't read the scaffold commit {scaffold[0][:7]} (git archive failed)")

    if meta is not None:
        answers = parse_answers(meta, META)
        rev = from_rev or meta.get("commit")
        if not rev:
            raise FstackError(f"{META} has no commit: pass --from <the fstack rev this project was made from>")
        if not isinstance(rev, str) or not REV.fullmatch(rev):
            raise FstackError(f"{META}: commit {rev!r} isn't a git revision")
        made_from = str(meta.get("fstack", "?"))
    elif scaffold or from_rev:
        answers = infer_answers(scaffold_dir if scaffold else root)
        rev, made_from = from_rev, scaffold[1] if scaffold else "?"
        a, n = answers, answers.names
        step(f"no {META} yet: {shown(n.slug)} · “{shown(n.title)}” · api :{a.api_port} · web :{a.web_port} · {a.accent} · {a.pm}")
    else:
        raise FstackError(f"no {META} and no `chore: scaffold … from fstack …` commit: pass --from <fstack rev>")
    answers = answers.with_defaults(template.asks)  # what the template asks since it was made
    deleted: list[Part] = []  # the parts that a project from before parts did away with
    if answers.parts is not None:
        known_parts(template, answers.parts, META)
    elif template.parts:
        answers = replace(answers, parts=parts_in(root, template))
        deleted = [part for name, part in template.parts.items() if name not in answers.parts]
    listed = meta is not None and "features" in meta
    if listed:
        known_features(template, answers.features, META)
    else:  # rendered as the project got it, whole: a template from before features drops none
        answers = replace(answers, features=frozenset(template.features))

    # The scaffold commit is exactly what the project got, rendered by the fstack that made
    # it: use it until the project's first update.
    scaffold_meta = None
    if scaffold:
        in_scaffold = subprocess.run([program("git"), "show", f"{scaffold[0]}:{META}"], cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace")
        scaffold_meta = json_object(in_scaffold.stdout, f"{META} in the scaffold commit") if in_scaffold.returncode == 0 else None
    use_scaffold = bool(scaffold) and not from_rev and (meta is None or (scaffold_meta or {}).get("commit") == rev)

    gitdir = None
    if rev and (source.repo is not None or not use_scaffold):
        gitdir = fstack_repo(source, rev, *filter(None, [source.commit]))
        if source.commit:
            check_not_older(gitdir, rev, source.commit)
        else:
            warn("can't tell which fstack commit is installed, so not checking it's newer than the project's")
    elif rev:
        warn("can't check that the installed fstack is newer than this project's template")
    if meta and meta.get("dirty") and not use_scaffold:
        warn("the last update used uncommitted template changes: they may show up again, or linger if discarded")

    if use_scaffold:
        assert scaffold is not None
        base, label = snapshot(scaffold_dir), f"fstack {made_from} (scaffold {scaffold[0][:7]})"
    else:
        assert gitdir is not None and rev
        label = f"fstack {rev}" if from_rev else f"fstack {made_from}{_short(rev)}"
        base = render_tree(checkout_template(gitdir, rev, template.name, tmp / "old"), answers)
    if not listed and template.features:
        got = [feature for feature in template.features.values() if feature.found_in(base)]
        gone = deleted_features(got, base, set(git_list(root, "ls-files", "-z")))
        found = [feature for feature in got if feature not in gone]
        answers = replace(answers, features=frozenset(feature.name for feature in found))
        step(f"{META} lists no features: the project has {', '.join(f.name for f in found) or 'none of them'}")
        if gone:
            step(f"it deleted {', '.join(f.name for f in gone)}, and stays without: `--with <feature>` brings one back")
            drop_requirements(base, gone, found)  # one that the project still lists is its own now
    if deleted:
        base = {rel: entry for rel, entry in base.items() if not any(part.owns(rel) for part in deleted)}
        step(f"{META} lists no parts, and {', '.join(part.name for part in deleted)} isn't here: the project stays without it")
    return base, answers, label


def _short(rev: str | None) -> str:
    return f" ({rev[:7]})" if rev else ""


def _tracked_entry(root: Path, rel: str, tracked: set[str]) -> merge.Entry:
    """The project's file at tracked path `rel`. A cloned repo's symlink may point anywhere:
    follow one only to a file git tracks in the project, or an update could copy what it
    points to (outside the project, in .git, an ignored .env) into a project file."""
    try:
        real = merge.resolve(root, rel)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc
    target = real.relative_to(root.resolve()).as_posix()
    if target not in tracked:
        raise FstackError(f"{shown(rel)} leads to {shown(target)}, which git doesn't track: refusing to follow it")
    return read_entry(real)


def broken_history(revisions: dict[str, bytes]) -> set[str]:
    """What keeps Alembic from reading these revision files as one history: an id that two of
    them have, a revision that one needs and none is."""
    ids: dict[str, list[str]] = {}
    labels: set[str] = set()
    needs: list[tuple[str, str]] = []
    for path, data in sorted(revisions.items()):
        try:
            body = ast.parse(data).body
        except (SyntaxError, ValueError):  # the project's to fix: Alembic says so too
            continue
        for node in body:
            targets = node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(node, ast.AnnAssign) else []
            names = {target.id for target in targets if isinstance(target, ast.Name)}
            if not names or node.value is None:
                continue
            values = [v.value for v in ast.walk(node.value) if isinstance(v, ast.Constant) and isinstance(v.value, str)]
            if "revision" in names:
                for value in values:
                    ids.setdefault(value, []).append(path)
            elif "branch_labels" in names:
                labels.update(values)
            elif names & {"down_revision", "depends_on"}:
                needs += [(path, value) for value in values]
    twice = {f"{' and '.join(paths)} are both revision {rev}" for rev, paths in ids.items() if len(paths) > 1}
    return twice | {f"{path} needs revision {rev}, which isn't here" for path, rev in needs if rev not in ids.keys() | labels}


def _history_problems(root: Path, changes: list[merge.Change]) -> list[str]:
    """What `changes` break in the project's Alembic history, revisions git doesn't track yet
    included."""
    before = {}
    for path in (root / MIGRATIONS).rglob("*.py"):
        rel = path.relative_to(root).as_posix()
        try:
            before[rel] = merge.resolve(root, rel).read_bytes()
        except (RuntimeError, OSError):  # leads outside the project, say: not for us to read
            continue
    after = dict(before)
    for change in changes:
        if change.kind == "removed" or change.data is not None:
            was = after.pop(change.old or change.path, b"")
            if change.data is not None and change.path.startswith(MIGRATIONS) and change.path.endswith(".py"):
                # Python can't read one with conflict markers: take the project's side of it.
                after[change.path] = was if change.kind == "conflict" else change.data
    return sorted(broken_history(after) - broken_history(before))


def cmd_update(args: argparse.Namespace) -> int:
    root = Path(args.path).expanduser().resolve()
    add = args.features or ()
    return update(root, dry_run=args.dry_run, from_rev=args.from_rev, allow_dirty=args.allow_dirty, add=add)


def update(
    root: Path, *, dry_run: bool = False, from_rev: str | None = None, allow_dirty: bool = False, add: Collection[str] = ()
) -> int:
    """Merge what the template gained into the project at `root`, and the features and parts
    that `add` names."""
    if not find("git"):
        raise FstackError("git is required")
    if not root.is_dir():
        raise FstackError(f"{root} doesn't exist")
    if Path(git_output(root, "rev-parse", "--show-toplevel")).resolve() != root:
        raise FstackError(f"{root} isn't the root of a git repository")
    if from_rev is not None and not REV.fullmatch(from_rev):
        raise FstackError(f"--from {from_rev!r} isn't a git revision")
    if not dry_run and git_output(root, "status", "--porcelain"):
        raise FstackError("commit or stash your changes first, so the update lands as one diff you can review")
    meta = read_meta(root)
    source = installed_source()
    template = source.template(project_template(meta))
    added = known_choices(template, add, "--with")
    dirty = template.name in source.dirty
    if dirty and not (allow_dirty or dry_run):
        raise FstackError(
            f"fstack's {template.name} template has uncommitted changes, which the next update couldn't rebuild: "
            "commit them first (or pass --allow-dirty)"
        )

    with tempfile.TemporaryDirectory(prefix="fstack-update-") as tmp:
        base, answers, base_label = resolve_base(root, source, template, meta, from_rev, Path(tmp))
    base_label = shown(base_label)  # a version from .fstack.json or the scaffold commit: printed, and in conflict markers
    tracked = set(git_list(root, "ls-files", "-z"))
    # A feature whose folders the project deleted stays listed, for its revisions' sake.
    deleted = deleted_features((template.features[name] for name in sorted(answers.features)), base, tracked)
    had = answers.features - {feature.name for feature in deleted} | (answers.parts or frozenset())
    if already := [name for name in (*template.parts, *template.features) if name in added & had]:
        step(f"already in the project: {', '.join(already)}")
    if template.parts:
        answers = replace(answers, parts=(answers.parts or frozenset()) | added & template.parts.keys())
    answers = replace(answers, features=answers.features | added & template.features.keys())
    new = source.render(template, answers)
    # What is added comes in whole, even when the base had it: the project may have deleted it since.
    starting = [choice for name, choice in (template.parts | template.features).items() if name in added - had]
    wanted = {rel for rel in new if any(choice.owns(rel) for choice in starting)}
    drop_requirements(
        base, [f for f in starting if isinstance(f, Feature)], [f for name, f in template.features.items() if name in had]
    )
    if away := [feature for feature in deleted if feature not in starting]:
        step(f"the project deleted {', '.join(feature.name for feature in away)}: only new revisions of it come in")
        base, new = (
            {rel: e for rel, e in tree.items() if rel.startswith(MIGRATIONS) or not any(f.owns(rel) for f in away)}
            for tree in (base, new)
        )
    new_label = f"fstack {__version__}{_short(source.commit)}"
    present = {p for p in base.keys() | new.keys() if (root / p).is_file()}
    ours = {p: _tracked_entry(root, p, tracked) for p in present & tracked}
    try:
        labels, untracked = ("project", base_label, new_label), present - tracked
        changes = merge.plan(base, new, ours, labels, untracked, tracked, wanted)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc

    # The title and the paths (the scaffold commit's too) come from the project: printed with
    # control characters escaped.
    print(f"\n  {styled('1', shown(answers.names.title))}  {styled('2', f'{template.name} · {base_label} → {new_label}')}\n")
    for change in changes:
        color, mark = REPORT[change.kind]
        path = shown(f"{change.old} → {change.path}" if change.old else change.path)
        note = shown(change.note or (f"{change.conflicts} conflict(s)" if change.conflicts else ""))
        print(f"{styled(color, mark)} {change.kind:<9} {path}  {styled('2', note)}".rstrip())
    conflicted = [c for c in changes if c.kind == "conflict"]
    attention = [c for c in changes if c.kind in {"skipped", "kept"}]
    if not changes:
        ok("nothing to update")
    broken = _history_problems(root, changes)
    for problem in broken:
        warn(f"this breaks the history of your migrations: {shown(problem)}")
    if dry_run:
        print(f"\n  {styled('2', 'Dry run: nothing written.')}\n")
        return 1 if conflicted or broken else 0

    started = [part for name, part in template.parts.items() if name in added - had]
    new_backend = ENV_EXAMPLE in new and any(part.owns(ENV_EXAMPLE) for part in started)
    password, password_source = env_password(root) if new_backend else ("", "")
    try:
        merge.apply(changes, root)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc
    template = source.template(template.name, answers.parts)  # as the project's parts use it, from here
    write_meta(root, answers, template, source.commit, dirty)
    if new_backend and write_env(root, None, answers.names, password):
        say_env(password_source)
    if source.commit is None:
        warn("can't tell which fstack commit this is: the next `fstack update` will need --from <rev>")
    if attention:
        warn(f"{len(attention)} file(s) marked ! were left as they are: check the project doesn't need the template's version")

    touched = {c.path for c in changes if c.data is not None}
    # A new revision may come in as a file the template moved: 0.12.0's 0011 became 0014.
    added_migrations = [c.path for c in changes if c.kind in {"added", "renamed"} and c.path.startswith(MIGRATIONS)]
    own_migrations = [p for p in (root / MIGRATIONS).glob("*.py") if f"{MIGRATIONS}{p.name}" not in new]
    # One command per line, no `cd … &&`: Windows PowerShell 5 has no `&&`.
    task = "uv run tasks.py" if (root / "tasks.py").is_file() else "make"
    hints = []
    if conflicted:
        hints.append(("git diff --check", "# lists leftover conflict markers (✗): fix them by hand"))
    # A template's `update` hints replace the built-in one.
    if not template.update and touched & DEPENDENCY_FILES:
        hints.append((f"{task} setup", "# dependencies changed: refresh the lockfiles"))
    for patterns, command, comment in template.update:  # the template says what to run
        if any(fnmatch.fnmatchcase(path, pattern) for path in touched for pattern in patterns):
            hints.append((command, f"# {comment}" if comment else ""))
    if added_migrations and own_migrations:
        if (root / MERGE_HEADS).is_file():  # the template's helper: the project's revisions run first
            hints.append(("uv run --directory backend python -m app.cli.merge_heads", "# your revisions + the template's: one head again"))
        else:
            hints.append(("uv run --directory backend alembic heads", "# more than one? `alembic merge heads -m fstack`"))
    if added_migrations and not new_backend:  # whose own steps make its database
        hints.append((f"{task} migrate", "# new migrations from the template"))
    hints.append(("git diff", "# review"))
    hints.append(("git add -A", ""))
    hints.append((f'git commit -m "chore: update from fstack {__version__}"', ""))
    fields, starts = answers.fields(), {cmd for part in started for cmd, _ in part.next}
    hints += [(cmd.format_map(fields), f"# {comment.format_map(fields)}") for cmd, comment in template.next if cmd in starts]
    width = max(len(cmd) for cmd, comment in hints if comment)
    print("\n  Next:")
    for cmd, comment in hints:
        print(f"    {cmd:<{width}}  {styled('2', comment)}".rstrip())
    print()
    return 1 if conflicted or broken else 0
