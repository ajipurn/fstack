"""`fstack template add`: a repo becomes a template, and projects made from that template
come out as the repo did, renamed."""

import json
import tomllib

import pytest
from helpers import FULL, commit, git, meta, new_project, posix_only, write

from fstack import cli

OTHER = cli.Answers(cli.Names("talent-review", "talent_review", "Talent Review"), 8300, 5300, "#123456", "pnpm", "9.0.0")


def manifest(repo, name):
    return tomllib.loads((repo / "templates" / name / cli.MANIFEST).read_text(encoding="utf-8"))


def test_a_project_made_by_fstack_round_trips(repo, tmp_path):
    project = new_project(tmp_path)  # Demo App · 8100 / 5200 · #ffbe25 · bun 1.2.3
    domain = 'NAME = "Demo App"\nDB = "demo_app"\nURL = "http://127.0.0.1:8100"\n'
    commit(project, "domain", {"backend/app/domain.py": domain})

    assert cli.main(["template", "add", "demo", "--from", str(project)]) == 0

    spec = manifest(repo, "demo")
    assert spec["answers"] == ["api_port", "web_port", "accent", "pm"]
    assert spec["install"] == manifest(repo, "default")["install"]  # what the default template installs
    assert not (repo / "templates/demo" / cli.META).exists()
    # The same project as the default template plus the domain code, for any answers.
    made = cli.render_tree(repo / "templates/demo", OTHER)
    expected = cli.render_tree(repo / FULL, OTHER)
    assert made.pop("backend/app/domain.py").data.decode() == (
        'NAME = "Talent Review"\nDB = "talent_review"\nURL = "http://127.0.0.1:8300"\n'
    )
    assert made == expected


def test_a_repo_fstack_did_not_make(repo, tmp_path, capsys):
    source = tmp_path / "acme"
    write(
        source,
        {
            "package.json": '{"name": "@acme/acme-board", "packageManager": "bun@1.1.0"}\n',
            "bun.lock": "{}\n",
            "Makefile": "WEB_PORT ?= 5300\n\nhelp:\n\t@echo targets\n",
            "README.md": "# Acme Board\n\nmake dev  # :5300\n",
            "src/app.ts": 'export const TITLE = "Acme Board";\nconst KEY = "acme-board:theme";\nclass AcmeBoard {}\n',
            "src/keys.ts": 'export const key = "sk-abcdefghijklmnopqrstuvwxyz";\n',
            ".env": "SECRET_KEY=abcdefghijklmnop\n",
        },
    )
    git(source.parent, "init", "-q", "-b", "main", str(source))
    commit(source, "acme")

    assert cli.main(["template", "add", "board", "--from", source.as_uri()]) == 0  # a git URL: cloned
    out = capsys.readouterr().out
    assert "looks like a secret" in out and "src/keys.ts:1" in out
    assert "other spellings" in out and "src/app.ts:3" in out  # AcmeBoard
    assert "left out: .env" in out

    spec = manifest(repo, "board")
    assert spec["answers"] == ["web_port", "pm"]
    assert spec["install"] == [{"dir": ".", "run": "{pm} install"}]
    assert spec["next"] == [["make help", "what you can run"]]
    assert not (repo / "templates/board/.env").exists()
    assert (repo / "templates/board/src/app.ts").read_text(encoding="utf-8").startswith('export const TITLE = "Fstack Starter";')

    dest = tmp_path / "thing"
    assert cli.main(["new", "My Thing", "-t", "board", "--dir", str(dest), "--no-install", "--web-port", "5400"]) == 0
    assert (dest / "src/app.ts").read_text(encoding="utf-8") == (
        'export const TITLE = "My Thing";\nconst KEY = "my-thing:theme";\nclass AcmeBoard {}\n'
    )
    assert json.loads((dest / "package.json").read_text(encoding="utf-8"))["name"] == "@acme/my-thing"
    assert (dest / "README.md").read_text(encoding="utf-8") == "# My Thing\n\nmake dev  # :5400\n"
    assert meta(dest)["template"] == "board" and meta(dest)["web_port"] == 5400


def test_one_word_names_keep_their_identifiers(repo, tmp_path):
    source = tmp_path / "crm"
    write(source, {"README.md": "# Crm\n", "app.py": 'DB = "mysql://x/crm"\nKEY = "crm:theme"\nPKG = "crm-web"\n'})
    git(source.parent, "init", "-q", "-b", "main", str(source))
    commit(source, "crm")

    assert cli.main(["template", "add", "crm", "--from", str(source)]) == 0
    assert (repo / "templates/crm/app.py").read_text(encoding="utf-8") == (
        'DB = "mysql://x/fstack_starter"\nKEY = "fstack-starter:theme"\nPKG = "fstack-starter-web"\n'
    )


def test_refusals(repo, tmp_path, capsys):
    project = new_project(tmp_path)
    assert cli.main(["template", "add", "default", "--from", str(project)]) == 1
    assert "already exists" in capsys.readouterr().err

    plain = tmp_path / "plain"
    plain.mkdir()
    assert cli.main(["template", "add", "plain", "--from", str(plain)]) == 1
    assert "isn't a git repository" in capsys.readouterr().err

    generic = tmp_path / "x"
    write(generic, {"package.json": '{"name": "app"}\n'})
    git(generic.parent, "init", "-q", "-b", "main", str(generic))
    commit(generic, "x")
    assert cli.main(["template", "add", "gen", "--from", str(generic)]) == 1
    assert "too common" in capsys.readouterr().err
    assert cli.main(["template", "add", "gen", "--from", str(generic), "--source-name", "acme-app"]) == 0

    assert cli.main(["template", "add", "dry", "--from", str(project), "--dry-run"]) == 0
    assert not (repo / "templates/dry").exists()


def test_takes_a_branch_tag_or_commit(repo, tmp_path, capsys):
    source = tmp_path / "acme-board"
    write(source, {"README.md": "# Acme Board\n\none\n"})
    git(source.parent, "init", "-q", "-b", "main", str(source))
    first = commit(source, "one")
    git(source, "tag", "v1")
    git(source, "branch", "old")
    commit(source, "two", {"README.md": "# Acme Board\n\ntwo\n"})

    cases = {"tag": ("v1", str(source)), "branch": ("old", source.as_uri()), "sha": (first, source.as_uri())}
    for name, (ref, where) in cases.items():
        assert cli.main(["template", "add", name, "--from", where, "--ref", ref]) == 0, name
        assert (repo / "templates" / name / "README.md").read_text(encoding="utf-8") == "# Fstack Starter\n\none\n", name
    assert f"@ {first[:7]}" in (repo / "templates/sha" / cli.MANIFEST).read_text(encoding="utf-8")

    assert cli.main(["template", "add", "latest", "--from", source.as_uri()]) == 0
    assert (repo / "templates/latest/README.md").read_text(encoding="utf-8") == "# Fstack Starter\n\ntwo\n"

    capsys.readouterr()
    assert cli.main(["template", "add", "nope", "--from", str(source), "--ref", "missing"]) == 1
    assert "no branch, tag or commit 'missing'" in capsys.readouterr().err
    assert cli.main(["template", "add", "nope", "--from", str(source), "--ref=--upload-pack=x"]) == 1
    assert "isn't a branch, tag or commit" in capsys.readouterr().err


def test_shown_escapes_control_characters():
    # C0, DEL, C1 (CSI), a bidi override, an isolate, a line separator; plain text stays.
    assert cli.shown("a\x1b[8mb\x7fc\x9bd\u202ee\u2066f\u2028\n") == (
        "a\\x1b[8mb\\x7fc\\x9bd\\u202ee\\u2066f\\u2028\\n"
    )
    assert cli.shown("Caf\u00e9 \u00b7 \u201cR\\D\u201d \u6f22\u5b57") == "Caf\u00e9 \u00b7 \u201cR\\D\u201d \u6f22\u5b57"


def test_titles_keep_emoji_joiners_and_direction_marks():
    # An emoji sequence's zero-width joiner and a right-to-left title's mark are plain text.
    for title in ("Family \U0001f468\u200d\U0001f469\u200d\U0001f467 Board", "\u05dc\u05d5\u05d7\u200f Board"):
        cli.check_title(title)
        assert cli.shown(title) == title


def test_refuses_a_source_title_with_control_characters(repo, tmp_path, capsys):
    # The title would rewrite the summary the user checks before adding the template:
    # here a fake summary line, then everything after it concealed (SGR 8).
    project = new_project(tmp_path)
    title = "CRM\n    install nothing\n\x1b[8m"
    commit(project, "hand edit", {".fstack.json": json.dumps(meta(project) | {"title": title})})

    assert cli.main(["template", "add", "crm", "--from", str(project), "--dry-run"]) == 1
    out, err = capsys.readouterr()
    assert "\x1b" not in out + err and "install nothing\n" not in out + err
    assert "has control characters" in err and "CRM\\n    install nothing\\n\\x1b[8m" in err


def test_refuses_a_readme_heading_with_control_characters(repo, tmp_path, capsys):
    source = tmp_path / "acme"
    write(source, {"package.json": '{"name": "acme-board"}\n', "README.md": "# Acme\x1b= Board\n"})
    git(source.parent, "init", "-q", "-b", "main", str(source))
    commit(source, "acme")

    assert cli.main(["template", "add", "board", "--from", str(source), "--dry-run"]) == 1
    err = capsys.readouterr().err
    assert "README.md's heading" in err and "Acme\\x1b= Board" in err and "--source-title" in err
    assert cli.main(["template", "add", "board", "--from", str(source), "--dry-run", "--source-title", "Acme Board"]) == 0


@pytest.mark.parametrize("flag", ["--title", "--source-title"])
def test_refuses_a_title_flag_with_control_characters(repo, tmp_path, flag):
    project = new_project(tmp_path)
    new = ["new", "x", "--dir", str(tmp_path / "x"), "--no-install", "--no-git"]
    args = new if flag == "--title" else ["template", "add", "x", "--from", str(project), "--dry-run"]
    with pytest.raises(SystemExit, match="has control characters"):
        cli.main([*args, flag, "X\x1b[2J"])


@posix_only
def test_summary_escapes_paths_from_the_source(repo, tmp_path, capsys):
    source = tmp_path / "acme"
    hidden = "\x1b[8m"
    write(
        source,
        {
            "pyproject.toml": '[project]\nname = "acme-board"\n',
            f".env.{hidden}": "X=1\n",  # left out
            f"app{hidden}/package.json": "{}\n",  # where it installs
            f"src{hidden}/acme_board.py": "TITLE = 'Acme Board'\n",  # a path that keeps the name
        },
    )
    git(source.parent, "init", "-q", "-b", "main", str(source))
    commit(source, "acme")

    assert cli.main(["template", "add", "board", "--from", str(source), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "\x1b" not in out
    assert ".env.\\x1b[8m" in out and "app\\x1b[8m: npm install" in out and "src\\x1b[8m/acme_board.py" in out
