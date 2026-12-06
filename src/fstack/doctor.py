"""`fstack doctor`: the toolchain fstack and its projects use, and the templates."""

from __future__ import annotations

import argparse
import os
import sys

from fstack.answers import tool_version
from fstack.output import FstackError, ok, styled, warn
from fstack.source import installed_source
from fstack.template import template_names


def cmd_doctor(_: argparse.Namespace) -> int:
    checks = [
        ("uv", "python, backend env + deps, project tasks (uv run tasks.py)"),
        ("bun", "frontend pm (default)"),
        ("pnpm", "frontend pm (alt)"),
        ("node", "vite tooling"),
        *([("container", "local MySQL via db-up (Apple container)")] if sys.platform == "darwin" else []),
        ("docker", "local MySQL via db-up" + (" (alt)" if sys.platform == "darwin" else "")),
        ("git", "repository init, fstack update"),
        *([("make", "make <task>: shortcut for uv run tasks.py <task>")] if os.name != "nt" else []),
    ]
    missing = 0
    for tool, purpose in checks:
        version = tool_version(tool)
        if version:
            ok(f"{tool:<9} {version:<10} {styled('2', purpose)}")
        else:
            warn(f"{tool:<9} {'missing':<10} {styled('2', purpose)}")
            missing += tool in {"uv", "git"}
    if os.environ.get("DB_ROOT_PASSWORD"):
        ok(f"{'DB_ROOT_PASSWORD':<20} {styled('2', 'set: fstack new writes it into backend/.env')}")
    else:
        warn(f"{'DB_ROOT_PASSWORD':<20} {styled('2', 'not set: fstack new asks for MySQL’s root password, or generates one')}")
    source = installed_source()
    origin = f"{source.repo} @ {source.commit[:7]}" if source.repo and source.commit else "unknown origin"
    print(f"\n  templates: {source.root}\n             {styled('2', origin)}")
    for name in template_names(source.root):
        dirty = [name] if name in source.dirty else []
        try:
            template = source.template(name)
            about = template.description + (f" (extends {template.base.name})" if template.base else "")
            dirty = source.dirty_layers(template)
        except FstackError as exc:
            about = str(exc)
        if name in dirty:
            about += " (uncommitted changes)"
        elif dirty:
            about += f" (uncommitted changes in {', '.join(dirty)})"
        print(f"    {name:<12} {styled('2', about)}")
    return 1 if missing else 0
