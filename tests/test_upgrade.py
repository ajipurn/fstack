"""`fstack update` upgrades fstack first when it runs as a uv tool, then runs again under it."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from fstack import cli, upgrade


def receipt(prefix: Path, requirement: str) -> Path:
    prefix.mkdir(parents=True, exist_ok=True)
    (prefix / "uv-receipt.toml").write_text(f"[tool]\nrequirements = [{requirement}]\n", encoding="utf-8")
    return prefix


class Ran(Exception):
    """os.execve, which would replace the test's process."""


@pytest.fixture
def uv(monkeypatch: pytest.MonkeyPatch):
    """`uv` on PATH; its runs are recorded, and the re-run is caught before it replaces us."""
    calls: list[list[str]] = []
    result = {"code": 0, "stderr": "Updated fstack v0.12.0 -> v0.13.0\n"}

    def run(cmd, **_):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, result["code"], "", result["stderr"])

    def execve(path, args, env):
        raise Ran(args, env)

    monkeypatch.delenv(upgrade.UPGRADED, raising=False)
    monkeypatch.setattr(upgrade.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(upgrade.subprocess, "run", run)
    monkeypatch.setattr(upgrade.os, "execve", execve)
    monkeypatch.setattr(upgrade.os, "name", "posix")
    return calls, result


def test_a_uv_tool_from_git_upgrades_then_runs_the_command_again(tmp_path: Path, uv) -> None:
    calls, _ = uv
    prefix = receipt(tmp_path / "tool", '{ name = "fstack", git = "https://github.com/ajipurn/fstack" }')
    with pytest.raises(Ran) as ran:
        upgrade.upgrade_then_rerun(["update", "app", "--dry-run"], prefix)
    assert calls == [["/bin/uv", "tool", "upgrade", "fstack"]]
    args, env = ran.value.args
    assert args == [sys.executable, "-m", "fstack.cli", "update", "app", "--dry-run"]
    assert env[upgrade.UPGRADED] == "1"


def test_the_run_after_an_upgrade_doesnt_upgrade_again(tmp_path: Path, uv, monkeypatch: pytest.MonkeyPatch) -> None:
    calls, _ = uv
    monkeypatch.setenv(upgrade.UPGRADED, "1")
    upgrade.upgrade_then_rerun(["update"], receipt(tmp_path / "tool", '{ name = "fstack", git = "https://x" }'))
    assert calls == []


@pytest.mark.parametrize(
    "requirement",
    [None, '{ name = "fstack", editable = "/src/fstack" }', '{ name = "other", git = "https://x" }'],
    ids=["not a uv tool", "editable", "another tool"],
)
def test_only_a_uv_tool_that_isnt_editable_upgrades(tmp_path: Path, uv, requirement: str | None) -> None:
    calls, _ = uv
    prefix = tmp_path / "env"
    if requirement:
        receipt(prefix, requirement)
    upgrade.upgrade_then_rerun(["update"], prefix)
    assert calls == []


def test_a_failed_upgrade_warns_and_updates_with_the_installed_fstack(tmp_path: Path, uv, capsys: pytest.CaptureFixture[str]) -> None:
    calls, result = uv
    result.update(code=2, stderr="error: Failed to fetch: https://github.com/ajipurn/fstack\n")
    upgrade.upgrade_then_rerun(["update"], receipt(tmp_path / "tool", '{ name = "fstack", git = "https://x" }'))
    assert len(calls) == 1
    out = capsys.readouterr().out
    assert "couldn't upgrade fstack (error: Failed to fetch" in out
    assert "updating with the installed fstack" in out


def test_no_upgrade_skips_it(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[object] = []
    monkeypatch.setattr(cli, "upgrade_then_rerun", lambda argv: asked.append(argv))
    monkeypatch.setattr(cli, "cmd_update", lambda args: 0)
    assert cli.main(["update", "app", "--no-upgrade"]) == 0
    assert asked == []
    assert cli.main(["update", "app"]) == 0
    assert asked == [["update", "app"]]
