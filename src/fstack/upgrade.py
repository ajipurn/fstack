"""Before `fstack update`: bring fstack itself up to date, so a project merges the newest
template. Only a `uv tool install` that isn't editable upgrades; a checkout (editable) or
fstack run some other way stays as it is."""

from __future__ import annotations

import os
import subprocess
import sys
import tomllib
from collections.abc import Sequence
from pathlib import Path

from fstack.output import shown, step, warn
from fstack.tools import find

# Set for the run that follows an upgrade, so that run doesn't upgrade again.
UPGRADED = "FSTACK_UPGRADED"


def upgradable(prefix: Path) -> bool:
    """fstack runs as a uv tool installed from git or an index: its environment (`prefix`)
    holds uv's receipt, and the receipt's fstack isn't editable."""
    receipt = prefix / "uv-receipt.toml"
    if not receipt.is_file():
        return False
    try:
        requirements = tomllib.loads(receipt.read_text(encoding="utf-8")).get("tool", {}).get("requirements", [])
    except (OSError, tomllib.TOMLDecodeError):
        return False
    ours = [r for r in requirements if isinstance(r, dict) and r.get("name") == "fstack"]
    return bool(ours) and not any(r.get("editable") for r in ours)


def upgrade_then_rerun(argv: Sequence[str], prefix: Path | None = None) -> None:
    """Runs `uv tool upgrade fstack`, then this command again under the fstack it installed,
    which replaces this process (Windows waits for it and exits with its code). Returns at
    once when fstack can't upgrade itself, or already did for this command; a failed upgrade
    (offline, no uv) warns and returns, and the installed fstack goes on."""
    if os.environ.get(UPGRADED) or not upgradable(Path(sys.prefix) if prefix is None else prefix):
        return
    uv = find("uv")
    if uv is None:
        warn("uv isn't on PATH, so fstack can't upgrade itself: updating with the installed fstack")
        return
    step("Upgrading fstack (--no-upgrade skips this)")
    proc = subprocess.run([uv, "tool", "upgrade", "fstack"], check=False, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        reason = (proc.stderr.strip() or proc.stdout.strip()).splitlines()
        warn(f"couldn't upgrade fstack ({shown(reason[-1]) if reason else f'exit {proc.returncode}'}): updating with the installed fstack")
        return
    for line in proc.stderr.strip().splitlines():
        print(f"  {shown(line)}")
    command = [sys.executable, "-m", "fstack.cli", *argv]
    env = {**os.environ, UPGRADED: "1"}
    if os.name == "nt":  # no exec that keeps the console's process: run it and pass its code on
        raise SystemExit(subprocess.call(command, env=env))
    os.execve(sys.executable, command, env)
