"""templates/default/tasks.py: db-up leaves a MySQL that already listens alone."""

import importlib.util
import socket
from pathlib import Path

import pytest

TASKS = Path(__file__).resolve().parents[1] / "templates" / "default" / "tasks.py"


@pytest.fixture
def tasks():
    spec = importlib.util.spec_from_file_location("default_tasks", TASKS)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_db_up_uses_a_mysql_that_already_listens(tasks, monkeypatch, capsys):
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        monkeypatch.setattr(tasks, "DB_PORT", str(server.getsockname()[1]))
        monkeypatch.setattr(tasks, "db_runtime", lambda: pytest.fail("db-up started a runtime"))
        tasks.db_up([])
    assert "already listens" in capsys.readouterr().out


def test_db_up_starts_mysql_when_nothing_listens(tasks, monkeypatch):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]  # free once closed
    ran = []
    monkeypatch.setattr(tasks, "DB_PORT", str(port))
    monkeypatch.setattr(tasks, "db_runtime", lambda: "docker")
    monkeypatch.setattr(tasks, "sh", lambda *cmd, **_: ran.append(cmd))
    tasks.db_up([])
    assert ran == [("docker", "compose", "up", "-d", "--wait", "mysql")]
