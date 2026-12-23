"""templates/default/tasks.py: db-up leaves a MySQL that already listens alone, and creates
one with root's password from DB_ROOT_PASSWORD or backend/.env, never a well-known one.
migrate runs every Alembic head, and revision joins them first. A project with only its
backend or its frontend has only the tasks that work there."""

import importlib.util
import shutil
import socket
from pathlib import Path

import pytest

from fstack.answers import Names
from fstack.new import write_env

TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "default"
TASKS = TEMPLATE / "tasks.py"


def _load(path: Path):
    spec = importlib.util.spec_from_file_location("default_tasks", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def tasks():
    return _load(TASKS)


@pytest.fixture
def docker(tasks, monkeypatch, tmp_path):
    """db-up and db-down with Docker, nothing on DB_PORT, backend/ in tmp_path: the commands
    they run, with the environment they add."""
    (tmp_path / "backend").mkdir()
    monkeypatch.delenv("DB_ROOT_PASSWORD", raising=False)
    monkeypatch.setattr(tasks, "BACKEND", tmp_path / "backend")
    monkeypatch.setattr(tasks, "DB_PORT", _free_port())
    monkeypatch.setattr(tasks, "db_runtime", lambda: "docker")
    ran = []
    monkeypatch.setattr(tasks, "sh", lambda *cmd, env=None, **_: ran.append((cmd, env)))
    return ran


def _free_port() -> str:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return str(probe.getsockname()[1])  # free once closed


def _write_env(tasks, text: str) -> None:
    (tasks.BACKEND / ".env").write_text(text, encoding="utf-8")


def test_db_up_uses_a_mysql_that_already_listens(tasks, monkeypatch, capsys):
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        monkeypatch.setattr(tasks, "DB_PORT", str(server.getsockname()[1]))
        monkeypatch.setattr(tasks, "db_runtime", lambda: pytest.fail("db-up started a runtime"))
        tasks.db_up([])
    assert "already listens" in capsys.readouterr().out


def test_db_up_starts_mysql_when_nothing_listens(tasks, docker, monkeypatch):
    monkeypatch.setenv("DB_ROOT_PASSWORD", "pw")
    tasks.db_up([])
    assert docker == [(("docker", "compose", "up", "-d", "--wait", "mysql"), {"DB_ROOT_PASSWORD": "pw"})]


def test_db_up_gives_compose_the_password_from_backend_env(tasks, docker):
    _write_env(tasks, "APP_DATABASE_URL=mysql+pymysql://root:p%40ss%3Aw%2Fd@127.0.0.1:3306/demo\n")
    tasks.db_up([])
    tasks.db_down([])
    assert docker == [
        (("docker", "compose", "up", "-d", "--wait", "mysql"), {"DB_ROOT_PASSWORD": "p@ss:w/d"}),
        (("docker", "compose", "down"), {"DB_ROOT_PASSWORD": "p@ss:w/d"}),
    ]


def test_db_up_uses_the_password_fstack_new_wrote(tasks, docker):
    """The template's own .env.example, as `fstack new` fills it in."""
    project = tasks.BACKEND.parent
    shutil.copy(TEMPLATE / "backend" / ".env.example", project / "backend" / ".env.example")
    password = "p@ss 'q\"$x`y:/%"
    assert write_env(project, None, Names("demo-app", "demo_app", "Demo App"), password)
    tasks.db_up([])
    assert docker == [(("docker", "compose", "up", "-d", "--wait", "mysql"), {"DB_ROOT_PASSWORD": password})]


def test_root_password_prefers_the_environment(tasks, docker, monkeypatch):
    _write_env(tasks, "APP_DATABASE_URL=mysql://root:from-file@h/x\n")
    monkeypatch.setenv("DB_ROOT_PASSWORD", "from-env")
    assert tasks.root_password() == "from-env"
    monkeypatch.setenv("DB_ROOT_PASSWORD", "")  # the Makefile exports it empty when unset
    assert tasks.root_password() == "from-file"


@pytest.mark.parametrize(
    "env",
    [
        None,  # no backend/.env
        "APP_ACCESS_KEY=x\n",
        "APP_DATABASE_URL=mysql+pymysql://root:@127.0.0.1:3306/demo\n",
        "APP_DATABASE_URL=mysql+pymysql://root@127.0.0.1:3306/demo\n",
        "APP_DATABASE_URL=mysql+pymysql://app:secret@127.0.0.1:3306/demo\n",
        "APP_DATABASE_URL=mysql+pymysql://root:pw@[::1/demo\n",
        (TEMPLATE / "backend" / ".env.example").read_text(encoding="utf-8"),  # copied by hand
    ],
)
def test_db_up_and_down_stop_without_a_root_password(tasks, docker, env):
    if env is not None:
        _write_env(tasks, env)
    for run in (tasks.db_up, tasks.db_down):
        with pytest.raises(SystemExit, match="export DB_ROOT_PASSWORD"):
            run([])
    assert docker == []


@pytest.fixture
def apple(tasks, monkeypatch, tmp_path):
    """_container_up with no container yet: the `container` commands it runs, with the
    environment they add."""
    monkeypatch.delenv("DB_ROOT_PASSWORD", raising=False)
    monkeypatch.setattr(tasks, "BACKEND", tmp_path)
    monkeypatch.setattr(tasks, "_apple_running", lambda: True)
    monkeypatch.setattr(tasks.time, "sleep", lambda _: None)
    calls = []

    def quiet(*cmd, env=None, **_):
        calls.append((cmd, env))
        code = 1 if cmd[:2] in (("container", "inspect"), ("container", "volume")) else 0
        return tasks.subprocess.CompletedProcess(cmd, code, "", "")

    monkeypatch.setattr(tasks, "quiet", quiet)
    return calls


def test_container_db_up_passes_the_password_by_environment(tasks, apple):
    _write_env(tasks, 'APP_DATABASE_URL="mysql+pymysql://root:s3cret@127.0.0.1:3306/d"\n')
    tasks._container_up()
    (run,) = [(cmd, env) for cmd, env in apple if cmd[:2] == ("container", "run")]
    assert not any("s3cret" in arg for arg in run[0])  # not on a command line others can see
    assert run[0][run[0].index("-e") + 1] == "MYSQL_ROOT_PASSWORD"
    assert run[1] == {"MYSQL_ROOT_PASSWORD": "s3cret"}


def test_container_db_up_stops_without_a_root_password(tasks, apple):
    _write_env(tasks, (TEMPLATE / "backend" / ".env.example").read_text(encoding="utf-8"))
    with pytest.raises(SystemExit, match="export DB_ROOT_PASSWORD"):
        tasks._container_up()
    assert not [cmd for cmd, _ in apple if cmd[:2] in (("container", "run"), ("container", "volume"))]


@pytest.fixture
def alembic(tasks, monkeypatch):
    """`alembic(*heads)`: the commands migrate and revision run, with `alembic heads`
    answering those heads."""
    ran = []
    monkeypatch.setattr(tasks, "sh", lambda *cmd, **_: ran.append(cmd))

    def heads(*names: str) -> list:
        listed = "".join(f"{name} (head)\n" for name in names)
        monkeypatch.setattr(tasks, "quiet", lambda *cmd, **_: tasks.subprocess.CompletedProcess(cmd, 0, listed, ""))
        return ran

    return heads


def test_migrate_runs_every_head(tasks, alembic):
    ran = alembic("0014", "0015 (audio)")
    tasks.migrate([])
    assert ran == [("uv", "run", "alembic", "upgrade", "heads")]


def test_revision_joins_several_heads_and_migrates_to_the_join_first(tasks, alembic):
    """Autogenerate compares a database at every head, and the join is a new one."""
    ran = alembic("0014", "0015 (audio)")
    tasks.revision(["add", "widgets"])
    assert ran == [
        ("uv", "run", "python", "-m", "app.cli.merge_heads"),
        ("uv", "run", "alembic", "upgrade", "heads"),
        ("uv", "run", "alembic", "revision", "--autogenerate", "-m", "add widgets"),
    ]


def test_revision_on_one_head_only_writes_it(tasks, alembic):
    ran = alembic("0014")
    tasks.revision(["add widgets"])
    assert ran == [("uv", "run", "alembic", "revision", "--autogenerate", "-m", "add widgets")]


# ── a project with one part ──────────────────────────────────────────────────────────

BOTH = {"help", "setup", "dev", "test", "lint", "check"}
OF_BACKEND = {"db-up", "db-down", "migrate", "revision", "seed", "key", "prices", "api", "worker"}
OF_FRONTEND = {"web", "build"}


@pytest.fixture
def project(monkeypatch, tmp_path):
    """`project(*folders)`: tasks.py in a project that has those folders, and the commands it
    runs, as (folder, command). `dev` runs its servers in `together`."""
    for name in ("API_URL", "API_PORT", "PM"):
        monkeypatch.delenv(name, raising=False)

    def make(*folders: str):
        shutil.copy(TASKS, tmp_path / "tasks.py")
        for folder in folders:
            (tmp_path / folder).mkdir()
        module, ran = _load(tmp_path / "tasks.py"), []
        monkeypatch.setattr(module, "sh", lambda *cmd, cwd, env=None: ran.append((cwd.name, *cmd)))
        monkeypatch.setattr(module, "together", lambda *servers: ran.extend((cwd.name, *cmd, env) for cmd, cwd, env in servers))
        return module, ran

    return make


@pytest.mark.parametrize(
    ("folders", "listed"),
    [
        (("backend", "frontend"), BOTH | OF_BACKEND | OF_FRONTEND),
        (("backend",), BOTH | OF_BACKEND),
        (("frontend",), BOTH | OF_FRONTEND),
    ],
)
def test_a_project_has_the_tasks_of_its_parts(project, folders, listed):
    module, ran = project(*folders)
    assert module.TASKS.keys() == listed
    for name in ("setup", "check", "dev"):
        ran.clear()
        module.main([name])
        assert {folder for folder, *_ in ran} == set(folders), name


def test_web_calls_the_api_at_api_url_else_on_its_port(project, monkeypatch, capsys):
    module, ran = project("frontend")
    module.main(["dev"])
    monkeypatch.setenv("API_URL", "")  # the Makefile exports it empty when unset
    module.main(["dev"])
    monkeypatch.setenv("API_URL", "https://api.example.com")
    module.main(["dev"])
    assert [command[-1] for command in ran] == [
        {"API_URL": "http://127.0.0.1:8710"},
        {"API_URL": "http://127.0.0.1:8710"},
        {"API_URL": "https://api.example.com"},
    ]
    assert "calling the API at https://api.example.com" in capsys.readouterr().out


def test_dev_says_so_when_the_dashboard_calls_another_api_than_the_projects(project, monkeypatch, capsys):
    module, _ = project("backend", "frontend")
    module.main(["dev"])
    assert "calling the API" not in capsys.readouterr().out
    monkeypatch.setenv("API_URL", "https://api.example.com")
    module.main(["dev"])
    assert "calling the API at https://api.example.com" in capsys.readouterr().out
