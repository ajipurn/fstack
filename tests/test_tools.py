"""fstack runs git, uv, bun, pnpm … from PATH only: never a program planted in the current
folder, which may be a project someone else wrote."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from fstack import answers, tools

NAME = "fstack-test-probe"
real_tool_version = answers.tool_version  # conftest swaps it for a stub in every test


def plant(folder: Path) -> Path:
    """A program called NAME in `folder`. Never run: the tests only look it up."""
    folder.mkdir(parents=True, exist_ok=True)
    exe = folder / (f"{NAME}.cmd" if os.name == "nt" else NAME)
    exe.write_text("exit 1\n", encoding="utf-8")
    exe.chmod(0o755)
    return exe


@pytest.fixture
def planted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The current folder holds a NAME, as a cloned project could."""
    project = tmp_path / "project"
    plant(project)
    monkeypatch.chdir(project)
    # The Windows switch find() sets: absent now, and again after the test.
    monkeypatch.setenv(tools.NO_CURRENT_FOLDER, "0")
    monkeypatch.delenv(tools.NO_CURRENT_FOLDER)
    return project


def test_find_skips_the_current_folder_and_relative_path_entries(planted: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    real = plant(tmp_path / "bin")
    monkeypatch.setenv("PATH", os.pathsep.join([".", "", os.path.join("..", "project"), str(real.parent)]))
    found = tools.find(NAME)
    assert found is not None and os.path.isabs(found)
    assert os.path.samefile(found, real)
    assert os.path.samefile(tools.program(NAME), real)


def test_a_program_only_in_the_current_folder_isnt_found(planted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", os.pathsep.join([".", ""]))
    assert tools.find(NAME) is None
    with pytest.raises(FileNotFoundError):
        tools.program(NAME)


def test_tool_version_never_runs_a_program_from_the_current_folder(planted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", ".")
    monkeypatch.setattr(answers.subprocess, "run", lambda cmd, **_: pytest.fail(f"ran {cmd}"))
    assert real_tool_version(NAME) is None


def test_on_windows_what_fstack_runs_doesnt_search_the_current_folder_either(planted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """cmd.exe running an npm shim (pnpm.cmd) looks up its bare `node` with this set too."""
    monkeypatch.setattr(tools.os, "name", "nt")
    tools.find(NAME)
    assert os.environ[tools.NO_CURRENT_FOLDER] == "1"
