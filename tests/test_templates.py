"""The templates fstack ships: each one loads and renders without leftover tokens."""

import json
import os
import re
import shlex
import shutil
import subprocess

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


# ── the development MySQL: never a well-known root password ─────────────────────────────

COMPOSE_PASSWORD = re.compile(r'MYSQL_ROOT_PASSWORD: "\$\{DB_ROOT_PASSWORD:\?[^"$}]+\}"')


@pytest.mark.parametrize("name", NAMES)
def test_compose_mysql_requires_a_root_password(name):
    """Compose takes root's password from DB_ROOT_PASSWORD and refuses to start without one:
    no default, no literal, none in the healthcheck; the port only on 127.0.0.1."""
    text = (cli.load_template(ROOT, name).path / "compose.yaml").read_text(encoding="utf-8")
    (setting,) = [line.strip() for line in text.splitlines() if "MYSQL_ROOT_PASSWORD" in line]
    assert COMPOSE_PASSWORD.fullmatch(setting), f"{name}: {setting}"
    assert "MYSQL_ALLOW_EMPTY_PASSWORD" not in text
    assert re.findall(r"\$\{?[A-Za-z_]+", text) == ["${DB_ROOT_PASSWORD"], f"{name}: another variable or default"
    (healthcheck,) = re.findall(r"^\s+test: (.*)$", text, re.MULTILINE)
    test = json.loads(healthcheck)
    assert test[:3] == ["CMD", "mysqladmin", "ping"], healthcheck
    assert not any(arg.startswith(("-p", "--password")) or arg == "root" for arg in test), healthcheck
    (ports,) = re.findall(r"^\s+ports:\n((?:[ \t]+- .*\n)+)", text, re.MULTILINE)
    published = [item.strip().removeprefix("- ").strip("\"'") for item in ports.splitlines()]
    assert published and all(port.startswith("127.0.0.1:") for port in published), published


FAKE_DOCKER = '#!/bin/sh\nprintf "%s|%s\\n" "$*" "${DB_ROOT_PASSWORD-<unset>}"\n'
TRICKY_PASSWORD = "p@ss 'q\"$x`y:/%"


@pytest.fixture
def make_project(tmp_path, request):
    """A Bun-based template's Makefile in an empty project, with nothing on :3306 and a
    docker that prints its arguments and the DB_ROOT_PASSWORD it got. → (project, make)"""
    if os.name == "nt" or not shutil.which("make"):
        pytest.skip("needs make (macOS, Linux)")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fakes = {"docker": FAKE_DOCKER, "nc": "#!/bin/sh\nexit 1\n"}
    if not shutil.which("bun"):  # the lookup is `bun -e <script>`, which node runs the same
        if not (node := shutil.which("node")):
            pytest.skip("needs bun or node")
        fakes["bun"] = f'#!/bin/sh\nexec {shlex.quote(node)} "$@"\n'
    for tool, body in fakes.items():
        (bin_dir / tool).write_text(body, encoding="utf-8")
        (bin_dir / tool).chmod(0o755)
    project = tmp_path / "project"
    (project / "backend").mkdir(parents=True)
    template = cli.load_template(ROOT, request.param).path
    shutil.copy(template / "Makefile", project / "Makefile")
    shutil.copy(template / "backend" / ".env.example", project / "backend" / ".env.example")
    env = {k: v for k, v in os.environ.items() if k != "DB_ROOT_PASSWORD"}
    env["PATH"] = f"{bin_dir}{os.pathsep}{env['PATH']}"

    def make(*args: str, **extra: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["make", "-s", *args], cwd=project, env={**env, **extra}, capture_output=True, text=True
        )

    return project, make


@pytest.mark.parametrize("make_project", ["typescript", "rust"], indirect=True)
def test_make_db_up_gives_compose_the_password_fstack_new_wrote(make_project):
    project, make = make_project
    assert cli.write_env(project, None, cli.Names("demo-app", "demo_app", "Demo App"), TRICKY_PASSWORD)
    assert make("db-up").stdout == f"compose up -d --wait mysql|{TRICKY_PASSWORD}\n"
    assert make("db-down").stdout == f"compose down|{TRICKY_PASSWORD}\n"
    assert make("db-up", DB_ROOT_PASSWORD="from env").stdout == "compose up -d --wait mysql|from env\n"


@pytest.mark.parametrize("make_project", ["typescript", "rust"], indirect=True)
@pytest.mark.parametrize(
    "env",
    [
        None,  # no backend/.env
        "APP_DATABASE_URL=mysql://root:@127.0.0.1:3306/demo\n",
        "APP_DATABASE_URL=mysql://app:pw@127.0.0.1:3306/demo\n",
        ".env.example",  # copied by hand, as a teammate's fresh clone might
    ],
)
def test_make_db_up_stops_without_a_root_password(make_project, env):
    project, make = make_project
    if env == ".env.example":
        shutil.copy(project / "backend" / ".env.example", project / "backend" / ".env")
    elif env is not None:
        (project / "backend" / ".env").write_text(env, encoding="utf-8")
    for task in ("db-up", "db-down"):
        result = make(task)
        assert result.returncode != 0
        assert "export DB_ROOT_PASSWORD" in result.stderr
        assert "compose" not in result.stdout
