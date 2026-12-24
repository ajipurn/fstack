"""A template's parts: what its manifest lists, the project `fstack new` makes with one of
them (--only, or a list on a terminal) or with all, and how `fstack update` keeps a project's
parts and adds the one it lacks."""

import json
import re
from pathlib import Path

import pytest
import questionary
from helpers import TEMPLATE, commit, git, meta, new_project, rendered, template_commit
from test_features import Checklist, changed_files, files, terminal

from fstack import cli
from fstack.output import FstackError
from fstack.template import LAUNCH, MANIFEST, load_template

PARTED = """description = "API and dashboard"
answers = ["api_port", "web_port"]
install = [{ dir = "backend", run = "uv sync" }, { dir = "frontend", run = "{pm} install" }]

[parts.backend]
title = "Backend"
about = "the API alone"
paths = ["backend"]
next = [["make seed", "the database"], ["make dev", "api :{api_port}"]]
alone = "no dashboard: {name} answers one on :{web_port}"
launch = ["api"]

[parts.frontend]
title = "Frontend"
about = "the dashboard alone"
paths = ["frontend"]
answers = ["accent", "pm"]
next = [["make dev", "web :{web_port}"]]
launch = ["web"]

[features.notes]
title = "Notes"
about = "write things down"
paths = ["backend/app/features/notes", "frontend/src/features/notes"]
"""
README = """# Fstack Starter

<!-- fstack:with backend frontend -->
Both, on :8710 and :5710.
<!-- fstack:end -->
<!-- fstack:only backend -->
The API, on :8710.
<!-- fstack:end -->
<!-- fstack:only frontend -->
The dashboard, on :5710.
<!-- fstack:end -->

```bash
# fstack:with backend
make seed
# fstack:end
make dev
```
"""
LAUNCHES = {
    "version": "0.0.1",
    "configurations": [{"name": "api", "port": 8710}, {"name": "web", "port": 5710}, {"name": "docs", "port": 9000}],
}
ENV = "APP_DATABASE_URL=mysql+pymysql://root:@127.0.0.1:3306/x\nAPP_ACCESS_KEY=\nAPP_ENCRYPTION_KEY=\n"
NOTES = {
    "backend/app/features/notes/routes.py": "notes = True\n",
    "frontend/src/features/notes/module.ts": "export default {};\n",
}


@pytest.fixture
def parted(repo: Path) -> Path:
    """The throwaway fstack repo, its default template with parts backend and frontend, and
    feature notes in both."""
    changed = {MANIFEST: PARTED, "README.md": README, LAUNCH: json.dumps(LAUNCHES), "backend/.env.example": ENV, ".gitignore": ".env\n"}
    template_commit(repo, changed | NOTES)
    return repo


def picks(monkeypatch, answer: int | type[KeyboardInterrupt], ticked: list[str] | None = None) -> tuple[list[str], Checklist]:
    """A terminal where the choice at index `answer` is picked from the list of parts, then
    `ticked` in the features' checklist: what the list shows (once asked), and the checklist."""
    shown: list[str] = []

    class Select:
        def __init__(self, message: str, choices: list[questionary.Choice]):
            shown.extend(choice.title for choice in choices)
            self.choices = choices

        def unsafe_ask(self) -> object:
            if answer is KeyboardInterrupt:
                raise KeyboardInterrupt
            return self.choices[answer].value

    checklist = Checklist(ticked or [])
    terminal(monkeypatch, checklist)
    monkeypatch.setattr(questionary, "select", Select)
    return shown, checklist


def readme(project: Path) -> str:
    return (project / "README.md").read_text(encoding="utf-8")


BOTH = rendered("# Fstack Starter\n\nBoth, on :8710 and :5710.\n\n```bash\nmake seed\nmake dev\n```\n")
BACKEND = rendered("# Fstack Starter\n\nThe API, on :8710.\n\n```bash\nmake seed\nmake dev\n```\n")
FRONTEND = rendered("# Fstack Starter\n\nThe dashboard, on :5710.\n\n```bash\nmake dev\n```\n")


# ── the manifest ─────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("parts", "asks", "install", "steps"),
    [
        (
            None,
            ("api_port", "web_port", "accent", "pm"),
            ("backend", "frontend"),
            (("make seed", "the database"), ("make dev", "api :{api_port} + web :{web_port}")),
        ),
        ({"backend"}, ("api_port", "web_port"), ("backend",), (("make seed", "the database"), ("make dev", "api :{api_port}"))),
        ({"frontend"}, ("api_port", "web_port", "accent", "pm"), ("frontend",), (("make dev", "web :{web_port}"),)),
    ],
)
def test_a_template_asks_installs_and_does_next_what_its_parts_need(parted, parts, asks, install, steps):
    template = load_template(parted / "templates", "default", parts)
    assert template.asks == asks
    assert tuple(where for where, _ in template.install) == install
    assert template.next == steps
    assert list(template.parts) == ["backend", "frontend"]  # what a project could have


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        (('paths = ["frontend"]', 'paths = ["frontend", "backend/web"]'), "parts backend and frontend both hold backend"),
        (('paths = ["frontend"]', "paths = []"), "parts.frontend.paths lists none of its files"),
        (('launch = ["web"]', 'lanch = ["web"]'), r"parts.frontend has unknown keys \['lanch'\]"),
        (('answers = ["accent", "pm"]', 'answers = ["color"]'), r"unknown answers \['color'\]"),
        (("[features.notes]", "[features.backend]"), "backend is both a part and a feature"),
    ],
)
def test_a_malformed_part_is_named(repo, change, problem):
    template_commit(repo, {MANIFEST: PARTED.replace(*change)})
    with pytest.raises(FstackError, match=problem):
        load_template(repo / "templates", "default")


@pytest.mark.parametrize(
    ("text", "problem"),
    [
        ("# fstack:with backend\nx\n", "has no fstack:end"),
        ("x\n# fstack:end\n", "README.md:2"),
        ("# fstack:with backend\n# fstack:only frontend\n# fstack:end\n", "README.md:2"),
        ("# fstack:with bakend\n# fstack:end\n", "README.md:1"),
        ("# fstack:with\n# fstack:end\n", "README.md:1"),
        ("# fstack:without backend\n# fstack:end\n", "README.md:1"),
    ],
)
def test_a_block_that_no_project_could_get_right_is_refused(parted, tmp_path, capsys, text, problem):
    template_commit(parted, {"README.md": text})
    assert cli.main(["new", "Demo App", "--dir", str(tmp_path / "demo"), "--no-install"]) == 1
    assert problem in capsys.readouterr().err
    assert not (tmp_path / "demo").exists()


# ── fstack new ───────────────────────────────────────────────────────────────────────


def test_new_makes_the_whole_project_without_a_terminal(parted, tmp_path, capsys):
    project = new_project(tmp_path)

    assert {"backend/app/config.py", "frontend/src/run.tsx"} <= files(project)
    assert readme(project) == BOTH
    assert (project / LAUNCH).read_text(encoding="utf-8") == rendered(json.dumps(LAUNCHES))
    assert meta(project)["parts"] == ["backend", "frontend"]
    out = capsys.readouterr().out
    assert "default · backend + frontend · api :8100" in out
    assert "make dev   # api :8100 + web :5200" in out
    assert "no dashboard" not in out


def test_new_with_only_the_backend(parted, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--only", "backend", "--with", "notes")

    assert not (project / "frontend").exists()
    assert "backend/app/features/notes/routes.py" in files(project)
    assert readme(project) == BACKEND
    assert [c["name"] for c in json.loads((project / LAUNCH).read_text(encoding="utf-8"))["configurations"]] == ["api", "docs"]
    assert "APP_ACCESS_KEY=\n" not in (project / "backend/.env").read_text(encoding="utf-8")
    listed = meta(project)
    assert listed["parts"] == ["backend"] and listed["features"] == ["notes"]
    assert listed["web_port"] == 5200 and not {"accent", "pm", "pm_version"} & listed.keys()
    out = capsys.readouterr().out
    assert "a project with only its backend doesn't use --accent: ignored" in out
    assert "make dev   # api :8100\n" in out
    assert "no dashboard: demo-app answers one on :5200" in out


def test_new_with_only_the_frontend(parted, tmp_path, capsys, monkeypatch):
    monkeypatch.delenv("DB_ROOT_PASSWORD")
    monkeypatch.setattr("fstack.new.root_password", lambda: pytest.fail("asked for MySQL's password"))

    project = new_project(tmp_path, "Demo App", "--only", "frontend", "--with", "notes", "--database-url", "mysql://x")

    assert not (project / "backend").exists()
    assert "frontend/src/features/notes/module.ts" in files(project)
    assert readme(project) == FRONTEND
    listed = meta(project)
    assert listed["parts"] == ["frontend"] and listed["accent"] == "#ffbe25" and listed["pm"] == "bun"
    out = capsys.readouterr().out
    assert "a project with only its frontend has no backend/.env: --database-url ignored" in out
    assert "make dev  # web :5200\n" in out and "make seed" not in out


def test_new_installs_only_the_parts_it_has(parted, tmp_path, monkeypatch):
    ran = []
    monkeypatch.setattr("fstack.new.find", lambda tool: tool)
    monkeypatch.setattr("fstack.new.run", lambda cmd, cwd, label: ran.append((cwd.name, cmd)))
    args = ["new", "Demo App", "--no-git", "--dir"]
    assert cli.main([*args, str(tmp_path / "a"), "--only", "backend"]) == 0
    assert cli.main([*args, str(tmp_path / "b"), "--only", "frontend"]) == 0
    assert ran == [("backend", ["uv", "sync"]), ("frontend", ["bun", "install"])]


def test_new_refuses_a_part_the_template_lacks(parted, tmp_path, capsys):
    dest = tmp_path / "demo"
    assert cli.main(["new", "Demo App", "--dir", str(dest), "--only", "mobile"]) == 1
    assert "--only: the default template has no part 'mobile' (it has: backend, frontend)" in capsys.readouterr().err
    assert cli.main(["new", "Demo App", "-t", "lite", "--dir", str(dest), "--only", "backend"]) == 1
    assert "the lite template has no part 'backend' (it has: none)" in capsys.readouterr().err
    assert not dest.exists()


@pytest.mark.parametrize(("answer", "parts"), [(0, ["backend", "frontend"]), (1, ["backend"]), (2, ["frontend"])])
def test_new_on_a_terminal_asks_which_part_then_which_features(parted, tmp_path, monkeypatch, answer, parts):
    shown, checklist = picks(monkeypatch, answer, ["notes"])

    project = new_project(tmp_path)

    assert shown == [
        "Fullstack — backend and frontend in one project",
        "Backend — the API alone",
        "Frontend — the dashboard alone",
    ]
    assert [choice.value for choice in checklist.shown] == ["notes"]
    assert meta(project)["parts"] == parts and meta(project)["features"] == ["notes"]


def test_only_skips_the_list_and_still_asks_for_features(parted, tmp_path, monkeypatch):
    shown, checklist = picks(monkeypatch, 0, ["notes"])
    project = new_project(tmp_path, "Demo App", "--only", "backend")
    assert shown == [] and checklist.shown is not None
    assert meta(project)["parts"] == ["backend"] and meta(project)["features"] == ["notes"]


def test_with_alone_asks_nothing_and_makes_the_whole_project(parted, tmp_path, monkeypatch):
    shown, checklist = picks(monkeypatch, 1)
    project = new_project(tmp_path, "Demo App", "--with", "notes")
    assert shown == [] and checklist.shown is None
    assert meta(project)["parts"] == ["backend", "frontend"]


def test_ctrl_c_at_the_list_writes_nothing(parted, tmp_path, monkeypatch, capsys):
    _, checklist = picks(monkeypatch, KeyboardInterrupt)
    dest = tmp_path / "demo"
    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install"]) == 130
    assert "cancelled: nothing was written" in capsys.readouterr().err
    assert checklist.shown is None and not dest.exists()


# ── fstack update ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("from_head", [False, True])
@pytest.mark.parametrize("part", ["backend", "frontend"])
def test_a_new_project_with_one_part_has_nothing_to_update(parted, tmp_path, capsys, part, from_head):
    project = new_project(tmp_path, "Demo App", "--only", part, "--with", "notes")
    capsys.readouterr()
    assert cli.main(["update", str(project), *(["--from", "HEAD"] if from_head else [])]) == 0
    assert "nothing to update" in capsys.readouterr().out
    assert git(project, "status", "--porcelain") == ""


def test_update_brings_only_what_the_projects_part_gained(parted, tmp_path):
    project = new_project(tmp_path, "Demo App", "--only", "backend")
    for version in ("2", "3"):  # the second base is rendered from fstack's history
        template_commit(
            parted,
            {
                "backend/app/old.py": f"old = {version}\n",
                "frontend/src/run.tsx": f"export const run = {version};\n",
                f"frontend/src/new{version}.tsx": "export {};\n",
                "README.md": README.replace("The API, on", f"The API v{version}, on").replace("The dashboard", f"The dashboard v{version}"),
            },
        )
        assert cli.main(["update", str(project)]) == 0
        assert changed_files(project) == [".fstack.json", "README.md", "backend/app/old.py"]
        assert readme(project) == BACKEND.replace("The API", f"The API v{version}")
        assert meta(project)["parts"] == ["backend"]
        commit(project, "chore: update from fstack")


def test_update_with_adds_the_frontend(parted, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--only", "backend", "--with", "notes")
    commit(project, "mine", {"backend/app/config.py": "mine = True\n"})
    env = (project / "backend/.env").read_text(encoding="utf-8")
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "frontend"]) == 0

    assert "frontend/src/features/notes/module.ts" in changed_files(project)  # the features it has, on both sides
    assert readme(project) == BOTH
    assert (project / LAUNCH).read_text(encoding="utf-8") == rendered(json.dumps(LAUNCHES))
    assert (project / "backend/app/config.py").read_text(encoding="utf-8") == "mine = True\n"
    assert (project / "backend/.env").read_text(encoding="utf-8") == env
    listed = meta(project)
    assert listed["parts"] == ["backend", "frontend"]
    assert listed["accent"] == "#2f3037" and listed["pm"] == "bun" and listed["pm_version"] == "1.2.3"
    out = capsys.readouterr().out
    assert "make setup" in out and "backend/.env created" not in out
    assert re.search(r"make dev +# api :8100 \+ web :5200\n", out) and "make seed" not in out  # what it runs now
    commit(project, "feat: a dashboard")

    assert cli.main(["update", str(project), "--with", "frontend"]) == 0
    out = capsys.readouterr().out
    assert "already in the project: frontend" in out and "nothing to update" in out


def test_update_that_adds_the_frontend_still_says_to_migrate(parted, tmp_path, capsys):
    """The backend that was there may gain a revision in the same update."""
    project = new_project(tmp_path, "Demo App", "--only", "backend")
    template_commit(parted, {"backend/alembic/versions/0002_next.py": "revision = '0002'\n"})
    capsys.readouterr()
    assert cli.main(["update", str(project), "--with", "frontend"]) == 0
    assert "make migrate" in capsys.readouterr().out


def test_update_with_adds_the_backend_and_its_env(parted, tmp_path, capsys):
    template_commit(parted, {"backend/alembic/versions/0001_first.py": "revision = '0001'\n"})
    project = new_project(tmp_path, "Demo App", "--only", "frontend")
    capsys.readouterr()

    assert cli.main(["update", str(project), "--with", "backend", "--dry-run"]) == 0
    assert not (project / "backend").exists()
    capsys.readouterr()
    assert cli.main(["update", str(project), "--with", "backend"]) == 0

    env = (project / "backend/.env").read_text(encoding="utf-8")
    assert "root:pw@127.0.0.1:3306/demo_app\n" in env and "APP_ACCESS_KEY=\n" not in env
    assert not any(path.endswith("/.env") for path in changed_files(project))
    assert meta(project)["parts"] == ["backend", "frontend"]
    out = capsys.readouterr().out
    assert "backend/.env created with fresh secrets" in out
    assert "make seed" in out and "make migrate" not in out  # seed makes the database, and migrates


def test_update_with_a_name_the_template_lacks_lists_parts_and_features(parted, tmp_path, capsys):
    project = new_project(tmp_path, "Demo App", "--only", "backend")
    assert cli.main(["update", str(project), "--with", "frotend"]) == 1
    assert "no part or feature 'frotend' (it has: backend, frontend, notes)" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("parts", "message"),
    [
        (["mobile"], ".fstack.json: the default template has no part 'mobile' (it has: backend, frontend)"),
        ([], "parts [] isn't a list of part names"),
        ("backend", "parts 'backend' isn't a list of part names"),
    ],
)
def test_update_refuses_parts_the_template_lacks(parted, tmp_path, capsys, parts, message):
    project = new_project(tmp_path)
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {"parts": parts})})
    assert cli.main(["update", str(project)]) == 1
    assert message in capsys.readouterr().err


@pytest.mark.parametrize("from_rev", [False, True])
def test_a_project_from_before_parts_has_them_all(repo, tmp_path, from_rev):
    old = git(repo, "rev-parse", "HEAD")
    project = new_project(tmp_path)
    assert "parts" not in meta(project)
    changed = {MANIFEST: PARTED, "README.md": README, "frontend/src/run.tsx": "export const run = 2;\n"}
    template_commit(repo, changed | NOTES)

    assert cli.main(["update", str(project), *(["--from", old] if from_rev else [])]) == 0

    assert changed_files(project) == [".fstack.json", "README.md", "frontend/src/run.tsx"]
    assert readme(project) == BOTH
    assert meta(project)["parts"] == ["backend", "frontend"]


def test_a_project_from_before_parts_stays_without_the_one_it_deleted(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    git(project, "rm", "-rq", "frontend")
    git(project, "commit", "-qm", "refactor: the API alone")
    template_commit(repo, {MANIFEST: PARTED, "README.md": README, "frontend/src/new.tsx": "export {};\n"} | NOTES)
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    assert "frontend isn't here: the project stays without it" in capsys.readouterr().out
    assert not (project / "frontend").exists()
    assert readme(project) == BACKEND
    assert meta(project)["parts"] == ["backend"]
    commit(project, "chore: update from fstack")

    assert cli.main(["update", str(project), "--with", "frontend"]) == 0
    assert {"frontend/src/new.tsx", "frontend/src/run.tsx"} <= set(changed_files(project))
    assert readme(project) == BOTH


def test_a_deleted_part_can_come_back_in_the_first_update(repo, tmp_path):
    project = new_project(tmp_path)
    git(project, "rm", "-rq", "frontend")
    git(project, "commit", "-qm", "refactor: the API alone")
    template_commit(repo, {MANIFEST: PARTED, "README.md": README} | NOTES)
    assert cli.main(["update", str(project), "--with", "frontend"]) == 0
    assert "frontend/src/run.tsx" in changed_files(project)
    assert meta(project)["parts"] == ["backend", "frontend"]


@pytest.mark.parametrize("back", [False, True])
@pytest.mark.parametrize("edited", [False, True])
def test_a_file_kept_from_a_deleted_part_stays(repo, tmp_path, capsys, back, edited):
    manifest = PARTED.replace('paths = ["frontend"]', 'paths = ["frontend", "web.yaml"]')
    template_commit(repo, {"web.yaml": "web: 1\n"})
    project = new_project(tmp_path)
    git(project, "rm", "-rq", "frontend")
    commit(project, "refactor: the API alone", {"web.yaml": "web: mine\n"} if edited else None)
    template_commit(repo, {MANIFEST: manifest, "README.md": README} | NOTES)
    capsys.readouterr()

    assert cli.main(["update", str(project), *(["--with", "frontend"] if back else [])]) == int(back and edited)
    said = [line for line in capsys.readouterr().out.splitlines() if "web.yaml" in line]
    assert (project / "web.yaml").exists()
    assert ["conflict" in line for line in said] == ([True] if back and edited else [])


def test_a_new_file_is_not_taken_for_a_move_from_a_deleted_part(repo, tmp_path):
    words = "".join(f"word {i}\n" for i in range(20))
    template_commit(repo, {"frontend/words.txt": words})
    project = new_project(tmp_path)
    git(project, "rm", "-rq", "frontend")
    commit(project, "refactor: the API alone")
    template_commit(repo, {MANIFEST: PARTED, "README.md": README, "frontend/words.txt": None, "backend/words.txt": words} | NOTES)

    assert cli.main(["update", str(project)]) == 0
    assert (project / "backend/words.txt").read_text(encoding="utf-8") == words


def test_a_template_without_parts_asks_for_none(repo, tmp_path, monkeypatch):
    shown, _ = picks(monkeypatch, 1)
    project = new_project(tmp_path)
    assert shown == []
    assert "parts" not in meta(project)
    assert readme(project) == rendered(TEMPLATE["README.md"])
