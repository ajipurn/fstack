"""Template sources: git repos besides fstack (a private one, say) listed in sources.toml.
`fstack new` finds templates across fstack and them, a source's overlay can sit on fstack's
templates, and `fstack update` rebuilds a project from both repos' histories. Each source
here is a bare repo in a tmp dir, never the network."""

import importlib.util
import json
import re
import shutil
from dataclasses import dataclass
from pathlib import Path

import pytest
from helpers import CONFIG, TEMPLATE, commit, git, meta, new_project, rendered, template_commit, write

from fstack import cli

EXTRA = {
    cli.MANIFEST: 'description = "default plus extras"\nextends = "default"\nnext = [["make extra", ""]]\n',
    "backend/app/extra.py": 'NAME = "Fstack Starter"\nURL = "http://127.0.0.1:8710"\n',
    "fstack-append/README.md": "## Extra\n",
}
SOLO = {
    cli.MANIFEST: 'description = "a standalone private template"\nanswers = ["api_port"]\n',
    "Makefile": "API_PORT ?= 8710\n",
    "README.md": "# Fstack Starter solo\n",
}
PLUS = {
    cli.MANIFEST: 'description = "default plus plus"\nextends = "default"\n',
    "backend/app/plus.py": "plus = 1\n",
}


@dataclass
class Remote:
    """A source repo: a bare repo (what sources.toml points at) and a checkout that pushes to it."""

    bare: Path
    work: Path

    @property
    def url(self) -> str:
        return self.bare.as_uri()

    def push(self, files: dict[str, str | None], where: str = "", message: str = "template change") -> str:
        sha = commit(self.work, message, {f"{where}{k}": v for k, v in files.items()})
        git(self.work, "push", "-q", "origin", "HEAD:main")
        return sha


def configure(tmp_path: Path, *entries: dict[str, str]) -> Path:
    lines = []
    for entry in entries:
        lines += ["[[source]]", *(f"{key} = {json.dumps(value)}" for key, value in entry.items()), ""]
    path = tmp_path / "config" / "fstack" / "sources.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    return path


@pytest.fixture
def private(tmp_path) -> Remote:
    """A source with an overlay on fstack's default (extra) and a standalone template (solo)."""
    bare, work = tmp_path / "private.git", tmp_path / "private"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(bare))
    git(tmp_path, "clone", "-q", bare.as_uri(), str(work))
    remote = Remote(bare, work)
    write(work, {f"templates/extra/{k}": v for k, v in EXTRA.items()} | {f"templates/solo/{k}": v for k, v in SOLO.items()})
    remote.push({}, message="private templates")
    return remote


@pytest.fixture
def sourced(tmp_path, repo, private) -> Remote:
    """fstack's checkout and the private source, by URL, in sources.toml."""
    configure(tmp_path, {"name": "private", "url": private.url})
    return private


def new_from(tmp_path: Path, template: str) -> Path:
    return new_project(tmp_path, "Demo App", "-t", template)


def read(project: Path, rel: str) -> str:
    return (project / rel).read_text(encoding="utf-8")


EXTRA_PY = 'NAME = "Demo App"\nURL = "http://127.0.0.1:8100"\n'


# ── fstack new ───────────────────────────────────────────────────────────────


def test_new_renders_a_source_overlay_on_fstacks_template(repo, sourced, tmp_path, capsys):
    project = new_from(tmp_path, "extra")

    assert read(project, "backend/app/extra.py") == EXTRA_PY
    assert read(project, "README.md") == rendered(TEMPLATE["README.md"]) + "\n## Extra\n"
    assert read(project, "backend/app/config.py") == CONFIG
    assert not (project / "templates").exists() and not (project / cli.MANIFEST).exists()
    assert meta(project) == {
        "fstack": cli.__version__,
        "commit": git(repo, "rev-parse", "HEAD"),
        "source": {"url": sourced.url, "commit": git(sourced.work, "rev-parse", "HEAD")},
        "template": "extra",
        "name": "demo-app",
        "title": "Demo App",
        "api_port": 8100,
        "web_port": 5200,
        "accent": "#ffbe25",
        "pm": "bun",
        "pm_version": "1.2.3",
    }
    out = capsys.readouterr().out
    assert "extra on default (source private)" in out and "make extra" in out


def test_new_renders_a_standalone_source_template(repo, sourced, tmp_path, capsys):
    dest = tmp_path / "solo"
    assert cli.main(["new", "Demo App", "-t", "solo", "--dir", str(dest), "--no-install", "--api-port", "8100"]) == 0
    assert read(dest, "README.md") == "# Demo App solo\n" and read(dest, "Makefile") == "API_PORT ?= 8100\n"
    assert meta(dest)["source"] == {"url": sourced.url, "commit": git(sourced.work, "rev-parse", "HEAD")}


def test_new_still_defaults_to_fstacks_own_templates(repo, sourced, tmp_path):
    project = new_project(tmp_path)
    assert "source" not in meta(project) and not (project / "backend/app/extra.py").exists()


def test_a_name_in_two_places_is_an_error_that_names_both(repo, sourced, tmp_path, capsys):
    sourced.push({cli.MANIFEST: 'description = "the private lite"\n'}, where="templates/lite/")

    assert cli.main(["new", "x", "-t", "lite", "--dir", str(tmp_path / "x"), "--no-install"]) == 1
    err = capsys.readouterr().err
    assert f"template 'lite' is in fstack ({repo / 'templates/lite'}) and in source private ({sourced.url}): rename one" in err
    assert not (tmp_path / "x").exists()

    assert cli.main(["doctor"]) == 0
    out = capsys.readouterr().out
    assert "    lite         API only (also in source private: rename one)\n" in out
    assert "    lite         the private lite (also in fstack: rename one)\n" in out
    new_project(tmp_path)  # the names that don't clash still work


def test_a_source_overlay_on_an_fstack_overlay(repo, sourced, tmp_path):
    template_commit(repo, PLUS, where="templates/plus")
    deep = {cli.MANIFEST: 'extends = "plus"\n', "backend/app/plus.py": "plus = 'private'\n", "fstack-append/README.md": "## Deep\n"}
    sourced.push(deep, where="templates/deep/")

    template = cli.load_catalog().template("deep")
    assert [(t.name, t.source) for t in template.layers] == [("default", "fstack"), ("plus", "fstack"), ("deep", "private")]
    project = new_from(tmp_path, "deep")
    assert read(project, "backend/app/plus.py") == "plus = 'private'\n"
    assert read(project, "README.md").endswith("\n## Deep\n")

    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    template_commit(repo, {"backend/app/more.py": "more = 1\n"}, where="templates/plus")
    assert cli.main(["update", str(project)]) == 0
    assert read(project, "README.md") == "# Demo App\n\nv2\n\n## Deep\n"
    assert read(project, "backend/app/more.py") == "more = 1\n"
    assert read(project, "backend/app/plus.py") == "plus = 'private'\n"


def test_a_source_overlay_finds_its_base_in_its_own_repo_first(repo, sourced, tmp_path):
    own = {cli.MANIFEST: 'description = "private base"\n', "README.md": "# Fstack Starter private base\n"}
    sourced.push(own, where="templates/base2/")
    sourced.push({cli.MANIFEST: 'extends = "base2"\n', "fstack-append/README.md": "## On it\n"}, where="templates/top/")
    sourced.push({cli.MANIFEST: 'extends = "gone"\n'}, where="templates/broken/")

    catalog = cli.load_catalog()
    assert [(t.name, t.source) for t in catalog.template("top").layers] == [("base2", "private"), ("top", "private")]
    with pytest.raises(cli.FstackError, match=re.escape("templates/broken/fstack-template.toml in source private extends 'gone', which neither source private nor fstack has")):
        catalog.template("broken")


# ── fstack update ────────────────────────────────────────────────────────────


def test_update_merges_changes_from_both_repos(repo, sourced, tmp_path, capsys):
    project = new_from(tmp_path, "extra")
    commit(project, "work", {"backend/app/config.py": CONFIG.replace("setting_1 = 1", "setting_1 = 'mine'")})
    fstack_v2 = template_commit(repo, {"backend/app/config.py": CONFIG + "base = 2\n"})
    source_v2 = sourced.push({"backend/app/extra.py": EXTRA["backend/app/extra.py"] + "V = 2\n"}, where="templates/extra/")

    assert cli.main(["update", str(project)]) == 0
    out = capsys.readouterr().out
    assert f"+ private ({source_v2[:7]})" in out
    config = read(project, "backend/app/config.py")
    assert "setting_1 = 'mine'" in config and config.endswith("base = 2\n")
    assert read(project, "backend/app/extra.py") == EXTRA_PY + "V = 2\n"
    assert meta(project)["commit"] == fstack_v2
    assert meta(project)["source"] == {"url": sourced.url, "commit": source_v2}
    commit(project, "chore: update from fstack")

    # The next update rebuilds its base from both histories as they were at those commits.
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv3\n"})
    source_v3 = sourced.push({"fstack-append/README.md": "## Extra v3\n"}, where="templates/extra/")
    assert cli.main(["update", str(project)]) == 0
    assert read(project, "README.md") == "# Demo App\n\nv3\n\n## Extra v3\n"
    assert read(project, "backend/app/extra.py") == EXTRA_PY + "V = 2\n"
    assert "setting_1 = 'mine'" in read(project, "backend/app/config.py")
    assert meta(project)["source"]["commit"] == source_v3
    assert git(project, "diff", "--name-only").splitlines() == [".fstack.json", "README.md"]


def test_update_reads_old_manifests_leniently_across_repos(repo, sourced, tmp_path):
    # The source overlay's manifest once had a key that's refused now: its projects still update.
    project = new_from(tmp_path, "extra")
    old = sourced.push({cli.MANIFEST: EXTRA[cli.MANIFEST] + 'answers = ["api_port"]\n'}, where="templates/extra/")
    data = meta(project) | {"source": {"url": sourced.url, "commit": old}}
    commit(project, "from that revision", {".fstack.json": json.dumps(data)})
    sourced.push({cli.MANIFEST: EXTRA[cli.MANIFEST]}, where="templates/extra/")
    sourced.push({"fstack-append/README.md": "## Extra v2\n"}, where="templates/extra/")

    assert cli.main(["update", str(project)]) == 0
    assert read(project, "README.md").endswith("\n## Extra v2\n")


def test_an_old_fstack_json_updates_without_reading_any_source(repo, tmp_path):
    project = new_project(tmp_path)
    data = meta(project)
    assert "source" not in data
    configure(tmp_path, {"name": "gone", "url": (tmp_path / "nowhere.git").as_uri()})  # unreachable, and never fetched
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project)]) == 0
    assert read(project, "README.md") == "# Demo App\n\nv2\n"
    assert "source" not in meta(project)


def test_update_needs_the_projects_source_in_sources_toml(repo, sourced, tmp_path, capsys):
    project = new_from(tmp_path, "extra")
    (tmp_path / "config/fstack/sources.toml").unlink()

    assert cli.main(["update", str(project)]) == 1
    err = capsys.readouterr().err
    assert f"this project's template comes from {sourced.url}, which isn't in" in err and "add it as a [[source]]" in err


def test_another_spelling_of_the_same_repo_is_the_same_source(repo, sourced, tmp_path):
    project = new_from(tmp_path, "extra")
    configure(tmp_path, {"name": "renamed", "url": sourced.url + "/"})  # a teammate's own name and spelling
    sourced.push({"backend/app/extra.py": "v2\n"}, where="templates/extra/")

    assert cli.main(["update", str(project)]) == 0
    assert read(project, "backend/app/extra.py") == "v2\n"
    assert meta(project)["source"]["url"] == sourced.url  # as the project spelled it


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("git@github.com:acme/templates.git", "https://github.com/acme/templates"),
        ("ssh://git@github.com/acme/templates.git", "https://user@GitHub.com/acme/templates/"),
        ("file:///srv/templates.git", "/srv/templates"),
    ],
)
def test_repo_spellings(a, b):
    assert cli._repo_id(a) == cli._repo_id(b)
    assert cli._repo_id("git@github.com:acme/templates") != cli._repo_id("git@github.com:acme/other")


def test_an_unreachable_source_fails_update_clearly(repo, sourced, tmp_path, capsys):
    project = new_from(tmp_path, "extra")
    shutil.move(sourced.bare, tmp_path / "moved.git")  # no access any more (the cache still has the history)

    assert cli.main(["update", str(project)]) == 1
    err = capsys.readouterr().err
    assert f"can't fetch source private from {sourced.url}" in err
    assert f"check that your git credentials can read it (git ls-remote {sourced.url})" in err
    assert git(project, "status", "--porcelain") == ""


def test_an_unreachable_source_leaves_new_its_other_templates(repo, tmp_path, capsys):
    missing = (tmp_path / "missing.git").as_uri()
    configure(tmp_path, {"name": "private", "url": missing})

    new_project(tmp_path)
    out = capsys.readouterr().out
    assert f"source private left out: can't fetch source private from {missing}" in out
    assert cli.main(["new", "x", "-t", "extra", "--dir", str(tmp_path / "x"), "--no-install"]) == 1
    assert "no template 'extra' (fstack has default, lite; source private can't be read)" in capsys.readouterr().err
    assert cli.main(["doctor"]) == 1
    assert f"source private: can't fetch source private from {missing}" in capsys.readouterr().out


def test_refuses_a_source_older_than_the_project(repo, sourced, tmp_path, capsys):
    git(sourced.work, "push", "-q", "origin", "HEAD:refs/heads/stable")
    sourced.push({"backend/app/extra.py": "v2\n"}, where="templates/extra/")
    project = new_from(tmp_path, "extra")
    configure(tmp_path, {"name": "private", "url": sourced.url, "ref": "stable"})  # behind the project

    assert cli.main(["update", str(project)]) == 1
    err = capsys.readouterr().err
    assert "source private (" in err and "is older than this project's template" in err and "check its ref in" in err


def test_a_ref_picks_the_branch(repo, sourced, tmp_path):
    git(sourced.work, "push", "-q", "origin", "HEAD:refs/heads/stable")
    sourced.push({"backend/app/extra.py": "unreleased\n"}, where="templates/extra/")
    configure(tmp_path, {"name": "private", "url": sourced.url, "ref": "stable"})

    project = new_from(tmp_path, "extra")
    assert read(project, "backend/app/extra.py") == EXTRA_PY
    assert meta(project)["source"]["commit"] == git(sourced.work, "rev-parse", "HEAD~1")


# ── a source in a local checkout ─────────────────────────────────────────────


def test_a_local_checkout_renders_as_it_is_and_records_its_origin(repo, private, tmp_path, capsys):
    configure(tmp_path, {"name": "private", "url": str(private.work)})
    write(private.work, {"templates/extra/backend/app/extra.py": "work in progress\n"})

    project = new_from(tmp_path, "extra")
    assert read(project, "backend/app/extra.py") == "work in progress\n"
    data = meta(project)
    assert data["source"] == {"url": private.url, "commit": git(private.work, "rev-parse", "HEAD")} and data["dirty"] is True
    assert "the extra template has uncommitted changes (noted in .fstack.json): commit them in source private" in capsys.readouterr().out

    # Committed but not pushed: the checkout is the source's history.
    git(private.work, "checkout", "-q", "--", ".")
    local = commit(private.work, "local", {"templates/extra/backend/app/extra.py": "committed\n"})
    assert cli.main(["update", str(project)]) == 0
    assert read(project, "backend/app/extra.py") == "committed\n"
    assert meta(project)["source"]["commit"] == local


def test_update_refuses_a_dirty_local_source_without_allow_dirty(repo, private, tmp_path, capsys):
    configure(tmp_path, {"name": "private", "url": str(private.work)})
    project = new_from(tmp_path, "extra")
    write(private.work, {"templates/extra/backend/app/extra.py": "work in progress\n"})

    assert cli.main(["update", str(project)]) == 1
    assert "extra template has uncommitted changes in source private" in capsys.readouterr().err


# ── sources.toml ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("[[source]]\nname = 'fstack'\nurl = 'x'\n", "name 'fstack' must be a slug"),
        ("[[source]]\nname = 'Private'\nurl = 'x'\n", "name 'Private' must be a slug"),
        ("[[source]]\nname = 'a'\n", "url None must be a git URL"),
        ("[[source]]\nname = 'a'\nurl = '-oProxyCommand=x'\n", "must be a git URL"),
        ("[[source]]\nname = 'a'\nurl = 'x'\nbranch = 'main'\n", "unknown key 'branch'"),
        ("[[source]]\nname = 'a'\nurl = '/tmp/x'\nref = 'main'\n", "ref is for a git URL"),
        ("[[source]]\nname = 'a'\nurl = 'git@h:x'\n[[source]]\nname = 'a'\nurl = 'git@h:y'\n", "two sources are called a"),
        ("[sources]\na = 'x'\n", "expected [[source]] tables"),
        ("[[source]\n", "is malformed"),
    ],
)
def test_a_malformed_sources_toml_is_an_error(repo, tmp_path, capsys, text, message):
    path = configure(tmp_path)
    path.write_text(text, encoding="utf-8")
    assert cli.main(["new", "x", "--dir", str(tmp_path / "x"), "--no-install"]) == 1
    err = capsys.readouterr().err
    assert str(path) in err and message in err


def test_a_local_source_must_be_a_checkouts_root(repo, private, tmp_path, capsys):
    configure(tmp_path, {"name": "private", "url": str(private.work / "templates")})
    assert cli.main(["new", "x", "-t", "extra", "--dir", str(tmp_path / "x"), "--no-install"]) == 1
    assert "isn't the root of its git repository" in capsys.readouterr().out


def test_doctor_lists_each_sources_templates(repo, sourced, capsys):
    assert cli.main(["doctor"]) == 0
    out = capsys.readouterr().out
    head = git(sourced.work, "rev-parse", "HEAD")
    assert f"  source private: {sourced.url} @ {head[:7]}\n" in out
    assert "    extra        default plus extras (extends default)\n" in out
    assert "    solo         a standalone private template\n" in out


# ── fstack template add --to ─────────────────────────────────────────────────


def test_template_add_writes_into_a_source_checkout(repo, private, tmp_path, capsys):
    configure(tmp_path, {"name": "private", "url": str(private.work)})
    project = new_project(tmp_path)

    assert cli.main(["template", "add", "client", "--from", str(project), "--to", "private"]) == 0
    assert (private.work / "templates/client" / cli.MANIFEST).is_file()
    assert not (repo / "templates/client").exists()  # never in fstack's repository
    assert f"git -C {private.work} add templates/client" in capsys.readouterr().out
    assert cli.load_catalog().template("client").source == "private"


def test_template_add_refuses_a_url_source_or_a_taken_name(repo, sourced, tmp_path, capsys):
    project = new_project(tmp_path)
    assert cli.main(["template", "add", "client", "--from", str(project), "--to", "private"]) == 1
    assert "source private is a URL" in capsys.readouterr().err
    assert cli.main(["template", "add", "client", "--from", str(project), "--to", "nope"]) == 1
    assert "--to 'nope' isn't a source (your sources: private)" in capsys.readouterr().err
    assert cli.main(["template", "add", "extra", "--from", str(project)]) == 1  # into fstack, but the source has it
    assert "source private already has a template 'extra'" in capsys.readouterr().err


# ── scripts/overlay.py ───────────────────────────────────────────────────────

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "overlay.py"
_spec = importlib.util.spec_from_file_location("overlay_script_sources", SCRIPT)
overlay_script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(overlay_script)


def test_the_overlay_script_renders_a_source_overlay(repo, private, tmp_path, capsys):
    configure(tmp_path, {"name": "private", "url": str(private.work)})
    write(private.work, {"templates/extra/backend/app/extra.py": "uncommitted\n"})
    dest = tmp_path / "materialised"

    assert overlay_script.main(["extra", "--dest", str(dest)]) == 0
    assert read(dest, "backend/app/extra.py") == "uncommitted\n"
    assert read(dest, "README.md") == TEMPLATE["README.md"] + "\n## Extra\n"  # the starter tokens stay
    assert read(dest, "backend/app/config.py") == CONFIG
    out = capsys.readouterr().out
    assert "extra on its base" in out and "as you run templates/default/ (CONTRIBUTING.md)" in out

    assert overlay_script.main(["solo", "--dest", str(tmp_path / "y")]) == 1
    assert f"solo isn't an overlay: it runs in place, in {private.work / 'templates/solo'}/" in capsys.readouterr().err
