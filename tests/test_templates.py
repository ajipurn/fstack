"""The templates fstack ships: each one loads and renders without leftover tokens, and an
overlay sits on its base the way `fstack update` can keep up with."""

import functools
import json
import re

import pytest
import template_rules as rules

from fstack import cli, merge

ROOT = cli.templates_root()
NAMES = cli.template_names(ROOT)
# The templates whose projects have an Alembic history (an overlay may add to its base's).
ALEMBIC = [n for n in NAMES if any((t.path / cli.MIGRATIONS).is_dir() for t in cli.load_template(ROOT, n).layers)]
# A template answer → the starter token it replaces.
TOKENS = {"api_port": "8710", "web_port": "5710", "accent": "#2f3037"}
# The `make` targets every template's Makefile has.
STANDARD_TASKS = {"help", "setup", "db-up", "db-down", "migrate", "dev", "check"}


@functools.cache
def _render(name: str) -> tuple[cli.Template, merge.Tree]:
    """Template `name` and a project made from it, the way `fstack new` composes it."""
    template = cli.load_template(ROOT, name)
    names = cli.Names("demo-app", "demo_app", "Demo App")
    pm = "bun" if "pm" in template.asks else None
    answers = cli.Answers(names, 8123, 5123, "#ffbe25", pm, pm and "1.2.3")
    return template, cli.installed_source().render(template, answers.with_defaults(template.asks))


def test_ships_the_default_template():
    assert cli.DEFAULT_TEMPLATE in NAMES


def test_ships_the_typescript_template():
    assert "typescript" in NAMES


def test_ships_the_rust_template():
    assert "rust" in NAMES
    template = cli.load_template(ROOT, "rust")
    assert ("backend", "cargo fetch") in template.install
    assert any("backend/migrations/*.sql" in paths for paths, _, _ in template.update)


@pytest.mark.parametrize("name", NAMES)
def test_template_renders_without_leftover_tokens(name):
    template, tree = _render(name)
    assert template.description
    assert cli.MANIFEST not in tree
    for where, _ in template.install:
        assert where == "." or any(path.startswith(f"{where}/") for path in tree), (
            f"{name} installs in {where}/, which it lacks"
        )
    for rel, entry in tree.items():
        text = cli._text(rel, entry.data)
        if text is None:
            continue
        for leftover in ("fstack-starter", "fstack_starter", "Fstack Starter"):
            assert leftover not in text, f"{name}: {leftover!r} left in {rel}"
        for key, token in TOKENS.items():
            if key in template.asks:
                assert token not in text, f"{name}: {token} left in {rel}"


def _makefile(name: str) -> str:
    return _render(name)[1]["Makefile"].data.decode("utf-8")


@pytest.mark.parametrize("name", NAMES)
def test_template_makefile_has_the_standard_tasks(name):
    makefile = _makefile(name)
    targets = set(re.findall(r"^([a-z][a-z-]*):", makefile, re.MULTILINE))
    for listed in re.findall(r"^TASKS := (.*)$", makefile, re.MULTILINE):
        targets.update(listed.split())
    assert STANDARD_TASKS <= targets, f"{name}'s Makefile lacks {sorted(STANDARD_TASKS - targets)}"


def _make_tasks(name: str) -> set[str]:
    return set(re.search(r"^TASKS := (.*)$", _makefile(name), re.MULTILINE).group(1).split())


def test_typescript_template_has_the_default_templates_tasks():
    """Same features, same tasks; each make target wraps a `bun run` script that exists."""
    assert _make_tasks("typescript") == _make_tasks(cli.DEFAULT_TEMPLATE)
    scripts = json.loads(_render("typescript")[1]["package.json"].data)["scripts"]
    for script in re.findall(r"\bbun run (?:--silent )?([a-z][a-z:-]*)", _makefile("typescript")):
        assert script in scripts, f"make runs `bun run {script}`, which package.json lacks"


def test_the_default_template_ships_no_modules():
    """Modules (backend/app/core/discover.py, frontend/src/app/modules.ts) are an overlay's or
    a project's own: in default every registry is the core one, which its tests can't tell
    from a project's modules."""
    _, tree = _render(cli.DEFAULT_TEMPLATE)
    router = tree["backend/app/api/router.py"].data.decode("utf-8")
    registered = re.search(r"^from app\.api\.routes import (.+)$", router, re.MULTILINE).group(1)
    module = re.compile(
        r"frontend/src/features/[^/]+/module\.ts"
        r"|backend/app/(db/tables|workers/handlers|llm/outputs)_[^/]*\.py"
        r"|backend/app/api/routes/(?!_)(?P<route>[^/]+)\.py"
    )
    found = [
        rel
        for rel in tree
        if (match := module.fullmatch(rel)) and match["route"] not in registered.split(", ")
    ]
    assert found == []


@pytest.mark.parametrize("name", NAMES)
def test_manifest_keys_are_known(name):
    assert rules.manifest_problems(ROOT, name) == []


@pytest.mark.parametrize("name", NAMES)
def test_overlays_add_to_their_base_without_hiding_it(name):
    """An overlay's files don't replace its base's (unless pinned in [overrides]), its
    fstack-append/ fragments and [deps] have a target, and only overlays have those."""
    assert rules.overlay_problems(cli.installed_source(), name) == []


@pytest.mark.parametrize("name", ALEMBIC)
def test_alembic_history_has_one_head(name):
    """A default revision needs an overlay's join revision in the same commit, or a project of
    the overlay would have two heads."""
    template, tree = _render(name)
    overlay = rules.files(ROOT, name, cli.installed_source().files_of(name)) if template.base else set()
    assert rules.alembic_problems(name, tree, overlay, rules.numbered(template)) == []
