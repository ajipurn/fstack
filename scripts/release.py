"""Cut an fstack release from the `## Unreleased` section at the top of CHANGELOG.md.

The bump comes from the Conventional Commits since the last `v*` tag: a breaking change
(`feat!:`, `BREAKING CHANGE:`) is major, or minor while fstack is 0.x; `feat` is minor;
anything else is a patch. The heading can ask for at least a given bump,
`## Unreleased (minor)` (say for a `fix` that adds a migration), and so can `--bump`.
An explicit `major` on 0.x goes to 1.0.0.

It sets `__version__`, dates the CHANGELOG section, updates the version README shows, and
writes the section to `--notes` for the GitHub release. Without an `## Unreleased`
section there is nothing to release, and it changes nothing.

    python3 scripts/release.py --dry-run          # what the next release would be
    python3 scripts/release.py --notes notes.md   # write it (CI commits, tags, publishes)
"""

from __future__ import annotations

import argparse
import datetime
import os
import re
import subprocess
import sys
from pathlib import Path

LEVELS = ("patch", "minor", "major")
UNRELEASED = re.compile(r"^## Unreleased(?: \((patch|minor|major)\))?[ \t]*$", re.MULTILINE)
VERSION = re.compile(r'^__version__ = "(\d+)\.(\d+)\.(\d+)"', re.MULTILINE)
CONVENTIONAL = re.compile(r"^(\w+)(?:\([^)]*\))?(!)?:")
BREAKING = re.compile(r"^BREAKING[ -]CHANGE:", re.MULTILINE)
INIT = Path("src/fstack/__init__.py")


def commit_level(message: str) -> str:
    """The bump one commit asks for, from its Conventional Commits type."""
    head = CONVENTIONAL.match(message.strip())
    if (head and head.group(2)) or BREAKING.search(message):
        return "major"
    return "minor" if head and head.group(1) == "feat" else "patch"


def next_version(current: str, messages: list[str], at_least: str = "patch") -> tuple[str, str]:
    """The version after `current` and the bump that got there."""
    level = max([at_least, *map(commit_level, messages)], key=LEVELS.index)
    major, minor, patch = map(int, current.split("."))
    if level == "major" and major == 0 and at_least != "major":
        level = "minor"  # 0.x: breaking changes are minor releases
    if level == "major":
        return f"{major + 1}.0.0", level
    if level == "minor":
        return f"{major}.{minor + 1}.0", level
    return f"{major}.{minor}.{patch + 1}", level


def unreleased(changelog: str) -> tuple[str | None, str] | None:
    """The `## Unreleased` section: the bump its heading asks for and its body."""
    heading = UNRELEASED.search(changelog)
    if not heading:
        return None
    rest = changelog[heading.end() :]
    end = re.search(r"^## ", rest, re.MULTILINE)
    return heading.group(1), (rest[: end.start()] if end else rest).strip("\n") + "\n"


def dated(changelog: str, version: str, date: str) -> str:
    return UNRELEASED.sub(f"## {version} — {date}", changelog, count=1)


def with_version(init: str, version: str) -> str:
    return VERSION.sub(f'__version__ = "{version}"', init, count=1)


def readme_for(readme: str, old: str, new: str) -> str:
    """README's `.fstack.json` example and pinned install show the current release."""
    return readme.replace(f'"fstack": "{old}"', f'"fstack": "{new}"').replace(f"fstack@v{old}", f"fstack@v{new}")


def commits_since_last_tag(root: Path) -> tuple[str | None, list[str]]:
    def git(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, encoding="utf-8", check=False)

    found = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*")
    tag = found.stdout.strip() if found.returncode == 0 else None
    log = git("log", "--no-merges", "--format=%B%x00", *([f"{tag}..HEAD"] if tag else []))
    log.check_returncode()
    return tag, [message.strip() for message in log.stdout.split("\0") if message.strip()]


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def write(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--bump", choices=["auto", *LEVELS], default="auto", help="at least this bump")
    parser.add_argument("--notes", type=Path, help="write the release notes here")
    parser.add_argument("--root", type=Path, default=Path("."), help="the fstack checkout")
    parser.add_argument("--dry-run", action="store_true", help="say what would be released; write nothing")
    args = parser.parse_args(argv)

    root = args.root
    changelog = read(root / "CHANGELOG.md")
    section = unreleased(changelog)
    if section is None:
        print("CHANGELOG.md has no `## Unreleased` section: nothing to release.")
        return 0
    asked, notes = section
    if not notes.strip():
        print("`## Unreleased` in CHANGELOG.md is empty: say what changed first.", file=sys.stderr)
        return 1

    init = read(root / INIT)
    current = ".".join(VERSION.search(init).groups())
    tag, messages = commits_since_last_tag(root)
    floors = [level for level in (asked, None if args.bump == "auto" else args.bump) if level]
    at_least = max(floors, key=LEVELS.index) if floors else "patch"
    version, level = next_version(current, messages, at_least)
    since = f"since {tag}" if tag else "in all history"
    print(f"fstack {current} -> {version} ({level}; {len(messages)} commits {since})")
    if args.dry_run:
        return 0

    today = datetime.datetime.now(datetime.UTC).date().isoformat()
    write(root / "CHANGELOG.md", dated(changelog, version, today))
    write(root / INIT, with_version(init, version))
    readme = root / "README.md"
    if readme.exists():
        write(readme, readme_for(read(readme), current, version))
    if args.notes:
        write(args.notes, notes)
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as out:
            out.write(f"version={version}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
