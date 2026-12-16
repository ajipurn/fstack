"""The programs fstack runs (git, uv, bun, pnpm, …), found by full path on PATH only.
Windows looks in the current folder before PATH, and that folder may be a project someone
else wrote: a `git.exe` or `pnpm.cmd` committed there must never run."""

from __future__ import annotations

import errno
import os
import shutil

# Set on Windows, it keeps shutil.which, CreateProcess and cmd.exe (an npm shim's bare
# `node`) out of the current folder; every program fstack runs inherits it.
NO_CURRENT_FOLDER = "NoDefaultCurrentDirectoryInExePath"


def find(name: str) -> str | None:
    """`name`'s full path from PATH's absolute folders, or None: never from the current
    folder, nor from a relative PATH entry (`.`, an empty one) that stands for it."""
    if os.name == "nt":
        os.environ[NO_CURRENT_FOLDER] = "1"
    folders = [folder for folder in os.get_exec_path() if os.path.isabs(folder)]
    exe = shutil.which(name, path=os.pathsep.join(folders))
    return exe if exe and os.path.isabs(exe) else None


def program(name: str) -> str:
    """find(name), or the error that running a missing program raises."""
    exe = find(name)
    if exe is None:
        raise FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), name)
    return exe
