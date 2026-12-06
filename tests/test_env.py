"""backend/.env: fresh secrets, readable only by the owner from the moment it exists,
written only inside the project, with a MySQL root password nobody else knows."""

import getpass
import io
import os
import re
import stat
import sys
from pathlib import Path

import pytest
from helpers import posix_only, template_commit

from fstack import cli
from fstack.answers import Names
from fstack.new import GENERATED, root_password, write_env
from fstack.output import FstackError

NAMES = Names("demo-app", "demo_app", "Demo App")
EXAMPLE = "APP_DATABASE_URL=mysql+pymysql://root:root@127.0.0.1:3306/x\nAPP_ACCESS_KEY=\nAPP_ENCRYPTION_KEY=\n"


def _project(tmp_path: Path) -> Path:
    (tmp_path / "backend").mkdir(parents=True)
    (tmp_path / "backend" / ".env.example").write_text(EXAMPLE, encoding="utf-8", newline="\n")
    return tmp_path


@pytest.mark.skipif(os.name == "nt", reason="POSIX permissions")
def test_env_is_never_readable_by_others(tmp_path, monkeypatch):
    dest = _project(tmp_path)
    env = dest / "backend" / ".env"
    seen = []
    fchmod = os.fchmod

    def record(fd, mode):
        seen.append(stat.S_IMODE(os.fstat(fd).st_mode))  # the mode the file was created with
        return fchmod(fd, mode)

    monkeypatch.setattr(os, "fchmod", record)
    old = os.umask(0)  # the worst case: 0666 & ~umask would be world-readable
    try:
        assert write_env(dest, None, NAMES, "p@ss")
    finally:
        os.umask(old)
    assert seen and all(mode == 0o600 for mode in seen)
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    text = env.read_text(encoding="utf-8")
    assert "APP_DATABASE_URL=mysql+pymysql://root:p%40ss@127.0.0.1:3306/demo_app\n" in text
    assert "APP_ACCESS_KEY=\n" not in text and "APP_ENCRYPTION_KEY=\n" not in text


def test_env_is_left_alone(tmp_path):
    assert not write_env(tmp_path, None, NAMES, "pw")  # no .env.example
    dest = _project(tmp_path)
    env = dest / "backend" / ".env"
    env.write_text("mine\n", encoding="utf-8", newline="\n")
    assert not write_env(dest, None, NAMES, "pw")
    assert env.read_text(encoding="utf-8") == "mine\n"


def test_env_uses_the_templates_mysql_scheme(tmp_path):
    dest = _project(tmp_path)
    example = dest / "backend" / ".env.example"
    example.write_text(EXAMPLE.replace("mysql+pymysql://", "mysql://"), encoding="utf-8")
    assert write_env(dest, None, NAMES, "p@ss")
    text = (dest / "backend" / ".env").read_text(encoding="utf-8")
    assert "APP_DATABASE_URL=mysql://root:p%40ss@127.0.0.1:3306/demo_app\n" in text


@posix_only
def test_env_is_never_written_through_a_link_that_leads_outside(tmp_path):
    # `fstack new --force` writes into a folder anyone may have filled: a dangling link
    # would otherwise have the secrets created wherever it points.
    dest, outside = _project(tmp_path / "project"), tmp_path / "outside"
    outside.mkdir()
    (dest / "backend" / ".env").symlink_to(outside / "leak.env")

    with pytest.raises(FstackError, match="leads outside the project"):
        write_env(dest, None, NAMES, "pw")
    assert not any(outside.iterdir())


@posix_only
def test_env_follows_a_link_inside_the_project(tmp_path):
    dest = _project(tmp_path)
    (dest / "backend" / ".env").symlink_to(".env.local")

    assert write_env(dest, None, NAMES, "pw")
    assert (dest / "backend" / ".env").is_symlink()
    assert "APP_DATABASE_URL=mysql+pymysql://root:pw@" in (dest / "backend" / ".env.local").read_text(encoding="utf-8")


@posix_only
def test_env_is_only_ever_a_new_file(tmp_path, monkeypatch):
    # A link that shows up after the checks (here: checks that see nothing) is never followed.
    dest, outside = _project(tmp_path / "project"), tmp_path / "outside"
    outside.mkdir()
    (dest / "backend" / ".env").symlink_to(outside / "leak.env")
    monkeypatch.setattr("fstack.new.env_path", lambda dest, rel="backend/.env": dest / rel)
    monkeypatch.setattr(os.path, "lexists", lambda path: False)

    with pytest.raises(FileExistsError):
        write_env(dest, None, NAMES, "pw")
    assert not any(outside.iterdir())


class _Stdin(io.StringIO):
    def __init__(self, tty: bool):
        super().__init__()
        self.tty = tty

    def isatty(self) -> bool:
        return self.tty


@pytest.mark.parametrize(("tty", "entered"), [(False, None), (True, "")])
def test_root_password_is_generated_never_a_well_known_one(monkeypatch, tty, entered):
    monkeypatch.delenv("DB_ROOT_PASSWORD")
    monkeypatch.setattr(sys, "stdin", _Stdin(tty))
    prompts = []
    monkeypatch.setattr(getpass, "getpass", lambda prompt: prompts.append(prompt) or entered)

    first, source = root_password()
    assert source == GENERATED and len(first) >= 32 and first != "root"
    assert root_password()[0] != first  # random each time
    assert all("Enter = generate" in p for p in prompts) and len(prompts) == (2 if tty else 0)


def test_root_password_comes_from_the_environment_or_the_prompt(monkeypatch):
    assert root_password() == ("pw", "from $DB_ROOT_PASSWORD")  # conftest exports it
    monkeypatch.delenv("DB_ROOT_PASSWORD")
    monkeypatch.setattr(sys, "stdin", _Stdin(True))
    monkeypatch.setattr(getpass, "getpass", lambda prompt: "s3cret")
    assert root_password() == ("s3cret", "as entered")


def test_new_without_db_root_password_generates_one(repo, tmp_path, monkeypatch, capsys):
    template_commit(repo, {"backend/.env.example": EXAMPLE})
    monkeypatch.delenv("DB_ROOT_PASSWORD")
    monkeypatch.setattr(sys, "stdin", _Stdin(False))  # CI, a script: nobody to ask
    dest = tmp_path / "demo"

    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install", "--no-git"]) == 0
    env = (dest / "backend" / ".env").read_text(encoding="utf-8")
    password = re.search(r"^APP_DATABASE_URL=mysql\+pymysql://root:([^@]*)@127\.0\.0\.1:3306/demo_app$", env, re.M)[1]
    assert len(password) >= 32 and password != "root"
    out = capsys.readouterr().out
    assert "generated into backend/.env" in out and "export DB_ROOT_PASSWORD" in out
