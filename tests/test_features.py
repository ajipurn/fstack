"""A template's features: what its manifest lists, what a project gets with `fstack new`
(--with, or a checklist on a terminal), and how `fstack update` keeps them and adds one."""

import io
import json
import sys
import tomllib
from pathlib import Path

import pytest
import questionary
from helpers import TEMPLATE, commit, git, meta, new_project, template_commit

from fstack import cli
from fstack.output import FstackError
from fstack.template import MANIFEST, PYPROJECT, Feature, load_template

FEATURES = """
[features.notes]
title = "Notes"
about = "write things down"
paths = ["backend/app/features/notes", "frontend/src/features/notes"]
python = ["markdown"]
was = ["backend/app/notes.py"]

[features.chat]
title = "Chat"
about = "talk to a model"
paths = ["backend/app/features/chat", "backend/alembic/versions/chat"]
python = ["markdown", "httpx-sse"]
"""
REQUIREMENTS = ["fastapi>=0.1", "markdown>=3,<4", "markdown-it-py>=3", "httpx_sse>=0.4"]
PYPROJECT_TOML = (
    '[project]\nname = "fstack-starter-api"\ndependencies = [\n'
    + "".join(f'    "{r}",\n' for r in REQUIREMENTS)
    + ']\n\n[dependency-groups]\ndev = ["markdown>=3"]\n'
)
NOTES = {
    "backend/app/features/notes/__init__.py": "",
    "backend/app/features/notes/routes.py": 'TITLE = "Fstack Starter notes"\n',
    "frontend/src/features/notes/module.ts": "export default {};\n",
}
CHAT = {
    "backend/app/features/chat/__init__.py": "",
    "backend/app/features/chat/routes.py": "chat = True\n",
    "backend/alembic/versions/chat/0002_chat.py": "revision = '0002'\n",
}


@pytest.fixture
def featured(repo: Path) -> Path:
    """The throwaway fstack repo, its default template with features notes and chat."""
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES, PYPROJECT: PYPROJECT_TOML, **NOTES, **CHAT})
    return repo


def files(project: Path) -> set[str]:
    return set(git(project, "ls-files").split())


def changed_files(project: Path) -> list[str]:
    """What git status lists as changed or new in the project."""
    return sorted(line.split(maxsplit=1)[1] for line in git(project, "status", "--porcelain", "-uall").splitlines())


def requirements(project: Path) -> list[str]:
    return tomllib.loads((project / PYPROJECT).read_text(encoding="utf-8"))["project"]["dependencies"]


class Checklist:
    """questionary.checkbox for a test: records what it shows, answers `ticked`."""

    def __init__(self, ticked: list[str] | type[KeyboardInterrupt]):
        self.ticked = ticked
        self.shown: list[questionary.Choice] | None = None

    def __call__(self, message: str, choices: list[questionary.Choice], **kwargs: object) -> "Checklist":
        self.shown = choices
        return self

    def unsafe_ask(self) -> list[str]:
        if self.ticked is KeyboardInterrupt:
            raise KeyboardInterrupt
        return self.ticked


class _Stdin(io.StringIO):
    def __init__(self, tty: bool):
        super().__init__()
        self.tty = tty

    def isatty(self) -> bool:
        return self.tty


def terminal(monkeypatch, checklist: Checklist, stdin: bool = True, stdout: bool = True) -> None:
    monkeypatch.setattr(sys, "stdin", _Stdin(stdin))
    monkeypatch.setattr(sys.stdout, "isatty", lambda: stdout)
    monkeypatch.setattr(questionary, "checkbox", checklist)


# ── the manifest ─────────────────────────────────────────────────────────────────────


def test_the_manifest_lists_features_in_its_order(featured):
    template = load_template(featured / "templates", "default")
    assert template.features == {
        "notes": Feature(
            "notes",
            "Notes",
            "write things down",
            ("backend/app/features/notes", "frontend/src/features/notes"),
            ("markdown",),
            ("backend/app/notes.py",),
        ),
        "chat": Feature(
            "chat", "Chat", "talk to a model", ("backend/app/features/chat", "backend/alembic/versions/chat"), ("markdown", "httpx-sse")
        ),
    }
    assert list(template.features) == ["notes", "chat"]
    assert load_template(featured / "templates", "lite").features == {}


@pytest.mark.parametrize(
    ("features", "problem"),
    [
        ("features = 1\n", "a [features.<name>] table per feature"),
        ('[features.Notes]\ntitle = "N"\nabout = "a"\npaths = ["x"]\n', "feature name 'Notes' isn't a name"),
        ('[features.notes]\nabout = "a"\npaths = ["x"]\n', "features.notes.title must be one line of text"),
        ('[features.notes]\ntitle = "N"\nabout = "a\\nb"\npaths = ["x"]\n', "features.notes.about must be one line"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\n', "features.notes.paths None isn't a list of paths"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = []\n', "features.notes.paths lists none of its files"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x/"]\n', "isn't a list of paths in the template"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["/x"]\n', "isn't a list of paths in the template"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x/../y"]\n', "isn't a list of paths in the template"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x\\\\y"]\n', "isn't a list of paths in the template"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x"]\npython = [">=1"]\n', "isn't a list of requirement names"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x"]\nwas = "y"\n', "features.notes.was 'y' isn't a list"),
        ('[features.notes]\ntitle = "N"\nabout = "a"\npaths = ["x"]\npyhton = ["a"]\n', "unknown keys ['pyhton']"),
        ("[features]\nnotes = 1\n", "features.notes isn't a table"),
        (
            '[features.a]\ntitle = "A"\nabout = "a"\npaths = ["x"]\n[features.b]\ntitle = "B"\nabout = "b"\npaths = ["x/y"]\n',
            "features a and b both hold x",
        ),
    ],
)
def test_a_malformed_feature_is_named(repo, features, problem):
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + features})
    with pytest.raises(FstackError, match="fstack-template.toml is malformed") as raised:
        load_template(repo / "templates", "default")
    assert problem in str(raised.value)


# ── fstack new ───────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("picked", "dependencies"),
    [
        ((), ["fastapi>=0.1", "markdown-it-py>=3"]),  # by name: leaving out markdown keeps markdown-it-py
        (("notes",), ["fastapi>=0.1", "markdown>=3,<4", "markdown-it-py>=3"]),
        (("chat",), REQUIREMENTS),  # httpx-sse is httpx_sse
        (("notes", "chat"), REQUIREMENTS),
    ],
)
def test_new_makes_a_project_with_the_features_it_names(featured, tmp_path, capsys, picked, dependencies):
    project = new_project(tmp_path, "Demo App", *(arg for name in picked for arg in ("--with", name)))

    expected = (set(NOTES) if "notes" in picked else set()) | (set(CHAT) if "chat" in picked else set())
    assert {p for p in files(project) if "features" in p or "versions" in p} == expected
    assert requirements(project) == dependencies
    assert "markdown>=3" in (project / PYPROJECT).read_text(encoding="utf-8").split("[dependency-groups]")[1]
    assert meta(project)["features"] == sorted(picked)
    summary = f"features {', '.join(name for name in ('notes', 'chat') if name in picked)}" if picked else "no features"
    assert f"pm bun · {summary}\n" in capsys.readouterr().out


def test_new_refuses_a_feature_the_template_lacks(featured, tmp_path, capsys):
    dest = tmp_path / "demo"
    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install", "--with", "notes", "--with", "todo"]) == 1
    assert "--with: the default template has no feature 'todo' (it has: notes, chat)" in capsys.readouterr().err
    assert not dest.exists()

    assert cli.main(["new", "svc", "-t", "lite", "--dir", str(dest), "--no-install", "--with", "notes"]) == 1
    assert "the lite template has no feature 'notes' (it has: none)" in capsys.readouterr().err


@pytest.mark.parametrize("ticked", [[], ["chat"], ["notes", "chat"]])
def test_new_on_a_terminal_asks_which_features(featured, tmp_path, monkeypatch, ticked):
    checklist = Checklist(ticked)
    terminal(monkeypatch, checklist)

    project = new_project(tmp_path)

    assert [(c.title, c.value, c.checked) for c in checklist.shown] == [
        ("Notes — write things down", "notes", False),
        ("Chat — talk to a model", "chat", False),
    ]
    assert meta(project)["features"] == sorted(ticked)
    assert (project / "backend/app/features/chat/routes.py").exists() is ("chat" in ticked)
    assert (project / "backend/app/features/notes/routes.py").exists() is ("notes" in ticked)


@pytest.mark.parametrize(("stdin", "stdout"), [(False, False), (False, True), (True, False)])
def test_new_without_a_terminal_makes_the_core_alone_and_says_how_to_add_one(featured, tmp_path, monkeypatch, capsys, stdin, stdout):
    checklist = Checklist(["notes"])
    terminal(monkeypatch, checklist, stdin, stdout)

    project = new_project(tmp_path)

    assert checklist.shown is None
    assert meta(project)["features"] == []
    assert not (project / "backend/app/features").exists()
    out = capsys.readouterr().out
    assert "--with <feature> adds one (notes, chat)" in out and "fstack update" in out


def test_with_skips_the_checklist(featured, tmp_path, monkeypatch):
    checklist = Checklist(["chat"])
    terminal(monkeypatch, checklist)

    project = new_project(tmp_path, "Demo App", "--with", "notes")

    assert checklist.shown is None
    assert meta(project)["features"] == ["notes"]


def test_a_template_without_features_asks_nothing(repo, tmp_path, monkeypatch, capsys):
    checklist = Checklist(["notes"])
    terminal(monkeypatch, checklist)

    project = new_project(tmp_path)

    assert checklist.shown is None
    assert "features" not in meta(project)
    assert "--with" not in capsys.readouterr().out


def test_ctrl_c_at_the_checklist_writes_nothing(featured, tmp_path, monkeypatch, capsys):
    terminal(monkeypatch, Checklist(KeyboardInterrupt))
    dest = tmp_path / "demo"

    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install"]) == 130
    assert "cancelled: nothing was written" in capsys.readouterr().err
    assert not dest.exists()


# ── fstack update ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("from_head", [False, True])
def test_a_new_project_with_features_has_nothing_to_update(featured, tmp_path, capsys, from_head):
    """The base is the scaffold commit, or with --from rendered from fstack's history: with
    the project's features, either is what `fstack new` wrote."""
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    capsys.readouterr()

    assert cli.main(["update", str(project), *(["--from", "HEAD"] if from_head else [])]) == 0
    assert "nothing to update" in capsys.readouterr().out
    assert git(project, "status", "--porcelain") == ""


@pytest.mark.parametrize("second", [False, True])
def test_update_keeps_the_projects_features(featured, tmp_path, second):
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    if second:  # the base is no longer the scaffold commit but rendered from fstack's history
        template_commit(featured, {"README.md": "# Fstack Starter\n\nv2\n"})
        assert cli.main(["update", str(project)]) == 0
        commit(project, "chore: update from fstack")
    template_commit(
        featured,
        {
            "backend/app/features/notes/routes.py": 'TITLE = "Fstack Starter notes, v2"\n',
            "frontend/src/features/notes/list.ts": "export const list = [];\n",
            "backend/app/features/chat/routes.py": "chat = 2\n",
            "backend/app/features/chat/stream.py": "stream = True\n",
            "README.md": "# Fstack Starter\n\nv3\n",
        },
    )

    assert cli.main(["update", str(project)]) == 0

    changed = changed_files(project)
    assert changed == [".fstack.json", "README.md", "backend/app/features/notes/routes.py", "frontend/src/features/notes/list.ts"]
    assert (project / "backend/app/features/notes/routes.py").read_text(encoding="utf-8") == 'TITLE = "Demo App notes, v2"\n'
    assert not (project / "backend/app/features/chat").exists()
    assert requirements(project) == ["fastapi>=0.1", "markdown>=3,<4", "markdown-it-py>=3"]
    assert meta(project)["features"] == ["notes"]


def test_update_with_adds_a_feature(featured, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "chat"]) == 0

    out = capsys.readouterr().out
    for path in CHAT:
        assert f"added     {path}" in out
    changed = changed_files(project)
    assert changed == sorted([".fstack.json", PYPROJECT, *CHAT])
    assert requirements(project) == REQUIREMENTS
    assert meta(project)["features"] == ["chat", "notes"]
    assert "make setup" in out and "make migrate" in out  # its requirement, and its revision
    commit(project, "chore: add chat")

    assert cli.main(["update", str(project)]) == 0  # the next update keeps it
    assert "nothing to update" in capsys.readouterr().out


def test_update_with_a_feature_the_project_has_says_so(featured, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "notes"]) == 0

    out = capsys.readouterr().out
    assert "already in the project: notes" in out and "nothing to update" in out
    assert git(project, "status", "--porcelain") == ""


def test_update_with_dry_run_writes_nothing(featured, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "chat", "--dry-run"]) == 0
    assert "added     backend/app/features/chat/routes.py" in capsys.readouterr().out
    assert git(project, "status", "--porcelain") == ""
    assert meta(project)["features"] == ["notes"]


@pytest.mark.parametrize(
    ("args", "features", "message"),
    [
        (["--with", "todo"], ["notes"], "--with: the default template has no feature 'todo' (it has: notes, chat)"),
        ([], ["notes", "todo"], ".fstack.json: the default template has no feature 'todo' (it has: notes, chat)"),
        ([], "notes", "features 'notes' isn't a list of feature names"),
        ([], [1], "features [1] isn't a list of feature names"),
    ],
)
def test_update_refuses_a_feature_the_template_lacks(featured, tmp_path, capsys, args, features, message):
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {"features": features})})
    capsys.readouterr()

    assert cli.main(["update", str(project), *args]) == 1
    assert message in capsys.readouterr().err
    assert git(project, "status", "--porcelain") == ""


# ── projects from before the template had features ──────────────────────────────────


@pytest.mark.parametrize(
    ("had", "features"),
    [
        ({"backend/app/notes.py": "notes = True\n"}, ["notes"]),  # where notes lived before (`was`)
        ({"frontend/src/features/notes/module.ts": "export default {};\n"}, ["notes"]),  # under its paths
        ({}, []),
    ],
)
@pytest.mark.parametrize("from_rev", [False, True])
def test_a_project_from_before_features_keeps_the_ones_it_has(repo, tmp_path, capsys, had, features, from_rev):
    old = template_commit(repo, had) if had else git(repo, "rev-parse", "HEAD")
    project = new_project(tmp_path)
    assert "features" not in meta(project)
    moved = {path: None for path in had if path == "backend/app/notes.py"}  # into the feature's folder
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES, **NOTES, **CHAT, **moved})
    capsys.readouterr()

    # --from: the base is the old template rendered from fstack's history, not the scaffold commit
    assert cli.main(["update", str(project), *(["--from", old] if from_rev else [])]) == 0

    out = capsys.readouterr().out
    assert f".fstack.json lists no features: the project has {', '.join(features) or 'none of them'}" in out
    assert meta(project)["features"] == features
    assert (project / "backend/app/features/notes/routes.py").exists() is bool(features)
    assert not (project / "backend/app/features/chat").exists()
    assert not (project / "backend/app/notes.py").exists()


OLD_NOTES = {
    "backend/app/notes.py": "notes = True\n",
    "backend/app/notes_store.py": "".join(f"store_{i} = {i}\n" for i in range(8)),
    "frontend/src/features/notes/page.tsx": "export const page = 1;\n",
}


@pytest.fixture
def without_notes(repo: Path, tmp_path: Path) -> Path:
    """A project from before features that deleted its notes, which the template then made one."""
    template_commit(repo, OLD_NOTES)
    project = new_project(tmp_path)
    commit(project, "refactor: no notes", {path: None for path in OLD_NOTES})
    moved = {"backend/app/features/notes/store.py": OLD_NOTES["backend/app/notes_store.py"], "backend/app/notes_store.py": None}
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES, **NOTES, **CHAT, **moved, "backend/app/notes.py": None})
    return project


def test_a_project_from_before_features_stays_without_the_one_it_deleted(without_notes, capsys):
    capsys.readouterr()
    assert cli.main(["update", str(without_notes)]) == 0

    out = capsys.readouterr().out
    assert "the project has none of them" in out and "it deleted notes, and stays without" in out
    assert meta(without_notes)["features"] == []
    assert changed_files(without_notes) == [".fstack.json"]


@pytest.mark.parametrize("later", [False, True])
def test_a_deleted_feature_comes_back_whole(without_notes, later):
    if later:  # after an update that left it out, or in the first one
        assert cli.main(["update", str(without_notes)]) == 0
        commit(without_notes, "chore: update from fstack")
    assert cli.main(["update", str(without_notes), "--with", "notes"]) == 0
    assert meta(without_notes)["features"] == ["notes"]
    back = [*NOTES, "backend/app/features/notes/store.py", "frontend/src/features/notes/page.tsx"]
    assert changed_files(without_notes) == sorted([".fstack.json", *back])


def test_a_deleted_feature_comes_back_with_its_requirements(repo, tmp_path):
    template_commit(repo, {PYPROJECT: PYPROJECT_TOML, **OLD_NOTES})
    project = new_project(tmp_path)
    without = "".join(line for line in (project / PYPROJECT).read_text(encoding="utf-8").splitlines(True) if "markdown>=3,<4" not in line)
    commit(project, "refactor: no notes", dict.fromkeys(OLD_NOTES) | {PYPROJECT: without})
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES, **NOTES, "backend/app/notes.py": None})

    assert cli.main(["update", str(project), "--with", "notes"]) == 0
    assert "markdown>=3,<4" in requirements(project)


def test_edits_follow_a_file_that_moved_into_a_feature_being_added(featured, tmp_path):
    talk = "".join(f"talk_{i} = {i}\n" for i in range(12))
    template_commit(featured, {"backend/app/talk.py": talk})
    project = new_project(tmp_path)
    commit(project, "work", {"backend/app/talk.py": talk.replace("talk_3 = 3", "talk_3 = 'mine'")})
    template_commit(featured, {"backend/app/talk.py": None, "backend/app/features/chat/talk.py": talk + "talk_12 = 12\n"})

    assert cli.main(["update", str(project), "--with", "chat"]) == 0
    assert not (project / "backend/app/talk.py").exists()
    moved = (project / "backend/app/features/chat/talk.py").read_text(encoding="utf-8")
    assert "talk_3 = 'mine'" in moved and "talk_12 = 12" in moved


def test_a_listed_feature_whose_code_is_gone_gets_only_its_revisions(featured, tmp_path, capsys):
    """Not even files in a folder it didn't have yet. Its revisions stay, and the next ones
    come in: the project's databases ran them."""
    template_commit(featured, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES.replace('"backend/app/features/chat"', '"backend/app/features/chat", "frontend/src/chat-ui"')})
    project = new_project(tmp_path, "Demo App", "--with", "chat")
    git(project, "rm", "-rq", "backend/app/features/chat")
    commit(project, "refactor: no chat")
    template_commit(featured, {"backend/app/features/chat/routes.py": "chat = 2\n", "backend/app/features/chat/new.py": "new = 1\n", "frontend/src/chat-ui/a.tsx": "export {};\n"})
    template_commit(featured, {"backend/alembic/versions/chat/0003_chat.py": "revision = '0003'\n"})

    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    assert "the project deleted chat: only new revisions of it come in" in capsys.readouterr().out
    assert changed_files(project) == [".fstack.json", "backend/alembic/versions/chat/0003_chat.py"]
    commit(project, "chore: update from fstack")

    assert cli.main(["update", str(project), "--with", "chat"]) == 0
    assert {"backend/app/features/chat/new.py", "backend/app/features/chat/routes.py", "frontend/src/chat-ui/a.tsx"} <= set(changed_files(project))


def test_update_with_adds_to_the_features_a_project_from_before_features_has(repo, tmp_path, capsys):
    template_commit(repo, {"backend/app/notes.py": "notes = True\n"})
    project = new_project(tmp_path)
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + FEATURES, **NOTES, **CHAT, "backend/app/notes.py": None})
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "chat", "--with", "notes"]) == 0

    out = capsys.readouterr().out
    assert "lists no features: the project has notes" in out and "already in the project: notes" in out
    assert meta(project)["features"] == ["chat", "notes"]
    assert all((project / path).exists() for path in [*NOTES, *CHAT])
