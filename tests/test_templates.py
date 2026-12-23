"""The templates fstack ships: each one loads and renders without leftover tokens."""

import functools
import json
import os
import re
import subprocess
import tomllib
from pathlib import Path

import pytest
import template_rules as rules

from fstack import merge
from fstack.answers import Answers, Names
from fstack.source import installed_source
from fstack.template import (
    DEFAULT_TEMPLATE,
    LAUNCH,
    MANIFEST,
    PYPROJECT,
    Template,
    as_text,
    load_template,
    template_names,
    templates_root,
)
from fstack.update import MIGRATIONS

ROOT = templates_root()
NAMES = template_names(ROOT)
# The templates whose projects have an Alembic history.
ALEMBIC = [n for n in NAMES if (ROOT / n / MIGRATIONS).is_dir()]
# A template answer → the starter token it replaces.
TOKENS = {"api_port": "8710", "web_port": "5710", "accent": "#2f3037"}
# The `make` targets every template's Makefile has.
STANDARD_TASKS = {"help", "setup", "db-up", "db-down", "migrate", "dev", "check"}


@functools.cache
def _render(name: str, features: frozenset[str] | None = None, parts: frozenset[str] | None = None) -> tuple[Template, merge.Tree]:
    """Template `name` and a project made from it with `features` and `parts` (default: every
    one), the way `fstack new` renders it."""
    template = load_template(ROOT, name, parts)
    names = Names("demo-app", "demo_app", "Demo App")
    pm = "bun" if "pm" in template.asks else None
    chosen = frozenset(template.features) if features is None else features
    answers = Answers(names, 8123, 5123, "#ffbe25", pm, pm and "1.2.3", chosen, parts)
    return template, installed_source().render(template, answers.with_defaults(template.asks))


def test_ships_the_default_template():
    assert DEFAULT_TEMPLATE in NAMES


# Each template whole, and with each of its parts alone.
SHAPES = [(n, parts) for n in NAMES for parts in (None, *(frozenset({p}) for p in load_template(ROOT, n).parts))]
each_shape = pytest.mark.parametrize(
    ("name", "parts"), SHAPES, ids=lambda value: value if isinstance(value, str) else "+".join(value or ["whole"])
)


@each_shape
def test_template_renders_without_leftover_tokens(name, parts):
    template, tree = _render(name, parts=parts)
    assert template.description
    assert MANIFEST not in tree
    for where, _ in template.install:
        assert where == "." or any(path.startswith(f"{where}/") for path in tree), (
            f"{name} installs in {where}/, which it lacks"
        )
    for rel, entry in tree.items():
        text = as_text(rel, entry.data)
        if text is None:
            continue
        for leftover in ("fstack-starter", "fstack_starter", "Fstack Starter"):
            assert leftover not in text, f"{name}: {leftover!r} left in {rel}"
        for key, token in TOKENS.items():
            if key in template.asks:
                assert token not in text, f"{name}: {token} left in {rel}"
        assert not re.search(r"fstack:(with|only|end)\b", text), f"{name}: a part's block marker left in {rel}"


# What a project from the default template has besides its parts' own files.
SHARED = {
    ".claude/launch.json", ".gitattributes", ".github/workflows/check.yml", ".gitignore",
    "AGENTS.md", "CLAUDE.md", "Makefile", "README.md", "tasks.py",
}  # fmt: skip


@pytest.mark.parametrize(("part", "other"), [("backend", "frontend"), ("frontend", "backend")])
def test_a_project_with_one_part_has_nothing_of_the_other(part, other):
    """The files of the default template's part and the shared ones, whose code and settings
    don't name the folder that isn't there. A new file outside both parts goes in SHARED, once
    what each project needs of it is settled."""
    whole = _render(DEFAULT_TEMPLATE)[1]
    template, tree = _render(DEFAULT_TEMPLATE, parts=frozenset({part}))

    assert {rel for rel in whole if not any(p.owns(rel) for p in template.parts.values())} == SHARED
    assert tree.keys() == SHARED | {rel for rel in whole if template.parts[part].owns(rel)}
    workflow = tree[".github/workflows/check.yml"].data.decode("utf-8")
    assert f"cd {part} " in workflow and other not in workflow
    assert ("mysql" in workflow) is (part == "backend") and ("setup-bun" in workflow) is (part == "frontend")
    assert tree["README.md"].data.decode("utf-8").count("\nuv run tasks.py dev ") == 1  # how to run it, once
    launches = json.loads(tree[LAUNCH].data)["configurations"]
    assert [c["runtimeArgs"][-1] for c in launches] == [{"backend": "api", "frontend": "web"}[part]]


def _makefile(name: str) -> str:
    return _render(name)[1]["Makefile"].data.decode("utf-8")


@pytest.mark.parametrize("name", NAMES)
def test_template_makefile_has_the_standard_tasks(name):
    makefile = _makefile(name)
    targets = set(re.findall(r"^([a-z][a-z-]*):", makefile, re.MULTILINE))
    for listed in re.findall(r"^TASKS := (.*)$", makefile, re.MULTILINE):
        targets.update(listed.split())
    assert STANDARD_TASKS <= targets, f"{name}'s Makefile lacks {sorted(STANDARD_TASKS - targets)}"


def test_the_default_templates_features_plug_in_on_both_sides():
    """A feature plugs in as backend/app/features/<f>/ (backend/app/core/discover.py) and
    frontend/src/features/<f>/module.ts (frontend/src/app/modules.ts). The default template
    has every feature fstack offers, each on both sides: Agents, Audio, Evals, Flows, and Members
    and roles (rbac)."""
    _, tree = _render(DEFAULT_TEMPLATE)
    backend = {m[1] for rel in tree if (m := re.fullmatch(r"backend/app/features/([^_/][^/]*)/__init__\.py", rel))}
    frontend = {m[1] for rel in tree if (m := re.fullmatch(r"frontend/src/features/([^/]+)/module\.ts", rel))}
    assert "backend/app/features/__init__.py" in tree
    assert backend == frontend == {"agents", "audio", "evals", "flows", "rbac"}


@pytest.mark.parametrize("name", NAMES)
def test_every_feature_folder_is_a_feature_the_manifest_lists(name):
    """A project can leave out only what the manifest lists: each backend/app/features/<f>/ is
    a package (discover.py skips a folder without __init__.py) that a listed feature holds,
    and each listed path is in the template."""
    template, tree = _render(name)
    folders = {m[1] for rel in tree if (m := re.match(r"backend/app/features/([^_/][^/]*)/", rel))}
    for folder in sorted(folders):
        assert f"backend/app/features/{folder}/__init__.py" in tree, f"{name}: {folder} has no __init__.py"
        rel = f"backend/app/features/{folder}/__init__.py"
        assert any(f.owns(rel) for f in template.features.values()), f"{name}: no feature in {MANIFEST} holds {folder}"
    for feature in template.features.values():
        for path in feature.paths:
            assert any(rel == path or rel.startswith(f"{path}/") for rel in tree), f"{name}: {feature.name}'s {path} isn't there"


@pytest.mark.parametrize("name", NAMES)
def test_no_file_imports_a_feature_it_isnt_part_of(name):
    template, tree = _render(name)
    assert rules.feature_imports(tree, template.features) == []


def test_an_import_of_a_feature_from_outside_it_is_named():
    template, _ = _render(DEFAULT_TEMPLATE)
    files = {
        # Each of these reaches a feature from outside it.
        "backend/app/services/prompts.py": "from app.features.agents import service\n",
        "backend/tests/test_usage.py": 'monkeypatch.setattr("app.features.audio.service.speak", fake)\n',
        "backend/app/features/audio/routes.py": "from app.features.rbac.permissions import RbacPermission\n",
        "frontend/src/app/AppShell.tsx": 'import { useAgents } from "../features/agents/hooks";\n',
        "frontend/src/app/router.tsx": 'const Members = lazy(() => import("../features/rbac/MembersPage"));\n',
        "frontend/src/app/Root.test.tsx": 'vi.mock("../features/audio/hooks");\n',
        "frontend/src/ui/Stat.tsx": 'import { Progress } from "@/components/pui/progress/progress";\n',
        # These don't: a feature's own modules, every feature by a glob, a fake feature.
        "backend/app/features/agents/handlers.py": "from app.features.agents import service\n",
        "frontend/src/features/audio/module.ts": 'import { useRecordings } from "./hooks";\n',
        "frontend/src/features/audio/Upload.tsx": 'import { Progress } from "@/components/pui/progress/progress";\n',
        "frontend/src/app/modules.ts": 'const found = import.meta.glob("../features/*/module.ts", { eager: true });\n',
        "backend/tests/test_discover.py": 'plug("app.features.demo.routes")\n',
    }
    tree = {rel: merge.Entry(text.encode("utf-8"), False) for rel, text in files.items()}
    named = [problem.split(" ", 1)[0] for problem in rules.feature_imports(tree, template.features)]
    assert named == [
        "backend/app/features/audio/routes.py",
        "backend/app/services/prompts.py",
        "backend/tests/test_usage.py",
        "frontend/src/app/AppShell.tsx",
        "frontend/src/app/Root.test.tsx",
        "frontend/src/app/router.tsx",
        "frontend/src/ui/Stat.tsx",
    ]


@pytest.mark.parametrize("name", NAMES)
def test_the_core_styles_no_class_only_a_feature_uses(name):
    template, tree = _render(name)
    assert rules.feature_styles(tree, template.features) == []


def test_a_class_only_a_feature_uses_styled_in_the_core_is_named():
    template, _ = _render(DEFAULT_TEMPLATE)
    files = {
        "frontend/src/styles/layout.css": (
            "/* .commented { gap: 0; } */\n"
            ".only-audio { gap: 1rem; }\n"
            ".shared, .unused { gap: 0; }\n"
            "@container content (min-width: 56rem) { .only-agents > .only-audio { order: 0; } }\n"
        ),
        "frontend/src/features/audio/AudioPage.tsx": '<div className="only-audio shared commented" />\n',
        "frontend/src/features/agents/SessionPage.tsx": '<div className="only-agents" />\n',
        "frontend/src/features/agents/agents.css": ".only-agents { gap: 0; }\n",
        "frontend/src/app/AppShell.tsx": '<div className="shared" />\n',
        "frontend/src/app/AppShell.test.tsx": '<div className="unused" />\n',
    }
    tree = {rel: merge.Entry(text.encode("utf-8"), False) for rel, text in files.items()}
    named = [problem.split(" styles ", 1)[1].split(",")[0] for problem in rules.feature_styles(tree, template.features)]
    assert named == [".only-agents", ".only-audio"]


def _requirements(tree: merge.Tree) -> list[str]:
    return tomllib.loads(tree[PYPROJECT].data.decode("utf-8"))["project"]["dependencies"]


def _subsets(name: str) -> list[frozenset[str]]:
    """No feature, each one alone, and every one."""
    features = list(load_template(ROOT, name).features)
    return [frozenset(), *(frozenset({f}) for f in features), frozenset(features)]


@pytest.mark.parametrize(
    ("name", "features"),
    [(n, s) for n in NAMES for s in _subsets(n)],
    ids=lambda value: value if isinstance(value, str) else "+".join(sorted(value)) or "core",
)
def test_a_project_has_the_features_it_picks_and_no_other(name, features):
    """Each picked feature's files, none of another's, the same core, and backend/pyproject.toml
    without the requirements only the features left out need."""
    template, whole = _render(name)
    _, tree = _render(name, features)

    def held(rel: str) -> str | None:
        return next((f.name for f in template.features.values() if f.owns(rel)), None)

    assert {rel for rel in tree if held(rel) is None} == {rel for rel in whole if held(rel) is None}
    assert {rel for rel in tree if held(rel) is not None} == {rel for rel in whole if held(rel) in features}
    if PYPROJECT in whole:
        needed = {r for f in template.features.values() if f.name in features for r in f.python}
        dropped = {r for f in template.features.values() for r in f.python} - needed
        expected = [line for line in _requirements(whole) if re.match(r"[A-Za-z0-9._-]+", line)[0] not in dropped]
        assert _requirements(tree) == expected
        assert len(expected) == len(_requirements(whole)) - len(dropped), f"{name}: a feature's requirement isn't listed"
    if name in ALEMBIC:
        assert rules.alembic_problems(name, tree) == []


@pytest.mark.parametrize("name", NAMES)
def test_manifest_keys_are_known(name):
    assert rules.manifest_problems(ROOT, name) == []


@pytest.mark.parametrize("name", ALEMBIC)
def test_alembic_history_follows_the_rules(name):
    assert rules.alembic_problems(name, _render(name)[1]) == []


def _history(revisions: dict[str, tuple[str, str | None, str | None]]) -> merge.Tree:
    """A rendered tree with these revisions: {path in versions/: (id, down_revision, branch_labels)}."""
    return {
        f"{MIGRATIONS}{path}": merge.Entry(f"revision = {rev!r}\ndown_revision = {down!r}\nbranch_labels = {label!r}\n".encode())
        for path, (rev, down, label) in revisions.items()
    }


# The core's chain, and two features on branches of their own that follow core revisions.
FEATURES = {
    "0013_schema.py": ("0013", None, None),
    "0014_roles.py": ("0014", "0013", None),
    "0017_next.py": ("0017", "0014", None),
    "audio/0015_audio.py": ("0015", "0014", "audio"),
    "audio/0018_more.py": ("0018", "0015", None),
    "agents/0016_agents.py": ("0016", "0013", "agents"),
}


def test_a_history_with_feature_branches_follows_the_rules():
    assert rules.alembic_problems(DEFAULT_TEMPLATE, _history(FEATURES)) == []


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        ({"0017_next.py": ("0017", "0015", None)}, "0017_next.py follows 0015, feature audio's"),
        ({"0019_fork.py": ("0019", "0014", None)}, "0017_next.py and backend/alembic/versions/0019_fork.py both follow 0014"),
        ({"0019_root.py": ("0019", None, None)}, "core has 2 first revisions"),
        ({"0019_join.py": ("0019", ("0017", "0018"), None)}, "0019_join.py follows 0017, 0018: demo's core holds no merge"),
        ({"0017_next.py": ("0017", "0014", "next")}, "0017_next.py: a core revision has no branch label"),
        ({"audio/0015_audio.py": ("0015", "0014", None)}, "first revision has branch label none, not audio"),
        ({"audio/0015_audio.py": ("0015", "0014", "sound")}, "first revision has branch label sound, not audio"),
        ({"audio/0018_more.py": ("0018", "0015", "audio")}, "0018_more.py: only feature audio's first revision has a branch label"),
        ({"audio/0015_audio.py": ("0015", "0016", "audio")}, "feature audio's first revision follows 0016, not a core revision"),
        ({"audio/0015_audio.py": ("0015", None, "audio")}, "feature audio's first revision follows no revision"),
        ({"audio/0018_more.py": ("0018", "0013", None)}, "feature audio has 2 first revisions"),
        ({"audio/0018_more.py": ("0018", "0099", None)}, "0018_more.py follows 0099, which no revision is"),
        ({"audio/0019_again.py": ("0017", "0018", None)}, "are both revision 0017"),
        ({"0019_hex.py": ("a1b2c3d4e5f6", "0017", None)}, "revision 'a1b2c3d4e5f6' isn't four digits in 0001-0999"),
        ({"0000_zero.py": ("0000", "0017", None)}, "revision '0000' isn't four digits in 0001-0999"),
        ({"audio/old/0019_deep.py": ("0019", "0018", None)}, "revisions sit in versions/ (the core's) or versions/<feature>/"),
        ({"0019_a.py": ("0019", "0020", None), "0020_b.py": ("0020", "0019", None)}, "core is one chain from backend/alembic/versions/0013_schema.py, and a cycle beside it"),
    ],
)
def test_a_history_that_breaks_a_rule_is_named(change, problem):
    problems = rules.alembic_problems("demo", _history(FEATURES | change))
    assert any(problem in found for found in problems), problems


# ── client names: the repository is public ───────────────────────────────────────────

# This repository is public, so the client and product names and the client frameworks' codes
# that must never appear in it aren't written here either: they come from a file kept outside
# it ($FSTACK_CLIENT_TERMS, else ~/.config/fstack/client-terms.txt), and the checks that need
# it are skipped where it is missing. One rule per line, `#` starts a comment:
#   word <w>      the whole word, in any case
#   prefix <w>    a word that starts with it, in any case
#   numbered <w>  the whole word, in any case, with a number or without (w5, w-5, w 5)
#   exact <W>     the whole word, in this case only
#   code <C>      a framework's code: the whole word as written, with a key action's number or not
#   short <C>     a code too short to look for alone: only as a key action code (C-1, KA-C_1)
#                 or a quoted string ("C")
CLIENT_TERMS_FILE = Path(os.environ.get("FSTACK_CLIENT_TERMS") or Path.home() / ".config/fstack/client-terms.txt")
NAME_RULES = {
    "word": r"(?i:\b{w}\b)",
    "prefix": r"(?i:\b{w})",
    "numbered": r"(?i:\b{w}(?:[-_ ]?\d+)?\b)",
    "exact": r"\b{w}\b",
}
CODE_RULES = {
    "code": r"\b{w}(?:[-_]?\d+)?\b",
    "short": r"\b{w}[-_]\d+\b|[\"']{w}[\"']",
}
# Rules that only test what the rules mean, with made-up words.
SAMPLE_RULES = "word acme\nprefix zork  # a comment\nnumbered quux\nexact BLIP\ncode QZX\nshort QJ\n"


def client_pattern(text: str, kinds: dict[str, str]) -> re.Pattern[str] | None:
    """One pattern for the rules in `text` whose kind is in `kinds` (None when there are none)."""
    alternatives = []
    for number, raw in enumerate(text.splitlines(), start=1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        kind, _, word = line.partition(" ")
        word = word.strip()
        if kind not in NAME_RULES | CODE_RULES or not re.fullmatch(r"[A-Za-z]+", word):
            raise ValueError(f"client terms line {number}: expected '<kind> <letters>', got {raw!r}")
        if kind in kinds:
            alternatives.append(kinds[kind].format(w=re.escape(word)))
    return re.compile("|".join(alternatives)) if alternatives else None


def _client_terms() -> str:
    if not CLIENT_TERMS_FILE.is_file():
        pytest.skip(f"no {CLIENT_TERMS_FILE}: the client terms stay outside this public repository")
    return CLIENT_TERMS_FILE.read_text(encoding="utf-8")


def _found(pattern: re.Pattern[str] | None, text: str) -> list[str]:
    return [m.group(0) for m in pattern.finditer(text)] if pattern else []


def test_client_term_rules_mean_what_they_say():
    every = client_pattern(SAMPLE_RULES, NAME_RULES | CODE_RULES)
    assert _found(every, "acmes, unzork, a blip, Blip, QZXY, QJ, BytesIO, PLAN-1, 'OK'") == []
    assert _found(every, 'Acme, Zorkmarket, quux-5, QUUX, BLIP, QZX-2, KA-QJ-1, "QJ"') == [
        "Acme", "Zork", "quux-5", "QUUX", "BLIP", "QZX-2", "QJ-1", '"QJ"',
    ]
    assert _found(client_pattern(SAMPLE_RULES, NAME_RULES), "QZX-2, KA-QJ-1, Acme") == ["Acme"]
    assert client_pattern("# nothing but a comment\n", NAME_RULES) is None
    with pytest.raises(ValueError, match="line 1"):
        client_pattern("spelled acme\n", NAME_RULES)


def test_the_repository_names_no_client():
    """No tracked file names a client or its product (the repository is public)."""
    pattern = client_pattern(_client_terms(), NAME_RULES)
    repo = Path(__file__).resolve().parent.parent
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=repo, capture_output=True, check=False)
    if listed.returncode != 0:
        pytest.skip("not a git checkout")
    found = []
    for rel in listed.stdout.decode().split("\0"):
        path = repo / rel
        if not rel or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:  # not text
            continue
        found += [f"{rel}:{n}: {hit}" for n, line in enumerate(text.splitlines(), start=1) for hit in _found(pattern, line)]
    assert found == []


# ── the development MySQL: never a well-known root password ─────────────────────────────

COMPOSE_PASSWORD = re.compile(r'MYSQL_ROOT_PASSWORD: "\$\{DB_ROOT_PASSWORD:\?[^"$}]+\}"')


@pytest.mark.parametrize("name", NAMES)
def test_compose_mysql_requires_a_root_password(name):
    """Compose takes root's password from DB_ROOT_PASSWORD and refuses to start without one:
    no default, no literal, none in the healthcheck; the port only on 127.0.0.1."""
    text = _render(name)[1]["compose.yaml"].data.decode("utf-8")
    (setting,) = [line.strip() for line in text.splitlines() if "MYSQL_ROOT_PASSWORD" in line]
    assert COMPOSE_PASSWORD.fullmatch(setting), f"{name}: {setting}"
    assert "MYSQL_ALLOW_EMPTY_PASSWORD" not in text
    assert re.findall(r"\$\{?[A-Za-z_]+", text) == ["${DB_ROOT_PASSWORD"], f"{name}: another variable or default"
    (healthcheck,) = re.findall(r"^\s+test: (.*)$", text, re.MULTILINE)
    test = json.loads(healthcheck)
    assert test[:3] == ["CMD", "mysqladmin", "ping"], healthcheck
    assert not any(arg.startswith(("-p", "--password")) or arg == "root" for arg in test), healthcheck
    (ports,) = re.findall(r"^\s+ports:\n((?:[ \t]+- .*\n)+)", text, re.MULTILINE)
    published = [item.strip().removeprefix("- ").strip("\"'") for item in ports.splitlines()]
    assert published and all(port.startswith("127.0.0.1:") for port in published), published
