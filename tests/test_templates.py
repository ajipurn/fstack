"""The templates fstack ships: each one loads and renders without leftover tokens, and an
overlay sits on its base the way `fstack update` can keep up with."""

import ast
import functools
import json
import os
import re
import shlex
import shutil
import subprocess
from pathlib import Path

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


def test_ships_the_assess_template():
    """An overlay of default: it asks, installs and hints what default does, and its next
    steps add the worker (narratives are written in the background) and the example."""
    template = cli.load_template(ROOT, "assess")
    default = cli.load_template(ROOT, cli.DEFAULT_TEMPLATE)
    assert template.base is not None and template.base.name == cli.DEFAULT_TEMPLATE
    assert (template.asks, template.install, template.update) == (default.asks, default.install, default.update)
    assert template.next[: len(default.next)] == default.next
    own = [command for command, _ in template.next[len(default.next) :]]
    assert "uv run tasks.py worker" in own
    assert any("app.cli.narrative_example" in command for command in own)
    assert {cli.package_name(requirement) for requirement in template.python} == {"openpyxl", "xlsxwriter"}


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


# ── assess: distilled from client projects, it carries nothing of them ──────────────────

# This repository is public, so the client and product names and the client frameworks' codes
# that must never appear in it aren't written here either: they come from a file kept outside
# it ($FSTACK_CLIENT_TERMS, else ~/.config/fstack/client-terms.txt), and the checks that need
# it are skipped where it is missing. One rule per line, `#` starts a comment:
#   word <w>      the whole word, in any case
#   prefix <w>    a word that starts with it, in any case
#   numbered <w>  the whole word, in any case, with a number or without (w5, w-5, w 5)
#   exact <W>     the whole word, in this case only
#   code <C>      a framework's code: the whole word as written, with a key action's number or not
#   short <C>     a code too short to look for alone: only as a key action code (C-1, KA-C_1)
#                 or a quoted string ("C")
CLIENT_TERMS_FILE = Path(os.environ.get("FSTACK_CLIENT_TERMS") or Path.home() / ".config/fstack/client-terms.txt")
NAME_RULES = {
    "word": r"(?i:\b{w}\b)",
    "prefix": r"(?i:\b{w})",
    "numbered": r"(?i:\b{w}(?:[-_ ]?\d+)?\b)",
    "exact": r"\b{w}\b",
}
CODE_RULES = {
    "code": r"\b{w}(?:[-_]?\d+)?\b",
    "short": r"\b{w}[-_]\d+\b|[\"']{w}[\"']",
}
# Rules that only test what the rules mean, with made-up words.
SAMPLE_RULES = "word acme\nprefix zork  # a comment\nnumbered quux\nexact BLIP\ncode QZX\nshort QJ\n"
# Indonesian, in lower case (a name like "Dan" is fine). It belongs only in the `id` output
# language's word list, checks.FORBIDDEN["id"].
INDONESIAN = re.compile(
    r"\b(?:yang|dan|untuk|dengan|tidak|dari|adalah|peserta|sebagai|pada|dalam|juga|akan|bisa|harus"
    r"|kekuatan|pengembangan|kompetensi|saran|laporan|penilaian|perilaku|kemampuan|sudah|belum"
    r"|namun|tetapi|sayangnya|kelemahan|asesor|asesmen|simulasi|skor|kode|mampu|memadai|karena"
    r"|atau|oleh|nilai|sangat|cukup|kurang|tanda|kegiatan|butir|narasi|secara|lebih|telah|serta"
    r"|setiap|jika|bila|maka|hijau|kuning|merah)\b"
)
CHECKS = "backend/app/services/narratives/checks.py"


def client_pattern(text: str, kinds: dict[str, str]) -> re.Pattern[str] | None:
    """One pattern for the rules in `text` whose kind is in `kinds` (None when there are none)."""
    alternatives = []
    for number, raw in enumerate(text.splitlines(), start=1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        kind, _, word = line.partition(" ")
        word = word.strip()
        if kind not in NAME_RULES | CODE_RULES or not re.fullmatch(r"[A-Za-z]+", word):
            raise ValueError(f"client terms line {number}: expected '<kind> <letters>', got {raw!r}")
        if kind in kinds:
            alternatives.append(kinds[kind].format(w=re.escape(word)))
    return re.compile("|".join(alternatives)) if alternatives else None


def _client_terms() -> str:
    if not CLIENT_TERMS_FILE.is_file():
        pytest.skip(f"no {CLIENT_TERMS_FILE}: the client terms stay outside this public repository")
    return CLIENT_TERMS_FILE.read_text(encoding="utf-8")


def _found(pattern: re.Pattern[str] | None, text: str) -> list[str]:
    return [m.group(0) for m in pattern.finditer(text)] if pattern else []


def _id_word_list(source: str) -> range:
    """The lines of checks.py's FORBIDDEN["id"]: the Indonesian words a paragraph may not use."""
    for node in ast.parse(source).body:
        targets = [node.target] if isinstance(node, ast.AnnAssign) else node.targets if isinstance(node, ast.Assign) else []
        if any(isinstance(t, ast.Name) and t.id == "FORBIDDEN" for t in targets) and isinstance(node.value, ast.Dict):
            for key, value in zip(node.value.keys, node.value.values, strict=True):
                if isinstance(key, ast.Constant) and key.value == "id":
                    return range(value.lineno, value.end_lineno + 1)
    raise AssertionError(f"{CHECKS} has no FORBIDDEN['id'] word list")


def _assess_texts() -> list[tuple[str, str]]:
    """templates/assess's text files as (path, text)."""
    files = rules.files(ROOT, "assess", cli.installed_source().files_of("assess")) | {cli.MANIFEST}
    assert CHECKS in files
    texts = []
    for rel in sorted(files):
        try:
            texts.append((rel, (ROOT / "assess" / rel).read_text(encoding="utf-8")))
        except UnicodeDecodeError:  # not text
            continue
    return texts


def test_client_term_rules_mean_what_they_say():
    every = client_pattern(SAMPLE_RULES, NAME_RULES | CODE_RULES)
    assert _found(every, "acmes, unzork, a blip, Blip, QZXY, QJ, BytesIO, PLAN-1, 'OK'") == []
    assert _found(every, 'Acme, Zorkmarket, quux-5, QUUX, BLIP, QZX-2, KA-QJ-1, "QJ"') == [
        "Acme", "Zork", "quux-5", "QUUX", "BLIP", "QZX-2", "QJ-1", '"QJ"',
    ]
    assert _found(client_pattern(SAMPLE_RULES, NAME_RULES), "QZX-2, KA-QJ-1, Acme") == ["Acme"]
    assert client_pattern("# nothing but a comment\n", NAME_RULES) is None
    with pytest.raises(ValueError, match="line 1"):
        client_pattern("spelled acme\n", NAME_RULES)


def test_the_assess_template_has_no_indonesian_but_the_id_word_list():
    assert _found(INDONESIAN, "Dan, a dance, dan") == ["dan"]
    found = [
        f"templates/assess/{rel}:{number}: {hit}"
        for rel, text in _assess_texts()
        for number, line in enumerate(text.splitlines(), start=1)
        if number not in (_id_word_list(text) if rel == CHECKS else range(0))
        for hit in _found(INDONESIAN, line)
    ]
    assert found == []


def test_the_assess_template_carries_nothing_of_its_sources():
    """templates/assess was distilled from client projects: no client or product name and no
    client framework's code."""
    pattern = client_pattern(_client_terms(), NAME_RULES | CODE_RULES)
    found = [
        f"templates/assess/{rel}:{number}: {hit}"
        for rel, text in _assess_texts()
        for number, line in enumerate(text.splitlines(), start=1)
        for hit in _found(pattern, line)
    ]
    assert found == []


def test_the_repository_names_no_client():
    """No tracked file names a client or its product (the repository is public)."""
    pattern = client_pattern(_client_terms(), NAME_RULES)
    repo = Path(__file__).resolve().parent.parent
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=repo, capture_output=True, check=False)
    if listed.returncode != 0:
        pytest.skip("not a git checkout")
    found = []
    for rel in listed.stdout.decode().split("\0"):
        path = repo / rel
        if not rel or not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:  # not text
            continue
        found += [f"{rel}:{n}: {hit}" for n, line in enumerate(text.splitlines(), start=1) for hit in _found(pattern, line)]
    assert found == []


# ── the development MySQL: never a well-known root password ─────────────────────────────

COMPOSE_PASSWORD = re.compile(r'MYSQL_ROOT_PASSWORD: "\$\{DB_ROOT_PASSWORD:\?[^"$}]+\}"')


@pytest.mark.parametrize("name", NAMES)
def test_compose_mysql_requires_a_root_password(name):
    """Compose takes root's password from DB_ROOT_PASSWORD and refuses to start without one:
    no default, no literal, none in the healthcheck; the port only on 127.0.0.1."""
    text = _render(name)[1]["compose.yaml"].data.decode("utf-8")  # an overlay's comes from its base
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
