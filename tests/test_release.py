"""scripts/release.py: the next version from the commits, and the files a release writes."""

import importlib.util
from pathlib import Path

import pytest
from helpers import commit, git

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "release.py"
spec = importlib.util.spec_from_file_location("release", SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


@pytest.mark.parametrize(
    ("message", "level"),
    [
        ("fix: keep lockfiles out", "patch"),
        ("chore(release): 0.5.1", "patch"),
        ("docs: typo", "patch"),
        ("Merge branch 'feat/x'", "patch"),
        ("feat(template): Makefiles", "minor"),
        ("feat!: drop Python 3.11", "major"),
        ("fix(cli)!: rename --dir", "major"),
        ("fix: x\n\nBREAKING CHANGE: .fstack.json moved", "major"),
    ],
)
def test_commit_level(message, level):
    assert release.commit_level(message) == level


@pytest.mark.parametrize(
    ("current", "messages", "at_least", "expected"),
    [
        ("0.5.1", ["fix: a", "docs: b"], "patch", ("0.5.2", "patch")),
        ("0.5.1", ["fix: a", "feat: b"], "patch", ("0.6.0", "minor")),
        ("0.5.9", ["fix: a"], "patch", ("0.5.10", "patch")),  # no rollover into minor
        ("0.5.1", ["feat!: a"], "patch", ("0.6.0", "minor")),  # 0.x: breaking is minor
        ("1.2.3", ["feat!: a"], "patch", ("2.0.0", "major")),
        ("0.5.1", ["fix: a"], "minor", ("0.6.0", "minor")),  # the heading or --bump asks for more
        ("0.5.1", ["fix: a"], "major", ("1.0.0", "major")),  # asking for major leaves 0.x
        ("0.5.1", [], "patch", ("0.5.2", "patch")),
    ],
)
def test_next_version(current, messages, at_least, expected):
    assert release.next_version(current, messages, at_least) == expected


CHANGELOG = """# Changelog

Intro.

## Unreleased{hint}

### fstack

- A change.

## 0.5.1 — 2026-12-04

- Older.
"""


def test_unreleased_section():
    assert release.unreleased(CHANGELOG.format(hint="")) == (None, "### fstack\n\n- A change.\n")
    assert release.unreleased(CHANGELOG.format(hint=" (minor)"))[0] == "minor"
    assert release.unreleased("# Changelog\n\n## 0.5.1 — 2026-12-04\n") is None


def make_repo(root: Path, changelog: str) -> None:
    git(root.parent, "init", "-q", "-b", "main", root.name)
    commit(
        root,
        "chore(release): 0.5.1",
        {
            "CHANGELOG.md": "# Changelog\n\n## 0.5.1 — 2026-12-04\n\n- Older.\n",
            "src/fstack/__init__.py": '__version__ = "0.5.1"  # the one place it is set\n',
            "README.md": '{ "fstack": "0.5.1", "commit": "…" }\nfstack@v0.5.1   # or pin a release\n',
        },
    )
    git(root, "tag", "-a", "v0.5.1", "-m", "fstack 0.5.1")
    commit(root, "fix(cli): a fix", {"CHANGELOG.md": changelog})
    commit(root, "feat(template): a feature", {"other.txt": "x\n"})


def test_writes_the_release(tmp_path, monkeypatch):
    root = tmp_path / "fstack"
    make_repo(root, CHANGELOG.format(hint=""))
    output = tmp_path / "github_output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))

    assert release.main(["--root", str(root), "--notes", str(tmp_path / "notes.md")]) == 0

    def read(rel: str) -> str:
        return (root / rel).read_text(encoding="utf-8")

    assert '__version__ = "0.6.0"  # the one place it is set' in read("src/fstack/__init__.py")
    assert read("CHANGELOG.md").count("## Unreleased") == 0
    assert "\n## 0.6.0 — " in read("CHANGELOG.md")
    assert '"fstack": "0.6.0"' in read("README.md") and "fstack@v0.6.0" in read("README.md")
    assert (tmp_path / "notes.md").read_text(encoding="utf-8") == "### fstack\n\n- A change.\n"
    assert output.read_text(encoding="utf-8") == "version=0.6.0\n"


def test_dry_run_and_nothing_to_release_write_nothing(tmp_path, monkeypatch):
    root = tmp_path / "fstack"
    make_repo(root, CHANGELOG.format(hint=""))
    output = tmp_path / "github_output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))

    assert release.main(["--root", str(root), "--dry-run"]) == 0
    assert git(root, "status", "--porcelain") == ""

    commit(root, "chore(release): by hand", {"CHANGELOG.md": "# Changelog\n\n## 0.6.0 — 2026-12-05\n"})
    assert release.main(["--root", str(root)]) == 0
    assert git(root, "status", "--porcelain") == ""
    assert not output.exists()


def test_an_empty_unreleased_section_fails(tmp_path):
    root = tmp_path / "fstack"
    make_repo(root, "# Changelog\n\n## Unreleased\n\n## 0.5.1 — 2026-12-04\n")
    assert release.main(["--root", str(root)]) == 1
