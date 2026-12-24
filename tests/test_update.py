"""End to end: a throwaway fstack repo with a tiny template, projects made from it,
then template changes merged back with `fstack update`."""

import io
import json
import os
import shutil
import subprocess
import tarfile
from pathlib import Path

import pytest
from helpers import (
    API,
    CONFIG,
    FULL,
    PAGE,
    TEMPLATE,
    commit,
    git,
    legacy_project,
    meta,
    new_project,
    posix_only,
    rendered,
    template_commit,
    write,
)

from fstack import __version__, cli, merge
from fstack.answers import META, Answers, Names
from fstack.output import FstackError
from fstack.source import Source, _cached_clone, extract, fstack_repo
from fstack.template import MANIFEST, load_template, read_entry, render_tree, write_tree
from fstack.update import MERGE_HEADS, MIGRATIONS


def test_new_records_where_the_project_came_from(repo, tmp_path):
    project = new_project(tmp_path)
    assert meta(project) == {
        "fstack": __version__,
        "commit": git(repo, "rev-parse", "HEAD"),
        "template": "default",
        "name": "demo-app",
        "title": "Demo App",
        "api_port": 8100,
        "web_port": 5200,
        "accent": "#ffbe25",
        "pm": "bun",
        "pm_version": "1.2.3",
    }
    assert ".fstack.json" in git(project, "ls-files")


def test_update_merges_template_changes_into_project_changes(repo, tmp_path):
    project = new_project(tmp_path)
    commit(
        project,
        "project work",
        {
            "backend/app/config.py": CONFIG.replace("setting_1 = 1", "setting_1 = 'project'"),
            "frontend/src/run.tsx": None,
            "backend/app/domain.py": "mine = True\n",
        },
    )
    template_commit(
        repo,
        {
            "backend/app/config.py": CONFIG.replace("setting_10 = 10", "setting_10 = 'template'"),
            "README.md": TEMPLATE["README.md"] + "\nFstack Starter docs on :8710\n",
            "backend/app/new.py": 'TITLE = "Fstack Starter"\n',
            "backend/app/old.py": None,
            "frontend/src/run.tsx": "export const run = 2;\n",
            "scripts/new-tool.sh": "#!/bin/sh\necho fstack-starter\n",
        },
    )
    if merge.HAS_MODES:
        (repo / FULL / "scripts/new-tool.sh").chmod(0o755)
    else:  # Windows files have no x bit for git to see: record it in the index
        git(repo, "update-index", "--chmod=+x", f"{FULL}/scripts/new-tool.sh")
    head = commit(repo, "make it executable")

    assert cli.main(["update", str(project)]) == 0

    config = (project / "backend/app/config.py").read_text(encoding="utf-8")
    assert "setting_1 = 'project'" in config and "setting_10 = 'template'" in config
    assert (project / "README.md").read_text(encoding="utf-8").endswith("\nDemo App docs on :8100\n")
    assert (project / "backend/app/new.py").read_text(encoding="utf-8") == 'TITLE = "Demo App"\n'
    assert not (project / "backend/app/old.py").exists()
    assert not (project / "frontend/src/run.tsx").exists()  # deleted here: stays deleted
    assert (project / "scripts/new-tool.sh").read_text(encoding="utf-8") == "#!/bin/sh\necho demo-app\n"
    assert not merge.HAS_MODES or (project / "scripts/new-tool.sh").stat().st_mode & 0o111
    assert (project / "backend/app/domain.py").read_text(encoding="utf-8") == "mine = True\n"
    assert not (project / "backend/uv.lock").exists()
    assert meta(project)["commit"] == head
    assert git(project, "log", "-1", "--format=%s") == "project work"  # nothing committed for you


def test_overlapping_edits_leave_conflict_markers(repo, tmp_path):
    project = new_project(tmp_path)
    commit(project, "project", {"backend/app/config.py": CONFIG.replace("setting_5 = 5", "setting_5 = 'mine'")})
    template_commit(repo, {"backend/app/config.py": CONFIG.replace("setting_5 = 5", "setting_5 = 'theirs'")})

    assert cli.main(["update", str(project)]) == 1

    config = (project / "backend/app/config.py").read_text(encoding="utf-8")
    assert "\n=======\nsetting_5 = 'theirs'\n>>>>>>> fstack" in config
    assert "<<<<<<< project\nsetting_5 = 'mine'\n||||||| fstack" in config and "\nsetting_5 = 5\n=======" in config


def test_refuses_a_dirty_project_but_dry_run_works(repo, tmp_path):
    project = new_project(tmp_path)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nnew\n"})
    (project / "scratch.txt").write_text("wip", encoding="utf-8", newline="\n")

    assert cli.main(["update", str(project)]) == 1
    assert cli.main(["update", str(project), "--dry-run"]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == rendered(TEMPLATE["README.md"])


def test_update_prints_the_hints_the_template_declares(repo, tmp_path, capsys):
    hints = """update = [
  { paths = ["backend/Cargo.toml"], run = "cargo fetch", comment = "dependencies changed" },
  { paths = ["backend/migrations/*.sql"], run = "bun run db:migrate" },
]
"""
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + hints})
    project = new_project(tmp_path)
    template_commit(repo, {"backend/migrations/0002_more.sql": "select 1;\n", "frontend/package.json": TEMPLATE["frontend/package.json"] + "\n"})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    out = capsys.readouterr().out
    assert "bun run db:migrate" in out
    assert "cargo fetch" not in out  # Cargo.toml didn't change
    assert "setup" not in out  # declared hints replace the default template's


@pytest.mark.parametrize("helper", [True, False])
def test_update_says_how_to_merge_alembic_heads(repo, tmp_path, capsys, helper):
    versions = MIGRATIONS
    template_commit(repo, {f"{versions}0001_base.py": "revision = '0001'\n"})
    project = new_project(tmp_path)
    commit(project, "own revision", {f"{versions}abc_own.py": "revision = 'abc'\n"})
    template_commit(
        repo,
        {f"{versions}0002_more.py": "revision = '0002'\n", **({MERGE_HEADS: "# merge\n"} if helper else {})},
    )
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    out = capsys.readouterr().out
    assert ("python -m app.cli.merge_heads" in out) is helper
    assert ("alembic merge heads" in out) is not helper


def test_update_says_to_migrate_for_a_revision_the_template_moved(repo, tmp_path, capsys):
    body = "".join(f"op.add_column('t', 'c{i}')\n" for i in range(6))
    template_commit(repo, {f"{MIGRATIONS}0001_effort.py": f"revision = '0001'\n{body}"})
    project = new_project(tmp_path)
    template_commit(repo, {f"{MIGRATIONS}0001_effort.py": None, f"{MIGRATIONS}0002_member.py": f"revision = '0002'\n{body}"})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    out = capsys.readouterr().out
    assert f"renamed   {MIGRATIONS}0001_effort.py → {MIGRATIONS}0002_member.py" in out
    assert "make migrate" in out


def _revision(rev: str, down: str) -> str:
    return f'"""{rev}"""\n\nrevision: str = "{rev}"\ndown_revision: str | tuple[str, ...] | None = {down}\n'


@pytest.mark.parametrize("dry_run", [False, True])
def test_update_says_when_the_migrations_are_no_longer_one_history(repo, tmp_path, capsys, dry_run):
    template_commit(repo, {f"{MIGRATIONS}0001_all.py": _revision("0001", "None"), f"{MIGRATIONS}0002_more.py": _revision("0002", '"0001"')})
    project = new_project(tmp_path)
    own = {
        f"{MIGRATIONS}0003_mine.py": _revision("0003", '"0002"'),
        f"{MIGRATIONS}a1_mine.py": _revision("a1", '("0003", "gone-before")'),  # broken already
    }
    commit(project, "revisions of its own", own)
    merged = {f"{MIGRATIONS}0001_all.py": None, f"{MIGRATIONS}0002_more.py": None, f"{MIGRATIONS}0003_schema.py": _revision("0003", "None")}
    template_commit(repo, merged)
    capsys.readouterr()

    assert cli.main(["update", str(project), *(["--dry-run"] if dry_run else [])]) == 1

    said = [line for line in capsys.readouterr().out.splitlines() if "history of your migrations" in line]
    assert len(said) == 2
    assert f"{MIGRATIONS}0003_mine.py and {MIGRATIONS}0003_schema.py are both revision 0003" in said[0]
    assert f"{MIGRATIONS}0003_mine.py needs revision 0002, which isn't here" in said[1]
    assert (git(project, "status", "--porcelain") == "") is dry_run


def test_update_reads_a_revision_in_conflict_as_the_project_has_it(repo, tmp_path, capsys):
    first, second = f"{MIGRATIONS}0001_all.py", f"{MIGRATIONS}0002_more.py"
    template_commit(repo, {first: _revision("0001", "None") + "size = 1\n", second: _revision("0002", '"0001"')})
    project = new_project(tmp_path)
    commit(project, "work", {first: _revision("0001", "None") + "size = 2\n"})
    template_commit(repo, {first: _revision("0001", "None") + "size = 3\n"})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 1
    out = capsys.readouterr().out
    assert f"conflict  {first}" in out
    assert "history of your migrations" not in out


@pytest.mark.parametrize(
    ("needs", "broken"), [('"0001"', True), ('("more", "0002")', False)], ids=["a removed revision", "a label and a revision"]
)
def test_update_checks_what_a_revision_depends_on(repo, tmp_path, capsys, needs, broken):
    more = _revision("0002", "None") + 'branch_labels = ("more",)\n'
    template_commit(repo, {f"{MIGRATIONS}0001_all.py": _revision("0001", "None"), f"{MIGRATIONS}0002_more.py": more})
    project = new_project(tmp_path)
    commit(project, "a revision of its own", {f"{MIGRATIONS}a1_mine.py": _revision("a1", "None") + f"depends_on = {needs}\n"})
    template_commit(repo, {f"{MIGRATIONS}0001_all.py": None})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == int(broken)
    assert (f"{MIGRATIONS}a1_mine.py needs revision 0001, which isn't here" in capsys.readouterr().out) is broken


def test_update_dry_run_reads_revisions_that_git_does_not_track_yet(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    write(project, {f"{MIGRATIONS}0003_mine.py": _revision("0003", "None")})
    template_commit(repo, {f"{MIGRATIONS}0003_theirs.py": _revision("0003", "None")})
    capsys.readouterr()

    assert cli.main(["update", str(project), "--dry-run"]) == 1
    assert f"{MIGRATIONS}0003_mine.py and {MIGRATIONS}0003_theirs.py are both revision 0003" in capsys.readouterr().out


@posix_only
def test_a_revision_linked_from_outside_the_project_stops_no_update(repo, tmp_path):
    project = new_project(tmp_path)
    (tmp_path / "shared.py").write_text(_revision("x", "None"), encoding="utf-8", newline="\n")
    (project / MIGRATIONS).mkdir(parents=True)
    (project / MIGRATIONS / "x_shared.py").symlink_to(tmp_path / "shared.py")
    commit(project, "a shared revision")
    template_commit(repo, {"README.md": "# Fstack Starter\n\nmore\n"})

    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# Demo App\n\nmore\n"


def test_update_hints_need_a_list_of_paths(repo, capsys):
    template_commit(repo, {MANIFEST: TEMPLATE[MANIFEST] + 'update = [{ paths = "x", run = "y" }]\n'})
    with pytest.raises(FstackError, match="list of path globs"):
        load_template(repo / "templates", "default")


def test_up_to_date_project_stays_clean(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    assert cli.main(["update", str(project)]) == 0
    assert "nothing to update" in capsys.readouterr().out
    assert git(project, "status", "--porcelain") == ""


def test_adopts_a_project_made_before_fstack_json(repo, tmp_path):
    project, answers = legacy_project(tmp_path, repo, "chore: scaffold legacy-app from fstack 0.0.9")
    commit(project, "work", {"backend/app/config.py": CONFIG.replace("setting_0 = 0", "setting_0 = 'here'")})
    head = template_commit(repo, {"backend/app/config.py": CONFIG + "added = 'Fstack Starter'\n"})

    assert cli.main(["update", str(project)]) == 0

    config = (project / "backend/app/config.py").read_text(encoding="utf-8")
    assert config.startswith("setting_0 = 'here'\n") and config.endswith("added = 'Legacy App'\n")
    assert Answers.from_meta(meta(project)) == answers
    assert meta(project)["commit"] == head


@pytest.mark.parametrize("dry_run", [True, False])
def test_refuses_a_title_with_control_characters_from_the_scaffold_commit(repo, tmp_path, capsys, dry_run):
    # A cloned repo's AppShell.tsx could otherwise write escape sequences to the terminal:
    # clear lines, hide output, set the clipboard (OSC 52).
    title = "Legacy App\x1b]52;c;ZWNobyBoaQ==\x07\x1b[2K"
    project, _ = legacy_project(tmp_path, repo, "chore: scaffold legacy-app from fstack 0.0.9", title)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project), *(["--dry-run"] if dry_run else [])]) == 1
    out, err = capsys.readouterr()
    assert "\x1b" not in out + err and "\x07" not in out + err
    assert "has control characters" in err and "Legacy App\\x1b]52;c;ZWNobyBoaQ==\\x07\\x1b[2K" in err
    assert git(project, "status", "--porcelain") == ""


def test_update_escapes_what_it_prints_from_the_project(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {"fstack": "0.1\x1b[8m"})})
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "\x1b" not in out and "fstack 0.1\\x1b[8m (scaffold " in out


def test_from_rev_adopts_a_project_without_a_scaffold_commit(repo, tmp_path, capsys):
    start = git(repo, "rev-parse", "HEAD")
    project, _ = legacy_project(tmp_path, repo, "initial import")
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project)]) == 1
    assert "--from" in capsys.readouterr().err
    assert cli.main(["update", str(project), "--from", start]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# Legacy App\n\nv2\n"


def test_fetches_old_templates_from_a_remote_install(repo, tmp_path, monkeypatch):
    url = repo.as_uri()
    _cached_clone(url)  # the cache only knows v1…
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    project = new_project(tmp_path)  # …but the project starts from v2
    v3 = template_commit(repo, {"README.md": "# Fstack Starter\n\nv3\n"})
    monkeypatch.setattr("fstack.update.installed_source", lambda: Source(repo / "templates", url, v3))
    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# Demo App\n\nv3\n"
    commit(project, "chore: update from fstack")

    # The second update rebuilds its base (v3) from the cached history.
    v4 = template_commit(repo, {"README.md": "# Fstack Starter\n\nv4\n"})
    monkeypatch.setattr("fstack.update.installed_source", lambda: Source(repo / "templates", url, v4))
    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# Demo App\n\nv4\n"


def test_refetches_branch_names_from_a_remote_install(repo, tmp_path, monkeypatch):
    url = repo.as_uri()
    git(repo, "branch", "release")
    _cached_clone(url)  # caches release → v1
    v2 = template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    git(repo, "branch", "-f", "release", v2)
    project = new_project(tmp_path)
    v3 = template_commit(repo, {"README.md": "# Fstack Starter\n\nv3\n"})
    monkeypatch.setattr("fstack.update.installed_source", lambda: Source(repo / "templates", url, v3))

    assert cli.main(["update", str(project), "--from", "release"]) == 0  # base = v2, not the stale v1
    assert (project / "README.md").read_text(encoding="utf-8") == "# Demo App\n\nv3\n"


@posix_only
def test_a_url_install_ignores_a_directory_named_like_the_url(tmp_path, monkeypatch):
    # A project can track a bare repo at `https:/<host>/…`, which Path(url) finds in the cwd.
    url = "https://192.0.2.1/fstack"
    (tmp_path / "https:" / "192.0.2.1" / "fstack").mkdir(parents=True)
    monkeypatch.chdir(tmp_path)
    cache = tmp_path / "cache" / "repo.git"
    clones, cwds = [], []
    monkeypatch.setattr("fstack.source._cached_clone", lambda u: clones.append(u) or cache)

    def run(args, cwd=None, **kwargs):
        cwds.append(Path(cwd))
        return subprocess.CompletedProcess(args, 0, b"", b"")

    def reached_outside(*args, **kwargs):
        raise AssertionError(f"reached outside the test: {args!r}")

    sha = "1" * 40
    with monkeypatch.context() as m:
        m.setattr("fstack.source.subprocess.run", run)
        m.setattr("socket.socket.connect", reached_outside)
        m.setattr("builtins.open", reached_outside)
        gitdir = fstack_repo(Source(tmp_path / "templates", url, sha), sha)

    assert gitdir == cache
    assert clones == [url]
    assert cwds and all(cwd == cache for cwd in cwds)


def test_refuses_to_downgrade_with_an_older_fstack(repo, tmp_path, capsys):
    v1 = git(repo, "rev-parse", "HEAD")
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    project = new_project(tmp_path)
    git(repo, "checkout", "-q", v1)  # the installed fstack is now older than the project

    assert cli.main(["update", str(project)]) == 1
    assert "uv tool upgrade fstack" in capsys.readouterr().err
    assert (project / "README.md").read_text(encoding="utf-8") == "# Demo App\n\nv2\n"
    assert git(project, "status", "--porcelain") == ""


def test_missing_revision_in_a_local_checkout_says_to_pull(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    data = meta(project) | {"commit": "1" * 40}
    commit(project, "from a newer fstack", {".fstack.json": json.dumps(data)})

    assert cli.main(["update", str(project)]) == 1
    assert "pull it first" in capsys.readouterr().err


def test_leaves_files_git_does_not_track_alone(repo, tmp_path):
    project = new_project(tmp_path)
    commit(project, "ignore local files", {".gitignore": "local.txt\n"})
    (project / "local.txt").write_text("mine\n", encoding="utf-8", newline="\n")
    template_commit(repo, {"local.txt": "from the template\n"})

    assert cli.main(["update", str(project)]) == 0
    assert (project / "local.txt").read_text(encoding="utf-8") == "mine\n"


def test_ignored_template_files_never_reach_projects(repo, tmp_path):
    commit(repo, "ignore local template files", {".gitignore": f"{FULL}/secret.local\n"})
    (repo / FULL / "secret.local").write_text("not for projects\n", encoding="utf-8", newline="\n")
    project = new_project(tmp_path)
    assert not (project / "secret.local").exists()

    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    assert cli.main(["update", str(project)]) == 0  # an ignored file doesn't make the template dirty
    assert not (project / "secret.local").exists()


def test_unreadable_scaffold_commit_is_an_error(repo, tmp_path, monkeypatch, capsys):
    project = new_project(tmp_path)
    monkeypatch.setattr("fstack.update.extract", lambda *args: False)

    assert cli.main(["update", str(project)]) == 1
    assert "couldn't read the scaffold commit" in capsys.readouterr().err


def guard_unpacking(monkeypatch, dest: Path) -> None:
    """From here on, a link made, or a file opened outside `dest`, fails the test."""
    real_open = tarfile.bltn_open

    def no_link(*args, **kwargs):
        pytest.fail(f"a link was made: {args}")

    def inside_only(path, *args, **kwargs):
        if dest.resolve() not in Path(path).resolve().parents:
            pytest.fail(f"{path} was opened, outside {dest}")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(os, "symlink", no_link)
    monkeypatch.setattr(os, "link", no_link)
    monkeypatch.setattr(tarfile, "bltn_open", inside_only)


def unpacked(dest: Path) -> list[str]:
    return sorted(p.relative_to(dest).as_posix() for p in dest.rglob("*"))


def entry(name: str, kind: bytes = tarfile.REGTYPE, linkname: str = "") -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.type, info.linkname, info.size = kind, linkname, 1 if kind == tarfile.REGTYPE else 0
    return info


def crafted_archive(monkeypatch, *members: tarfile.TarInfo) -> None:
    """`git archive` answers with `members`, as a crafted tree in a cloned project could make it."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for info in members:
            tar.addfile(info, io.BytesIO(b"x") if info.isfile() else None)
    done = subprocess.CompletedProcess([], 0, buf.getvalue(), b"")
    monkeypatch.setattr("fstack.source.subprocess.run", lambda *args, **kwargs: done)


@posix_only
def test_extract_unpacks_folders_and_files_only(tmp_path, monkeypatch):
    # A cloned project writes its own scaffold commit. On Python 3.12 before 3.12.11 and 3.13
    # before 3.13.4 a chain of its symlinks gets past tarfile's `data` filter and writes
    # anywhere (CVE-2025-4517): no link is unpacked, wherever it points.
    project = tmp_path / "project"
    write(project, {"README.md": "hi\n", "app/main.py": "x = 1\n"})
    (project / "inside").symlink_to("README.md")
    (project / "up").symlink_to(Path("..", "..", "outside"))
    (project / "absolute").symlink_to(tmp_path / "outside")
    git(tmp_path, "init", "-q", "-b", "main", str(project))
    sha = commit(project, "chore: scaffold x from fstack 0.1.0")
    dest = tmp_path / "unpacked"
    guard_unpacking(monkeypatch, dest)

    assert extract(project, sha, dest)
    assert unpacked(dest) == ["README.md", "app", "app/main.py"]
    assert not (tmp_path / "outside").exists()


@pytest.mark.parametrize("kind", [tarfile.SYMTYPE, tarfile.LNKTYPE])
def test_extract_unpacks_no_link_a_later_path_could_go_through(tmp_path, monkeypatch, kind):
    crafted_archive(monkeypatch, entry("link", kind, "../outside"), entry("link/escape"), entry("ok.txt"))
    dest = tmp_path / "unpacked"
    guard_unpacking(monkeypatch, dest)

    assert extract(tmp_path, "HEAD", dest)
    assert unpacked(dest) == ["link", "link/escape", "ok.txt"]
    assert (dest / "link").is_dir() and not (dest / "link").is_symlink()
    assert not (tmp_path / "outside").exists()


@pytest.mark.parametrize("name", ["../escape", "a/../../escape", "/escape"])
def test_extract_refuses_a_name_that_leads_outside(tmp_path, monkeypatch, name):
    crafted_archive(monkeypatch, entry("ok.txt"), entry(name))
    dest = tmp_path / "unpacked"
    guard_unpacking(monkeypatch, dest)

    with pytest.raises(FstackError, match="leads outside the folder it's unpacked in"):
        extract(tmp_path, "HEAD", dest)
    assert unpacked(dest) == [] and not list(tmp_path.rglob("escape"))


def test_pm_version_is_frozen_per_project(repo, tmp_path, monkeypatch):
    project = new_project(tmp_path)
    for module in ("fstack.answers.tool_version", "fstack.doctor.tool_version"):
        monkeypatch.setattr(module, lambda tool: "9.9.9")
    template_commit(repo, {"frontend/package.json": TEMPLATE["frontend/package.json"].replace("}", '  "x": 1\n}')})

    assert cli.main(["update", str(project)]) == 0
    package = (project / "frontend/package.json").read_text(encoding="utf-8")
    assert '"packageManager": "bun@1.2.3"' in package and '"x": 1' in package


@posix_only
def test_keeps_an_executable_bit_the_project_added(repo, tmp_path):
    project = new_project(tmp_path)
    (project / "scripts/tool.sh").chmod(0o755)
    commit(project, "make tool.sh executable")
    template_commit(repo, {"scripts/tool.sh": "#!/bin/sh\necho fstack-starter v2\n"})

    assert cli.main(["update", str(project)]) == 0
    assert (project / "scripts/tool.sh").read_text(encoding="utf-8") == "#!/bin/sh\necho demo-app v2\n"
    assert (project / "scripts/tool.sh").stat().st_mode & 0o111


def test_title_with_backslashes_renders_literally(repo, tmp_path):
    project = new_project(tmp_path, "rnd", "--title", r"R\D \g<0> Hub")
    assert (project / "README.md").read_text(encoding="utf-8").startswith("# R\\D \\g<0> Hub\n")
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# R\\D \\g<0> Hub\n\nv2\n"


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("accent", "red", "isn't a hex color"),
        ("pm", "npm", "must be one of"),
        ("api_port", 0, "isn't a port"),
        ("title", "Demo\x1b[8m App", "has control characters"),
        ("title", "Demo\nApp", "has control characters"),
        ("title", "Demo\u202eppA", "has control characters"),  # a bidi override
    ],
)
def test_rejects_a_malformed_fstack_json(repo, tmp_path, capsys, field, value, message):
    project = new_project(tmp_path)
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {field: value})})

    assert cli.main(["update", str(project)]) == 1
    out, err = capsys.readouterr()
    assert message in err and "\x1b" not in out + err


def test_template_rename_carries_project_edits(repo, tmp_path):
    project = new_project(tmp_path)
    commit(project, "edit page", {"frontend/src/page.tsx": PAGE.replace("line1 = 1", "line1 = 'project'")})
    moved = PAGE.replace("line6 = 6", "line6 = 'template'")
    template_commit(repo, {"frontend/src/page.tsx": None, "frontend/src/pages/home.tsx": moved})

    assert cli.main(["update", str(project)]) == 0
    assert not (project / "frontend/src/page.tsx").exists()
    home = (project / "frontend/src/pages/home.tsx").read_text(encoding="utf-8")
    assert "line1 = 'project'" in home and "line6 = 'template'" in home


def test_dirty_template_needs_allow_dirty(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    (repo / FULL / "README.md").write_text("# Fstack Starter\n\nwork in progress\n", encoding="utf-8", newline="\n")

    assert cli.main(["update", str(project)]) == 1
    assert "--allow-dirty" in capsys.readouterr().err
    assert cli.main(["update", str(project), "--allow-dirty"]) == 0
    assert meta(project)["dirty"] is True


def test_first_update_starts_from_the_exact_scaffold(repo, tmp_path):
    # Made from uncommitted template changes that were later thrown away: the scaffold
    # commit still knows them, so the update takes them back out.
    (repo / FULL / "README.md").write_text("# Fstack Starter\n\nexperiment\n", encoding="utf-8", newline="\n")
    project = new_project(tmp_path)
    assert meta(project)["dirty"] is True
    git(repo, "checkout", "--", f"{FULL}/README.md")
    template_commit(repo, {"backend/app/config.py": CONFIG + "more = 1\n"})

    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == rendered(TEMPLATE["README.md"])
    assert "dirty" not in meta(project)


def test_new_from_another_template_keeps_only_its_answers(repo, tmp_path, capsys):
    dest = tmp_path / "svc"
    args = ["new", "Demo Svc", "--template", "lite", "--dir", str(dest), "--no-install", "--api-port", "8100"]
    assert cli.main([*args, "--web-port", "5200"]) == 0
    assert "doesn't use --web-port" in capsys.readouterr().out
    assert meta(dest) == {
        "fstack": __version__,
        "commit": git(repo, "rev-parse", "HEAD"),
        "template": "lite",
        "name": "demo-svc",
        "title": "Demo Svc",
        "api_port": 8100,
    }
    assert sorted(git(dest, "ls-files").split()) == [".fstack.json", "Makefile", "README.md", "backend/app/config.py"]
    # Tokens for answers the template doesn't ask stay as they are.
    assert (dest / "README.md").read_text(encoding="utf-8") == "# Demo Svc API\n\nmake api  # :8100, CORS for :5710\n"


def test_unknown_template_is_refused(repo, tmp_path, capsys):
    with pytest.raises(SystemExit):
        cli.main(["new", "x", "--template", "nope", "--dir", str(tmp_path / "x")])
    assert "invalid choice" in capsys.readouterr().err

    project = new_project(tmp_path)
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {"template": "gone"})})
    assert cli.main(["update", str(project)]) == 1
    assert "no template 'gone'" in capsys.readouterr().err


def test_update_follows_the_projects_own_template(repo, tmp_path):
    dest = tmp_path / "svc"
    assert cli.main(["new", "svc", "-t", "lite", "--dir", str(dest), "--no-install", "--api-port", "8100"]) == 0
    commit(dest, "work", {"backend/app/config.py": CONFIG.replace("setting_1 = 1", "setting_1 = 'mine'")})
    template_commit(repo, {"backend/app/config.py": CONFIG + "api_only = True\n"}, where=API)
    template_commit(repo, {"README.md": "# Fstack Starter\n\ndefault v2\n"})
    (repo / FULL / "README.md").write_text("# Fstack Starter\n\nwork in progress\n", encoding="utf-8", newline="\n")  # another template is dirty

    assert cli.main(["update", str(dest)]) == 0
    config = (dest / "backend/app/config.py").read_text(encoding="utf-8")
    assert "setting_1 = 'mine'" in config and config.endswith("api_only = True\n")
    assert (dest / "README.md").read_text(encoding="utf-8").startswith("# Svc API")  # the default template's README never applies
    assert meta(dest)["template"] == "lite" and "dirty" not in meta(dest)


def test_update_bridges_the_move_from_template_to_templates(repo, tmp_path):
    # Older fstack kept its one template at template/; a project made then still updates.
    git(repo, "mv", FULL, "template")
    old = commit(repo, "the old layout")
    names = Names("old-app", "old_app", "Old App")
    answers = Answers(names, 8300, 5300, "#2f3037", "bun", "1.2.3")
    project = tmp_path / "old"
    write_tree(render_tree(repo / "template", answers), project)
    data = answers.to_meta(load_template(repo, "template"), old)
    data.pop("template")  # written before templates had names
    (project / ".fstack.json").write_text(json.dumps(data), encoding="utf-8", newline="\n")
    git(project.parent, "init", "-q", "-b", "main", str(project))
    commit(project, "initial import")  # no scaffold commit: the base comes from fstack's history
    git(repo, "mv", "template", FULL)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nafter the move\n"})

    assert cli.main(["update", str(project)]) == 0
    assert (project / "README.md").read_text(encoding="utf-8") == "# Old App\n\nafter the move\n"
    assert meta(project)["template"] == "default"


def test_doctor_lists_the_templates(repo, capsys):
    (repo / API / "README.md").write_text("changed\n", encoding="utf-8", newline="\n")
    assert cli.main(["doctor"]) == 0
    out = capsys.readouterr().out
    assert "default      API and dashboard" in out
    assert "lite         API only (uncommitted changes)" in out


@posix_only
@pytest.mark.parametrize("case", ["file", "folder", "meta", "meta-elsewhere"])
def test_refuses_symlinks_that_lead_outside_the_project(repo, tmp_path, capsys, case):
    # A cloned project can point a tracked path at any file of whoever runs the update.
    project = new_project(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "bashrc").write_text("export SAFE=1\n", encoding="utf-8", newline="\n")
    (outside / "settings.json").write_text(json.dumps(meta(project)), encoding="utf-8", newline="\n")
    if case == "file":
        (project / "Makefile").unlink()
        (project / "Makefile").symlink_to(outside / "bashrc")
    elif case == "folder":
        shutil.rmtree(project / "scripts")
        (project / "scripts").symlink_to(outside)
    else:
        (project / ".fstack.json").unlink()
        (project / ".fstack.json").symlink_to(outside / ("created" if case == "meta" else "settings.json"))
    commit(project, "point outside")
    template_commit(repo, {"Makefile": TEMPLATE["Makefile"] + "# v2\n", "scripts/new-tool.sh": "#!/bin/sh\n"})
    before = {p.name: p.read_text(encoding="utf-8") for p in outside.iterdir()}

    assert cli.main(["update", str(project)]) == 1
    assert "leads outside the project" in capsys.readouterr().err
    assert {p.name: p.read_text(encoding="utf-8") for p in outside.iterdir()} == before
    assert git(project, "status", "--porcelain") == ""  # nothing written in the project either


@posix_only
def test_follows_symlinks_inside_the_project(repo, tmp_path):
    project = new_project(tmp_path)
    (project / "docs").mkdir()
    (project / "README.md").rename(project / "docs" / "README.md")
    (project / "README.md").symlink_to(Path("docs", "README.md"))
    (project / "scripts").rename(project / "tools")
    (project / "scripts").symlink_to("tools")
    (project / ".fstack.json").rename(project / "docs" / "fstack.json")
    (project / ".fstack.json").symlink_to(Path("docs", "fstack.json"))
    commit(project, "move things, keep links")
    readme = TEMPLATE["README.md"] + "\nmore\n"
    head = template_commit(repo, {"README.md": readme, "scripts/new-tool.sh": "#!/bin/sh\necho fstack-starter\n"})

    assert cli.main(["update", str(project)]) == 0
    assert all((project / p).is_symlink() for p in ["README.md", "scripts", ".fstack.json"])
    assert (project / "docs/README.md").read_text(encoding="utf-8") == rendered(readme)
    assert (project / "tools/new-tool.sh").read_text(encoding="utf-8") == "#!/bin/sh\necho demo-app\n"
    assert json.loads((project / "docs/fstack.json").read_text(encoding="utf-8"))["commit"] == head


@posix_only
@pytest.mark.parametrize("target", ["ignored", "outside", "git"])
def test_refuses_to_read_through_symlinks_to_untracked_files(repo, tmp_path, capsys, monkeypatch, target):
    # A cloned project can make a path the template moves a link to a secret: the move
    # would copy the secret into a new project file, for the next commit to publish.
    project = new_project(tmp_path)
    commit(project, "ignore the secret", {".gitignore": "secret.env\n"})
    secret = {
        "ignored": project / "secret.env",
        "outside": tmp_path / "outside" / "credentials",
        "git": project / ".git" / "config",
    }[target]
    if target != "git":
        secret.parent.mkdir(exist_ok=True)
        secret.write_text("APP_ACCESS_KEY=made-up-test-key\n", encoding="utf-8", newline="\n")
    (project / "frontend/src/page.tsx").unlink()
    (project / "frontend/src/page.tsx").symlink_to(secret)
    commit(project, "point page.tsx at the secret")
    template_commit(repo, {"frontend/src/page.tsx": None, "frontend/src/pages/home.tsx": PAGE + "export const moved = 1;\n"})
    entry = read_entry

    def guarded(path: Path):
        if path.resolve() == secret.resolve():
            pytest.fail(f"read {path}, which leads to {secret}")
        return entry(path)

    monkeypatch.setattr("fstack.update.read_entry", guarded)

    assert cli.main(["update", str(project)]) == 1
    assert "refusing to follow it" in capsys.readouterr().err
    assert not (project / "frontend/src/pages").exists()
    assert git(project, "status", "--porcelain") == ""  # nothing written in the project


@posix_only
def test_new_force_follows_symlinks_inside_the_folder(repo, tmp_path):
    dest = tmp_path / "demo"
    (dest / "docs").mkdir(parents=True)
    (dest / "README.md").symlink_to(Path("docs", "README.md"))

    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install", "--no-git", "--force"]) == 0
    assert (dest / "README.md").is_symlink()
    assert (dest / "docs/README.md").read_text(encoding="utf-8").startswith("# Demo App\n")


@posix_only
@pytest.mark.parametrize("link", ["Makefile", ".fstack.json", "backend/.env"])
def test_new_force_refuses_symlinks_that_lead_outside_the_folder(repo, tmp_path, capsys, link):
    template_commit(repo, {"backend/.env.example": "APP_ACCESS_KEY=\nAPP_ENCRYPTION_KEY=\n"})  # so `new` writes .env
    dest, outside = tmp_path / "demo", tmp_path / "outside"
    (dest / link).parent.mkdir(parents=True, exist_ok=True)
    outside.mkdir()
    (dest / link).symlink_to(outside / "created")  # dangling: following it would create the file there

    assert cli.main(["new", "Demo App", "--dir", str(dest), "--no-install", "--no-git", "--force"]) == 1
    assert "leads outside the project" in capsys.readouterr().err
    assert not any(outside.iterdir())
    if link != ".fstack.json":  # refused before the first file is written
        assert not (dest / "README.md").exists() and not (dest / META).exists()
