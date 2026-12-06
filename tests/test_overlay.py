"""Overlay templates (`extends`): a template rendered on top of another. A project made from
one gets both, `fstack update` brings it changes from either, and older bases are rebuilt
from the manifests they had."""

import hashlib
import importlib.util
import re
import sys
from pathlib import Path

import pytest
import template_rules as rules
from helpers import CONFIG, FULL, TEMPLATE, commit, git, meta, new_project, rendered, template_commit, write

from fstack import cli, merge

PLUS = "templates/plus"
BASE_DEPS = '    "fastapi>=0.1,<1",\n    "httpx>=0.28,<1",\n    "Pydantic_Settings>=2,<3",\n'
PYPROJECT = f"""[project]
name = "fstack-starter-api"
version = "0.1.0"
dependencies = [
{BASE_DEPS}]

[dependency-groups]
dev = ["pytest>=9"]
"""
PLUS_MANIFEST = """description = "API, dashboard and plus"
extends = "default"
next = [["make plus", "plus on :{api_port}"]]

[deps]
python = ["openpyxl>=3.1,<4", "pydantic-settings>=9"]
"""
PLUS_FILES = {
    cli.MANIFEST: PLUS_MANIFEST,
    "backend/app/plus.py": 'NAME = "Fstack Starter"\nDB = "fstack_starter"\nURL = "http://127.0.0.1:8710"\n',
    "fstack-append/README.md": "## Plus\n\nFstack Starter plus on :8710\n",
}
OPENPYXL = '    "openpyxl>=3.1,<4",\n'  # pydantic-settings is the base's already: skipped
XLSXWRITER = '    "xlsxwriter>=3.2,<4",\n'
MARKER = "    # ^ from the plus template. Keep this line: fstack update merges what you add below it.\n"
RICH = '    "rich>=13",\n'
WITH_XLSXWRITER = PLUS_MANIFEST.replace('"pydantic-settings>=9"]', '"pydantic-settings>=9", "xlsxwriter>=3.2,<4"]')
FRAGMENT = "\n## Plus\n\nDemo App plus on :8100\n"
ANSWERS = cli.Answers(cli.Names("demo-app", "demo_app", "Demo App"), 8100, 5200, "#ffbe25", "bun", "1.2.3")
SHIPPED = cli.templates_root()  # the real templates (the `repo` fixture swaps the root for its own)


@pytest.fixture
def plus(repo) -> str:
    """templates/plus on templates/default, which gets a backend/pyproject.toml first."""
    template_commit(repo, {"backend/pyproject.toml": PYPROJECT})
    return template_commit(repo, PLUS_FILES, where=PLUS)


def new_plus(tmp_path: Path, *extra: str) -> Path:
    return new_project(tmp_path, "Demo App", "--template", "plus", *extra)


def pyproject(dependencies: str) -> str:
    """A project's backend/pyproject.toml with these dependency lines."""
    return PYPROJECT.replace("fstack-starter", "demo-app").replace(BASE_DEPS, dependencies)


def read(project: Path, rel: str) -> str:
    return (project / rel).read_text(encoding="utf-8")


def uv_add(project: Path, line: str) -> str:
    """The project's backend/pyproject.toml as `uv add` leaves it: `line` last in
    `dependencies`, below the marker (uv keeps a trailing comment where it is)."""
    return read(project, cli.PYPROJECT).replace("]\n\n[dependency-groups]", f"{line}]\n\n[dependency-groups]", 1)


def legacy_render(src: Path, answers: cli.Answers, only: frozenset[str] | None) -> merge.Tree:
    """render_tree as it was before overlays: one template renders byte for byte the same."""
    replacements, tree = answers.replacements(), {}
    for rel in cli.template_files(src):
        key = rel.as_posix()
        if key == cli.MANIFEST or (only is not None and key not in only):
            continue
        entry = cli._entry(src / rel)
        text = cli._text(key, entry.data)
        if text is not None:
            for pattern, value in replacements:
                text = pattern.sub(value, text)
            entry = merge.Entry(text.encode("utf-8"), entry.executable)
        tree[key] = entry
    cli.set_package_manager(tree, answers)
    return tree


# ── the manifest ─────────────────────────────────────────────────────────────


def test_an_overlay_asks_and_runs_what_its_base_does_then_its_own(repo, plus):
    write(repo, {f"{FULL}/{cli.MANIFEST}": TEMPLATE[cli.MANIFEST] + 'update = [{ paths = ["x"], run = "base hint" }]\n'})
    own = 'install = [{ dir = "backend", run = "uv run plus" }]\nupdate = [{ paths = ["y"], run = "plus hint" }]\n'
    write(repo, {f"{PLUS}/{cli.MANIFEST}": own + PLUS_MANIFEST})
    template = cli.load_template(repo / "templates", "plus")
    default = cli.load_template(repo / "templates", "default")

    assert template.layers == (default, template) and default.layers == (default,)
    assert template.asks == default.asks == ("api_port", "web_port", "accent", "pm")
    assert template.install == (*default.install, ("backend", "uv run plus"))
    assert template.next == (*default.next, ("make plus", "plus on :{api_port}"))
    assert template.update == ((("x",), "base hint", ""), (("y",), "plus hint", ""))
    assert template.description == "API, dashboard and plus"
    assert template.python == ("openpyxl>=3.1,<4", "pydantic-settings>=9")


@pytest.mark.parametrize(
    ("manifest", "message"),
    [
        ('extends = "default"\nanswers = ["api_port"]\n', "an overlay asks what its base asks: remove `answers`"),
        ('extends = "gone"\n', "templates/plus/fstack-template.toml extends 'gone', which this fstack doesn't have"),
        ('extends = "plus"\n', "a template can't extend itself"),
        ('extends = "../default"\n', "extends '../default' isn't a template name"),
        ('extends = ["default"]\n', "isn't a template name"),
        ('description = "x"\n\n[deps]\npython = ["openpyxl"]\n', "[deps] is for overlays"),
        ('extends = "default"\n\n[deps]\njs = { left-pad = "^1" }\n', "[deps] js isn't supported yet"),
        ('extends = "default"\n\n[deps]\npython = "openpyxl"\n', "[deps] python must be a list"),
        ('extends = "default"\n\n[deps]\npython = ["-openpyxl"]\n', "'-openpyxl' isn't a requirement"),
        ('extends = "default"\n\n[deps]\npython = [\'openpyxl"\']\n', "isn't a requirement"),
        ('extends = "default"\n\n[deps]\npython = ["openpyxl", "OpenPyXL>=3"]\n', "lists openpyxl twice"),
    ],
)
def test_refuses_a_malformed_overlay(repo, plus, manifest, message):
    write(repo, {f"{PLUS}/{cli.MANIFEST}": manifest})
    with pytest.raises(cli.FstackError, match=re.escape(message)):
        cli.load_template(repo / "templates", "plus")


def test_an_overlay_can_extend_an_overlay(repo, plus, tmp_path):
    deeper = {
        cli.MANIFEST: 'description = "deeper"\nextends = "plus"\nnext = [["make deeper", ""]]\n\n[deps]\npython = ["rich>=13"]\n',
        "backend/app/plus.py": "deeper = True\n",  # replaces plus's, which replaced nothing of default's
        "fstack-append/README.md": "## Deeper\n",
    }
    template_commit(repo, deeper, where="templates/deeper")
    template = cli.load_template(repo / "templates", "deeper")
    assert [t.name for t in template.layers] == ["default", "plus", "deeper"]
    assert template.asks == cli.load_template(repo / "templates", "default").asks
    assert template.next[-2:] == (("make plus", "plus on :{api_port}"), ("make deeper", ""))

    project = new_project(tmp_path, "Demo App", "-t", "deeper")
    assert read(project, "backend/app/plus.py") == "deeper = True\n"
    assert read(project, "README.md") == rendered(TEMPLATE["README.md"]) + FRAGMENT + "\n## Deeper\n"  # plus's, then deeper's
    deeper_marker = MARKER.replace("plus template", "deeper template")
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + MARKER + RICH + deeper_marker)
    assert meta(project)["template"] == "deeper"

    # Updates rebuild all three layers as they were.
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    assert cli.main(["update", str(project)]) == 0
    commit(project, "chore: update from fstack")
    template_commit(repo, {"backend/app/plus.py": "deeper = 2\n"}, where="templates/deeper")
    assert cli.main(["update", str(project)]) == 0
    assert read(project, "README.md") == "# Demo App\n\nv2\n" + FRAGMENT + "\n## Deeper\n"
    assert read(project, "backend/app/plus.py") == "deeper = 2\n"


def test_an_extends_cycle_is_refused(repo, plus, tmp_path):
    write(repo, {f"templates/a/{cli.MANIFEST}": 'extends = "b"\n', f"templates/b/{cli.MANIFEST}": 'extends = "a"\n'})
    with pytest.raises(cli.FstackError, match="templates/b/fstack-template.toml is malformed: extends a → b → a, a cycle"):
        cli.load_template(repo / "templates", "a")
    write(repo, {f"templates/c/{cli.MANIFEST}": 'extends = "a"\n'})
    with pytest.raises(cli.FstackError, match="extends a → b → a, a cycle"):
        cli.load_template(repo / "templates", "c")

    # An old revision's manifests are read leniently, but a cycle there is refused too.
    cycle = commit(repo, "a cycle")
    with pytest.raises(cli.FstackError, match="extends b → a → b, a cycle"):
        cli.checkout_layers(repo, cycle, "b", tmp_path / "old")


# ── fstack new ───────────────────────────────────────────────────────────────


def test_new_renders_the_base_then_the_overlay(repo, plus, tmp_path):
    project = new_plus(tmp_path)

    base = cli.render_tree(repo / FULL, ANSWERS, cli.installed_source().files_of("default"))
    files = set(git(project, "ls-files").splitlines())
    assert files == {*base, "backend/app/plus.py", ".fstack.json"}  # no manifest, no fstack-append/
    for rel in base.keys() - {"README.md", cli.PYPROJECT}:
        assert (project / rel).read_bytes() == base[rel].data, rel
    assert read(project, "backend/app/plus.py") == 'NAME = "Demo App"\nDB = "demo_app"\nURL = "http://127.0.0.1:8100"\n'
    assert read(project, "README.md") == rendered(TEMPLATE["README.md"]) + FRAGMENT  # one blank line, then the fragment
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + MARKER)  # before the closing `]`
    assert '"packageManager": "bun@1.2.3"' in read(project, "frontend/package.json")
    assert meta(project) == {
        "fstack": cli.__version__,
        "commit": plus,
        "template": "plus",  # the manifest at `commit` says what it extends
        "name": "demo-app",
        "title": "Demo App",
        "api_port": 8100,
        "web_port": 5200,
        "accent": "#ffbe25",
        "pm": "bun",
        "pm_version": "1.2.3",
    }


def test_new_sets_the_package_manager_on_the_composed_files(repo, plus, tmp_path):
    package = '{\n  "name": "fstack-starter-web",\n  "packageManager": "bun@1.0.0",\n  "plus": true\n}\n'
    template_commit(repo, {"frontend/package.json": package}, where=PLUS)  # replaces the base's whole

    project = new_plus(tmp_path, "--pm", "pnpm")
    assert read(project, "frontend/package.json") == package.replace("fstack-starter", "demo-app").replace("bun@1.0.0", "pnpm@1.2.3")
    assert "PM ?= pnpm" in read(project, "Makefile")


def test_new_runs_the_bases_install_and_prints_both_next_steps(repo, plus, tmp_path, monkeypatch, capsys):
    ran = []
    monkeypatch.setattr(cli, "run", lambda cmd, cwd, label: ran.append((cmd, cwd)) or True)
    monkeypatch.setattr(cli.shutil, "which", lambda tool: tool)
    dest = (tmp_path / "demo").resolve()

    assert cli.main(["new", "Demo App", "-t", "plus", "--dir", str(dest), "--no-git", "--api-port", "8100"]) == 0
    assert ran == [(["uv", "sync"], dest / "backend"), (["bun", "install"], dest / "frontend")]
    out = capsys.readouterr().out
    assert "plus on default" in out
    assert out.index("make dev") < out.index("make plus") and "# plus on :8100" in out


# ── fstack update ────────────────────────────────────────────────────────────


def test_update_brings_changes_from_either_layer(repo, plus, tmp_path, capsys):
    project = new_plus(tmp_path)
    commit(project, "project work", {"backend/app/config.py": CONFIG.replace("setting_1 = 1", "setting_1 = 'project'")})
    template_commit(
        repo,
        {
            "backend/app/config.py": CONFIG.replace("setting_10 = 10", "setting_10 = 'default'"),
            "README.md": "# Fstack Starter\n\nv2 on :8710\n",
        },
    )
    plus_py = 'NAME = "Fstack Starter"\nDB = "fstack_starter"\nURL = "http://127.0.0.1:8710/v2"\n'
    head = template_commit(repo, {"backend/app/plus.py": plus_py, "fstack-append/README.md": "## Plus\n\nv2\n"}, where=PLUS)
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    config = read(project, "backend/app/config.py")
    assert "setting_1 = 'project'" in config and "setting_10 = 'default'" in config
    assert read(project, "backend/app/plus.py").endswith('URL = "http://127.0.0.1:8100/v2"\n')
    assert read(project, "README.md") == "# Demo App\n\nv2 on :8100\n\n## Plus\n\nv2\n"  # both edits land
    assert meta(project)["commit"] == head and meta(project)["template"] == "plus"
    assert "plus on default · fstack" in capsys.readouterr().out


def test_dependency_changes_merge_with_the_projects_own(repo, plus, tmp_path, capsys):
    project = new_plus(tmp_path)
    commit(project, "uv add rich", {cli.PYPROJECT: uv_add(project, RICH)})
    # The base bumps one dependency and adds another at the end of its list.
    bumped = (BASE_DEPS + '    "pydantic>=2,<3",\n').replace("fastapi>=0.1", "fastapi>=0.2")
    template_commit(repo, {"backend/pyproject.toml": PYPROJECT.replace(BASE_DEPS, bumped)})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0  # no conflict: the base's lines land above plus's, the project's below
    assert read(project, cli.PYPROJECT) == pyproject(bumped + OPENPYXL + MARKER + RICH)
    assert "make setup" in capsys.readouterr().out  # plus declares no `update` hints: the built-in one stays


def test_the_overlays_dependency_changes_merge_with_the_projects_own(repo, plus, tmp_path):
    project = new_plus(tmp_path)
    commit(project, "uv add rich", {cli.PYPROJECT: uv_add(project, RICH)})
    # plus bumps its dependency and adds another: both land between its lines and the marker.
    template_commit(repo, {cli.MANIFEST: WITH_XLSXWRITER.replace("openpyxl>=3.1", "openpyxl>=3.2")}, where=PLUS)

    assert cli.main(["update", str(project)]) == 0  # no conflict with the project's line below the marker
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL.replace("3.1", "3.2") + XLSXWRITER + MARKER + RICH)


@pytest.mark.parametrize("base_hints", [False, True])
def test_an_overlays_update_hints_add_to_its_bases(repo, plus, tmp_path, capsys, base_hints):
    own = 'update = [{ paths = ["backend/pyproject.toml"], run = "make plus-sync" }]\n'
    template_commit(repo, {cli.MANIFEST: own + PLUS_MANIFEST}, where=PLUS)
    if base_hints:
        hint = 'update = [{ paths = ["backend/*"], run = "make base-sync" }]\n'
        template_commit(repo, {cli.MANIFEST: TEMPLATE[cli.MANIFEST] + hint})
    project = new_plus(tmp_path)
    template_commit(repo, {"backend/pyproject.toml": PYPROJECT.replace("httpx>=0.28", "httpx>=0.29")})
    capsys.readouterr()

    assert cli.main(["update", str(project)]) == 0
    out = capsys.readouterr().out
    if base_hints:  # the base's hints replace the built-in one, and plus's follow them
        assert "make setup" not in out and out.index("make base-sync") < out.index("make plus-sync")
    else:  # the default template declares none: its built-in hint stays, whatever plus declares
        assert out.index("make setup") < out.index("make plus-sync")


def test_later_updates_rebuild_the_base_from_both_layers(repo, plus, tmp_path):
    project = new_plus(tmp_path)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    assert cli.main(["update", str(project)]) == 0  # the first update starts from the scaffold commit
    commit(project, "chore: update from fstack")
    template_commit(repo, {cli.MANIFEST: WITH_XLSXWRITER}, where=PLUS)

    # The base is both layers at the last update's commit, with the [deps] plus's manifest had
    # then: only xlsxwriter is new. Today's manifest would have made it look already there.
    assert cli.main(["update", str(project)]) == 0
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + XLSXWRITER + MARKER)
    assert read(project, "README.md") == "# Demo App\n\nv2\n" + FRAGMENT


def test_from_rev_rebuilds_both_layers(repo, plus, tmp_path):
    project = new_plus(tmp_path)
    template_commit(repo, {cli.MANIFEST: WITH_XLSXWRITER}, where=PLUS)

    assert cli.main(["update", str(project), "--from", plus]) == 0
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + XLSXWRITER + MARKER)


def test_a_remote_install_rebuilds_both_layers_from_its_cached_history(repo, plus, tmp_path, monkeypatch):
    url = repo.as_uri()
    project = new_plus(tmp_path)
    v2 = template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})
    monkeypatch.setattr(cli, "installed_source", lambda: cli.Source(repo / "templates", url, v2))
    assert cli.main(["update", str(project)]) == 0
    commit(project, "chore: update from fstack")

    v3 = template_commit(repo, {cli.MANIFEST: WITH_XLSXWRITER}, where=PLUS)
    monkeypatch.setattr(cli, "installed_source", lambda: cli.Source(repo / "templates", url, v3))
    assert cli.main(["update", str(project)]) == 0
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + XLSXWRITER + MARKER)
    assert read(project, "README.md") == "# Demo App\n\nv2\n" + FRAGMENT


def test_checkout_layers_compose_what_the_checkout_renders(repo, plus, tmp_path):
    source = cli.installed_source()
    for name in ("default", "lite", "plus"):
        template = source.template(name)
        layers = cli.checkout_layers(repo, plus, name, tmp_path / name)
        assert [layer.name for layer in layers] == [t.name for t in template.layers]
        assert cli.compose(layers, ANSWERS) == source.render(template, ANSWERS)


def test_old_manifests_are_read_leniently(repo, plus, tmp_path):
    # Rules tightened since a revision must not strand the projects made from it: only
    # `extends` and [deps] python are read at old revisions.
    project = new_plus(tmp_path)
    refused_now = PLUS_MANIFEST.replace("next =", 'answers = ["api_port"]\nnext =') + 'js = { left-pad = "^1" }\n'
    old = template_commit(repo, {cli.MANIFEST: refused_now}, where=PLUS)
    template_commit(repo, {cli.MANIFEST: PLUS_MANIFEST}, where=PLUS)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project), "--from", old]) == 0
    assert read(project, "README.md") == "# Demo App\n\nv2\n" + FRAGMENT
    assert read(project, cli.PYPROJECT) == pyproject(BASE_DEPS + OPENPYXL + MARKER)


def test_a_malformed_old_manifest_is_an_error(repo, plus, tmp_path, capsys):
    project = new_plus(tmp_path)
    bad = template_commit(repo, {cli.MANIFEST: "extends = \n"}, where=PLUS)
    template_commit(repo, {cli.MANIFEST: PLUS_MANIFEST}, where=PLUS)

    assert cli.main(["update", str(project), "--from", bad]) == 1
    assert f"templates/plus/fstack-template.toml at fstack {bad[:7]} is malformed" in capsys.readouterr().err


def test_from_a_revision_before_the_overlay_existed(repo, plus, tmp_path, capsys):
    first = git(repo, "rev-list", "--max-parents=0", "HEAD")
    project = new_plus(tmp_path)

    assert cli.main(["update", str(project), "--from", first]) == 1
    assert f"fstack revision '{first}' has no templates/plus/" in capsys.readouterr().err


# ── what doesn't change ──────────────────────────────────────────────────────


@pytest.mark.parametrize("name", [n for n in cli.template_names(SHIPPED) if cli.load_template(SHIPPED, n).base is None])
def test_a_shipped_template_without_extends_renders_as_before(name):
    source = cli.installed_source()
    template = source.template(name)
    answers = ANSWERS if "pm" in template.asks else cli.Answers(ANSWERS.names, 8100, 5200, "#ffbe25")
    expected = legacy_render(template.path, answers, source.files_of(name))
    assert cli.render_tree(template.path, answers, source.files_of(name)) == expected
    assert source.render(template, answers) == expected


def test_the_fixtures_templates_without_extends_render_as_before(repo, plus):
    source = cli.installed_source()
    for name in ("default", "lite"):
        template = source.template(name)
        assert source.render(template, ANSWERS) == legacy_render(template.path, ANSWERS, source.files_of(name))


def test_a_default_project_made_before_the_overlay_updates_as_before(repo, tmp_path):
    project = new_project(tmp_path)
    commit(project, "work", {"backend/app/config.py": CONFIG.replace("setting_1 = 1", "setting_1 = 'mine'")})
    template_commit(repo, {"backend/pyproject.toml": PYPROJECT})
    template_commit(repo, PLUS_FILES, where=PLUS)
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project)]) == 0
    commit(project, "chore: update from fstack")
    expected = legacy_render(repo / FULL, ANSWERS, None)
    assert set(git(project, "ls-files").splitlines()) == {*expected, ".fstack.json"}
    for rel in expected.keys() - {"backend/app/config.py"}:
        assert (project / rel).read_bytes() == expected[rel].data, rel
    assert "setting_1 = 'mine'" in read(project, "backend/app/config.py")


# ── uncommitted template changes ─────────────────────────────────────────────


def test_new_notes_uncommitted_changes_in_the_base(repo, plus, tmp_path, capsys):
    write(repo / FULL, {"README.md": "# Fstack Starter\n\nwork in progress\n"})
    project = new_plus(tmp_path)

    assert meta(project)["dirty"] is True
    assert "the default template (which plus extends) has uncommitted changes" in capsys.readouterr().out
    assert read(project, "README.md") == "# Demo App\n\nwork in progress\n" + FRAGMENT


def test_update_refuses_a_dirty_base_without_allow_dirty(repo, plus, tmp_path, capsys):
    project = new_plus(tmp_path)
    write(repo / FULL, {"README.md": "# Fstack Starter\n\nwork in progress\n"})

    assert cli.main(["update", str(project)]) == 1
    err = capsys.readouterr().err
    assert "fstack's default template (which plus extends) has uncommitted changes" in err and "--allow-dirty" in err
    assert cli.main(["update", str(project), "--allow-dirty"]) == 0
    assert meta(project)["dirty"] is True
    assert read(project, "README.md") == "# Demo App\n\nwork in progress\n" + FRAGMENT


def test_a_dirty_overlay_leaves_its_base_alone(repo, plus, tmp_path):
    project = new_project(tmp_path)
    write(repo / PLUS, {"backend/app/plus.py": "work in progress\n"})
    template_commit(repo, {"README.md": "# Fstack Starter\n\nv2\n"})

    assert cli.main(["update", str(project)]) == 0
    assert "dirty" not in meta(project) and not (project / "backend/app/plus.py").exists()


def test_doctor_shows_what_an_overlay_extends(repo, plus, capsys):
    write(repo / FULL, {"README.md": "changed\n"})
    assert cli.main(["doctor"]) == 0
    out = capsys.readouterr().out
    assert "    default      API and dashboard (uncommitted changes)\n" in out
    assert "    plus         API, dashboard and plus (extends default) (uncommitted changes in default)\n" in out
    assert "    lite         API only\n" in out


# ── fstack template add ──────────────────────────────────────────────────────


def test_template_add_from_an_overlay_project_flattens_it(repo, plus, tmp_path):
    project = new_plus(tmp_path)
    assert cli.main(["template", "add", "flat", "--from", str(project)]) == 0

    spec = rules.manifest(repo / "templates", "flat")
    default = rules.manifest(repo / "templates", "default")
    assert "extends" not in spec and "deps" not in spec  # a standalone copy: it stops getting default's updates
    assert spec["answers"] == default["answers"] and spec["install"] == default["install"]
    assert spec["next"] == [*default["next"], ["make plus", "plus on :{api_port}"]]
    other = cli.Answers(cli.Names("talent-review", "talent_review", "Talent Review"), 8300, 5300, "#123456", "pnpm", "9.0.0")
    source = cli.installed_source()
    assert cli.load_template(source.root, "flat").base is None
    assert cli.render_tree(repo / "templates/flat", other) == source.render(source.template("plus"), other)


# ── composition ──────────────────────────────────────────────────────────────


def test_composition_is_pinned(tmp_path):
    """Every later update re-renders the project's old base with compose(): what it makes of a
    fixed overlay must never change."""
    base, top = tmp_path / "base", tmp_path / "top"
    write(
        base,
        {
            cli.MANIFEST: 'description = "base"\n',
            "README.md": "# Fstack Starter\n",
            "notes.txt": "no newline at the end",
            "backend/pyproject.toml": (
                '[project]\nname = "fstack-starter-api"\ndependencies = [  # runtime\n  "fastapi>=1",\n'
                '  "httpx>=0.28",\n]\n\n[tool.uv]\npackage = false\n'
            ),
            "frontend/package.json": '{\n  "packageManager": "bun@1.0.0"\n}\n',
            "scripts/run.sh": "#!/bin/sh\necho fstack-starter\n",
            "scripts/tool.sh": "#!/bin/sh\necho base\n",
            "backend/app/__init__.py": "",
            "fstack-append/README.md": "Fstack Starter: a plain file in a base\n",
        },
    )
    write(
        top,
        {
            cli.MANIFEST: 'description = "top"\nextends = "base"\n',
            "backend/top.py": 'TITLE = "Fstack Starter"\n',
            "scripts/tool.sh": "#!/bin/sh\necho top\n",
            "fstack-append/README.md": "## Top\n\nFstack Starter on :8710\n",
            "fstack-append/notes.txt": "appended\n",
            "fstack-append/scripts/run.sh": "echo more\n",
            "fstack-append/backend/app/__init__.py": "VERSION = 1\n",
        },
    )
    if merge.HAS_MODES:
        for rel in ("scripts/run.sh", "scripts/tool.sh"):
            (base / rel).chmod(0o755)
    answers = cli.Answers(ANSWERS.names, 8100, 5200, "#ffbe25", "pnpm", "9.0.0")
    python = ("openpyxl>=3.1,<4", "HTTPX>=1", "xlsxwriter[extra]>=3.2; python_version >= '3.12'")
    pyproject = (
        '[project]\nname = "demo-app-api"\ndependencies = [  # runtime\n  "fastapi>=1",\n  "httpx>=0.28",\n'
        "{}]\n\n[tool.uv]\npackage = false\n"
    )
    marker = "  # ^ from the top template. Keep this line: fstack update merges what you add below it.\n"

    tree = cli.compose([cli.Layer("base", base), cli.Layer("top", top, python=python)], answers)
    assert {rel: (entry.data.decode("utf-8"), entry.executable) for rel, entry in tree.items()} == {
        "README.md": ("# Demo App\n\n## Top\n\nDemo App on :8100\n", False),
        "notes.txt": ("no newline at the end\n\nappended\n", False),
        "backend/app/__init__.py": ("VERSION = 1\n", False),  # an empty file becomes the fragment alone
        "backend/pyproject.toml": (
            pyproject.format('  "openpyxl>=3.1,<4",\n  "xlsxwriter[extra]>=3.2; python_version >= \'3.12\'",\n' + marker),
            False,
        ),
        "frontend/package.json": ('{\n  "packageManager": "pnpm@9.0.0"\n}\n', False),
        "scripts/run.sh": ("#!/bin/sh\necho demo-app\n\necho more\n", merge.HAS_MODES),  # keeps its x bit
        "scripts/tool.sh": ("#!/bin/sh\necho top\n", False),  # replaced whole, x bit included
        "backend/top.py": ('TITLE = "Demo App"\n', False),
        "fstack-append/README.md": ("Demo App: a plain file in a base\n", False),  # only an overlay's are fragments
    }

    # The marker comes with any [deps] python, even when the base lists every package.
    skipped = cli.compose([cli.Layer("base", base), cli.Layer("top", top, python=("HTTPX>=1",))], answers)
    assert skipped["backend/pyproject.toml"].data.decode("utf-8") == pyproject.format(marker)
    # A template on its own (or a base) has no fragments: its fstack-append/ is plain files.
    alone = cli.compose([cli.Layer("base", base)], answers)
    assert alone["README.md"].data == b"# Demo App\n" and alone["backend/app/__init__.py"].data == b""
    assert alone["fstack-append/README.md"].data == b"Demo App: a plain file in a base\n"
    assert alone["backend/pyproject.toml"].data.decode("utf-8") == pyproject.format("")


@pytest.mark.parametrize(
    ("pyproject", "files", "python", "message"),
    [
        (
            '[project]\ndependencies = ["fastapi"]\n',
            {"fstack-append/gone.md": "x\n"},
            (),
            "templates/top/fstack-append/gone.md: base has no gone.md",
        ),
        (
            '[project]\ndependencies = ["fastapi"]\n',
            {},
            ("openpyxl",),
            "templates/top/fstack-template.toml: [deps] python needs a multi-line `dependencies = [`",
        ),
        (
            '[project]\ndependencies = [\n  "fastapi",\n]\nname = \n',
            {},
            ("openpyxl",),
            "templates/top/fstack-template.toml: [deps] python can't read backend/pyproject.toml",
        ),
        (
            '[project]\ndependencies = [\n  "fastapi"  # no comma\n]\n',
            {},
            ("openpyxl",),
            "[deps] python needs a comma after the last entry of `dependencies` in backend/pyproject.toml",
        ),
        (  # the next `]` closes another list: the lines would land there
            '[project]\ndependencies = [\n  "fastapi",\n  "httpx"]\n\n[dependency-groups]\ndev = [\n  "pytest",\n]\n',
            {},
            ("openpyxl",),
            "[deps] python needs the `]` of `dependencies = [` on a line of its own in backend/pyproject.toml",
        ),
    ],
)
def test_composition_errors_name_the_overlay(tmp_path, pyproject, files, python, message):
    write(tmp_path / "base", {"README.md": "x\n", "backend/pyproject.toml": pyproject})
    write(tmp_path / "top", {cli.MANIFEST: 'extends = "base"\n', **files})
    layers = [cli.Layer("base", tmp_path / "base"), cli.Layer("top", tmp_path / "top", python=python)]
    with pytest.raises(cli.FstackError, match=re.escape(message)):
        cli.compose(layers, ANSWERS)


# ── the rules test_templates holds the shipped templates to ──────────────────


def test_the_template_rules_catch_overlay_mistakes(repo, plus):
    root = repo / "templates"

    def problems(name: str = "plus") -> list[str]:
        return rules.overlay_problems(cli.installed_source(), name)

    def pin(rel: str) -> str:
        return "sha256:" + hashlib.sha256((repo / FULL / rel).read_bytes()).hexdigest()

    assert problems("default") == problems("lite") == []
    assert problems() == ["default now lists pydantic-settings: drop it from templates/plus [deps]"]
    manifest = PLUS_MANIFEST.replace(', "pydantic-settings>=9"', "")
    write(repo / PLUS, {cli.MANIFEST: manifest})
    assert problems() == [] and rules.manifest_problems(root, "plus") == []

    write(repo / PLUS, {"backend/app/config.py": CONFIG + "plus = 1\n", "fstack-append/gone.md": "x\n"})
    config = pin("backend/app/config.py")
    assert problems() == [
        "templates/plus/backend/app/config.py replaces default's, which then stops getting default's fixes: change it "
        f'in templates/default, or as a last resort pin it in [overrides]: "backend/app/config.py" = "{config}"',
        "templates/plus/fstack-append/gone.md: default has no gone.md",
    ]
    overrides = f'\n[overrides]\n"backend/app/config.py" = "{config}"\n"Makefile" = "{config}"\n'
    write(repo / PLUS, {cli.MANIFEST: manifest + overrides, "fstack-append/gone.md": None})
    assert problems() == ["[overrides] Makefile: plus doesn't replace it: drop the pin"]
    write(repo / FULL, {"backend/app/config.py": CONFIG + "default = 2\n"})
    assert problems()[0] == (
        "default changed backend/app/config.py, which plus overrides: port the change into "
        f"templates/plus/backend/app/config.py, then pin {pin('backend/app/config.py')}"
    )

    write(repo / FULL, {cli.MANIFEST: TEMPLATE[cli.MANIFEST] + "\n[overrides]\n", "fstack-append/x.md": "x\n"})
    assert problems("default") == [
        "default isn't an overlay: [overrides] is for overlays",
        "default isn't an overlay: its fstack-append/ would be copied into projects",
    ]
    write(repo / PLUS, {cli.MANIFEST: 'extend = "default"\n'})
    assert rules.manifest_problems(root, "plus") == ["plus: unknown manifest key 'extend' (a typo?)"]


def test_the_one_head_rule_names_the_join_revision():
    versions = cli.MIGRATIONS

    def revision(rev: str, down: object) -> merge.Entry:
        return merge.Entry(f"revision: str = {rev!r}\ndown_revision: str | None = {down!r}\n".encode(), False)

    tree = {
        f"{versions}20260101_0001_base.py": revision("0001", None),
        f"{versions}20260102_0002_more.py": revision("0002", "0001"),
        f"{versions}20260103_1001_plus.py": revision("1001", "0001"),
    }
    overlay = {f"{versions}20260103_1001_plus.py"}
    assert rules.alembic_problems("plus", tree, overlay, numbered=True) == [
        f"plus has 2 heads (0002, 1001): add {versions}<yyyymmdd>_1002_after_0002.py to the overlay with "
        "revision = '1002' and down_revision = ('0002', '1001'), and empty upgrade/downgrade "
        "(never edit a revision that has shipped)"
    ]
    tree[f"{versions}20260104_1002_after_0002.py"] = revision("1002", ("0002", "1001"))
    assert rules.alembic_problems("plus", tree, overlay | {f"{versions}20260104_1002_after_0002.py"}, numbered=True) == []

    tree[f"{versions}20260105_0003_wrong.py"] = revision("0003", "1002")
    tree[f"{versions}20260106_0004_lost.py"] = revision("0004", "0999")
    problems = rules.alembic_problems("plus", tree, overlay | {f"{versions}20260105_0003_wrong.py"}, numbered=True)
    assert f"{versions}20260105_0003_wrong.py: revision '0003' isn't in the overlay's range 1001-1999" in problems
    assert f"{versions}20260106_0004_lost.py follows 0999, which no revision is" in problems

    # An id that isn't four digits is reported, and the join takes the next of the overlay's ids.
    odd = {**tree, f"{versions}20260107_10x2_odd.py": revision("10x2", "1002")}
    del odd[f"{versions}20260105_0003_wrong.py"], odd[f"{versions}20260106_0004_lost.py"]
    odd[f"{versions}20260108_0003_more.py"] = revision("0003", "0002")
    mine = overlay | {f"{versions}20260104_1002_after_0002.py", f"{versions}20260107_10x2_odd.py"}
    problems = rules.alembic_problems("plus", odd, mine, numbered=True)
    assert problems[0] == f"{versions}20260107_10x2_odd.py: revision '10x2' isn't in the overlay's range 1001-1999"
    assert problems[1].startswith(f"plus has 2 heads (0003, 10x2): add {versions}<yyyymmdd>_1003_after_0003.py")


def test_only_the_default_template_and_its_overlays_number_their_revisions(repo, plus):
    write(repo, {f"templates/extra/{cli.MANIFEST}": 'description = "on lite"\nextends = "lite"\n'})
    root = repo / "templates"
    numbered = {name: rules.numbered(cli.load_template(root, name)) for name in ("default", "plus", "lite", "extra")}
    assert numbered == {"default": True, "plus": True, "lite": False, "extra": False}

    # Other templates keep their ids (`fstack template add` copies a project's as they are).
    versions = cli.MIGRATIONS
    tree = {
        f"{versions}a1_base.py": merge.Entry(b"revision = 'a1b2'\ndown_revision = None\n", False),
        f"{versions}c3_more.py": merge.Entry(b"revision = 'c3d4'\ndown_revision = 'a1b2'\n", False),
        f"{versions}e5_extra.py": merge.Entry(b"revision = 'e5f6'\ndown_revision = 'a1b2'\n", False),
    }
    assert rules.alembic_problems("extra", tree, {f"{versions}e5_extra.py"}, numbered=False) == [
        f"extra has 2 heads (c3d4, e5f6): add {versions}<yyyymmdd>_<id>_after_c3d4.py to the overlay with "
        "revision = '<id>' and down_revision = ('c3d4', 'e5f6'), and empty upgrade/downgrade "
        "(never edit a revision that has shipped)"
    ]


# ── scripts/overlay.py ───────────────────────────────────────────────────────

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "overlay.py"
_spec = importlib.util.spec_from_file_location("overlay_script", SCRIPT)
overlay_script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(overlay_script)


def test_the_overlay_script_materialises_and_resyncs_it(repo, plus, tmp_path):
    dest = tmp_path / "materialised"
    done = overlay_script.sync("plus", dest)

    source = cli.installed_source()
    tree = source.render(source.template("plus"), overlay_script.starter())
    assert {rel: (dest / rel).read_bytes() for rel in tree} == {rel: entry.data for rel, entry in tree.items()}
    assert read(dest, "README.md").endswith("\n## Plus\n\nFstack Starter plus on :8710\n")  # the tokens stay
    assert done["locked"] == ["backend/uv.lock"] and read(dest, "backend/uv.lock") == "lock\n"
    assert (dest / ".git").is_dir()  # its own repository: tools that honour .gitignore don't skip it

    write(dest, {"backend/app/config.py": "edited here\n", "backend/app/mine.py": "new\n", "backend/.env": "SECRET=1\n"})
    write(repo / PLUS, {"backend/app/plus.py": "v2\n"})
    write(repo / FULL, {"backend/app/config.py": CONFIG + "more = 1\n", "backend/app/old.py": None})
    done = overlay_script.sync("plus", dest)
    assert done["written"] == ["backend/app/plus.py"] and read(dest, "backend/app/plus.py") == "v2\n"
    assert done["removed"] == ["backend/app/old.py"] and not (dest / "backend/app/old.py").exists()
    assert done["edited"] == ["backend/app/config.py"] and read(dest, "backend/app/config.py") == "edited here\n"
    assert done["only here"] == ["backend/app/mine.py"]
    assert read(dest, "backend/.env") == "SECRET=1\n"

    assert overlay_script.sync("plus", dest, force=True)["written"] == ["backend/app/config.py"]
    assert read(dest, "backend/app/config.py") == CONFIG + "more = 1\n"
    done = overlay_script.sync("plus", dest)
    assert not done["written"] and not done["removed"] and not done["edited"]


def test_the_overlay_script_reports_line_by_line(repo, plus, tmp_path, capsys):
    assert overlay_script.main(["plus", "--dest", str(tmp_path / "x")]) == 0
    assert sys.stdout.line_buffering  # --watch reports reach a pipe or a log as they happen
    assert "plus on its base" in capsys.readouterr().out


def test_the_overlay_script_refuses_a_template_that_runs_in_place(repo, plus, tmp_path, capsys):
    assert overlay_script.main(["default", "--dest", str(tmp_path / "x")]) == 1
    assert "default isn't an overlay: it runs in place" in capsys.readouterr().err
