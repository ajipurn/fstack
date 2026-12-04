"""The templates fstack ships: each one loads and renders without leftover tokens."""

import json
import re

import pytest

from fstack import cli

ROOT = cli.templates_root()
NAMES = cli.template_names(ROOT)
# A template answer → the starter token it replaces.
TOKENS = {"api_port": "8710", "web_port": "5710", "accent": "#2f3037"}
# The `make` targets every template's Makefile has.
STANDARD_TASKS = {"help", "setup", "db-up", "db-down", "migrate", "dev", "check"}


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
    template = cli.load_template(ROOT, name)
    assert template.description
    names = cli.Names("demo-app", "demo_app", "Demo App")
    answers = cli.Answers(names, 8123, 5123, "#ffbe25", "bun" if "pm" in template.asks else None)
    tree = cli.render_tree(template.path, answers.with_defaults(template.asks), cli.installed_source().files_of(name))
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


@pytest.mark.parametrize("name", NAMES)
def test_template_makefile_has_the_standard_tasks(name):
    makefile = (cli.load_template(ROOT, name).path / "Makefile").read_text(encoding="utf-8")
    targets = set(re.findall(r"^([a-z][a-z-]*):", makefile, re.MULTILINE))
    for listed in re.findall(r"^TASKS := (.*)$", makefile, re.MULTILINE):
        targets.update(listed.split())
    assert STANDARD_TASKS <= targets, f"{name}'s Makefile lacks {sorted(STANDARD_TASKS - targets)}"


def _make_tasks(name: str) -> set[str]:
    makefile = (cli.load_template(ROOT, name).path / "Makefile").read_text(encoding="utf-8")
    return set(re.search(r"^TASKS := (.*)$", makefile, re.MULTILINE).group(1).split())


def test_typescript_template_has_the_default_templates_tasks():
    """Same features, same tasks; each make target wraps a `bun run` script that exists."""
    assert _make_tasks("typescript") == _make_tasks(cli.DEFAULT_TEMPLATE)
    path = cli.load_template(ROOT, "typescript").path
    scripts = json.loads((path / "package.json").read_text(encoding="utf-8"))["scripts"]
    makefile = (path / "Makefile").read_text(encoding="utf-8")
    for script in re.findall(r"\bbun run (?:--silent )?([a-z][a-z:-]*)", makefile):
        assert script in scripts, f"make runs `bun run {script}`, which package.json lacks"
