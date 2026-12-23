"""fstack — scaffold new projects from templates (FastAPI + MySQL, React/Vite, …).

Usage:
    fstack new <name> [--template <name>] [--only <part>] [--with <feature>…] [options]
    fstack update [path] [--with <feature or part>…] [--dry-run] [--from <rev>] [--no-upgrade]
    fstack doctor

Each template under ``templates/<name>/`` is a runnable project called
"fstack-starter", plus ``fstack-template.toml`` (what it asks, how to install it, the
parts and features a project may leave out). Scaffolding copies one with those picked,
renames the starter tokens, writes a ``.env`` with fresh secrets when it has a backend,
installs dependencies and makes the first commit. It also writes ``.fstack.json``
(fstack version + commit + template + the answers, parts and features too), which ``fstack update``
uses to rebuild the template the project started from and merge what changed since into
the project.
"""

from __future__ import annotations

import argparse
import os
import sys

from fstack import __version__
from fstack.answers import PMS
from fstack.doctor import cmd_doctor
from fstack.new import cmd_new
from fstack.output import FstackError, fail
from fstack.template import DEFAULT_TEMPLATE, template_names, templates_root
from fstack.update import cmd_update
from fstack.upgrade import upgrade_then_rerun


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(line_buffering=True)  # keep our lines ordered with child output
    if os.name == "nt":  # ✓ · ← and names print anywhere, not only where cp1252 has them
        for stream in (sys.stdout, sys.stderr):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(prog="fstack", description="Scaffold new projects from templates.")
    parser.add_argument("--version", action="version", version=f"fstack {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    new = sub.add_parser("new", help="create a project from a template")
    new.add_argument("name", help="project name, e.g. 'talent-review' or 'Talent Review'")
    new.add_argument(
        "--template",
        "-t",
        choices=template_names(templates_root()),
        default=DEFAULT_TEMPLATE,
        help=f"what to start from (default: {DEFAULT_TEMPLATE}; `fstack doctor` lists them)",
    )
    new.add_argument("--dir", help="target directory (default: ./<slug>)")
    new.add_argument("--title", help="display name (default: derived from name)")
    new.add_argument("--pm", choices=list(PMS), help="frontend package manager (default: bun)")
    new.add_argument("--accent", help="primary button color, hex (default graphite #2f3037)")
    new.add_argument(
        "--database-url",
        help="APP_DATABASE_URL for backend/.env (default: local MySQL as root, $DB_ROOT_PASSWORD, else asked for or generated)",
    )
    new.add_argument("--api-port", type=int)
    new.add_argument("--web-port", type=int)
    new.add_argument(
        "--only",
        metavar="PART",
        help="one part of the template alone, e.g. --only backend (without it a terminal asks; else every part)",
    )
    new.add_argument(
        "--with",
        dest="features",
        action="append",
        metavar="FEATURE",
        help="a feature of the template to add, e.g. --with agents (repeatable; without it a terminal shows a checklist)",
    )
    new.add_argument("--no-install", action="store_true", help="skip installing dependencies")
    new.add_argument("--no-git", action="store_true", help="skip git init + first commit")
    new.add_argument("--force", action="store_true", help="write into a non-empty directory")
    new.set_defaults(func=cmd_new)

    upd = sub.add_parser("update", help="merge template changes since the project was made into it")
    upd.add_argument("path", nargs="?", default=".", help="project root (default: current directory)")
    upd.add_argument("--dry-run", action="store_true", help="show what would change, write nothing")
    upd.add_argument(
        "--from",
        dest="from_rev",
        metavar="REV",
        help="fstack commit or tag the project was made from (default: from .fstack.json)",
    )
    upd.add_argument(
        "--with",
        dest="features",
        action="append",
        metavar="FEATURE",
        help="add a feature of the template to the project, or a part it was made without, e.g. --with frontend (repeatable)",
    )
    upd.add_argument(
        "--allow-dirty",
        action="store_true",
        help="update from a template with uncommitted changes (editable installs)",
    )
    upd.add_argument(
        "--no-upgrade",
        action="store_true",
        help="update with the installed fstack (by default a `uv tool install` of fstack upgrades itself first)",
    )
    upd.set_defaults(func=cmd_update)

    doctor = sub.add_parser("doctor", help="check the local toolchain")
    doctor.set_defaults(func=cmd_doctor)

    args = parser.parse_args(argv)
    if args.command == "update" and not args.no_upgrade:
        upgrade_then_rerun(sys.argv[1:] if argv is None else argv)
    try:
        return args.func(args)
    except FstackError as exc:
        fail(str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
