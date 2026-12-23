"""`fstack new`: a project from a template."""

from __future__ import annotations

import argparse
import base64
import getpass
import os
import re
import secrets
import shlex
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

from fstack import __version__, merge
from fstack.answers import ANSWER_FLAGS, HEX, Answers, Names, write_meta
from fstack.output import FstackError, fail, ok, shown, step, styled, warn
from fstack.source import installed_source
from fstack.template import Template, known_features, known_parts, write_tree
from fstack.tools import find, program

ENV_EXAMPLE = "backend/.env.example"
GENERATED = "generated"


def root_password() -> tuple[str, str]:
    """Local MySQL's root password and where it came from. $DB_ROOT_PASSWORD wins (a
    server that already runs); otherwise ask. Enter, or no terminal to ask on, generates
    one for the MySQL the project's `db-up` starts: never a well-known one like `root`."""
    if value := os.environ.get("DB_ROOT_PASSWORD"):
        return value, "from $DB_ROOT_PASSWORD"
    if sys.stdin.isatty():
        entered = getpass.getpass("  MySQL root password (DB_ROOT_PASSWORD isn't set; Enter = generate one): ")
        if entered:
            return entered, "as entered"
    return secrets.token_urlsafe(24), GENERATED


def env_path(dest: Path, rel: str = "backend/.env") -> Path:
    """Where `rel` really is. `--force` writes into a folder that may hold anyone's files:
    refuse a link there that leads outside it, as write_tree does."""
    try:
        return merge.resolve(dest, rel)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc


def write_env(dest: Path, database_url: str | None, names: Names, password: str) -> bool:
    """backend/.env with fresh secrets. Returns True when it was created.

    Without --database-url the project connects to local MySQL as root with
    `password`; `make seed` creates the database.
    """
    example = env_path(dest, ENV_EXAMPLE)
    env = env_path(dest)
    if not example.is_file() or os.path.lexists(env):
        return False
    text = example.read_text(encoding="utf-8")
    key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
    text = text.replace("APP_ENCRYPTION_KEY=\n", f"APP_ENCRYPTION_KEY={key}\n", 1)
    text = text.replace("APP_ACCESS_KEY=\n", f"APP_ACCESS_KEY={secrets.token_urlsafe(32)}\n", 1)
    if not database_url:
        encoded = quote(password, safe="")
        example_scheme = re.search(r"^APP_DATABASE_URL=(mysql(?:\+\w+)?)://", text, flags=re.M)
        scheme = example_scheme[1] if example_scheme else "mysql+pymysql"
        database_url = f"{scheme}://root:{encoded}@127.0.0.1:3306/{names.snake}"
    line = f"APP_DATABASE_URL={database_url}"
    text = re.sub(r"^APP_DATABASE_URL=.*$", lambda _: line, text, flags=re.M)
    # Created 0600, not 0666 & ~umask and narrowed after: no window where others can read the
    # secrets. Only ever a new file: never through a link, never over one that showed up since.
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    fd = os.open(env, flags, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        if merge.HAS_MODES:
            os.fchmod(fd, 0o600)  # the file just made, whatever the path holds by now
    return True


def env_password(dest: Path, database_url: str | None = None) -> tuple[str, str]:
    """The root password that a new backend/.env in `dest` needs, asked for before anything is
    written, and where it came from: neither when that file exists or `database_url` has it.
    A link there that leads out is refused now."""
    if os.path.lexists(env_path(dest)) or database_url:
        return "", ""
    return root_password()


def say_env(password_source: str) -> None:
    ok("backend/.env created with fresh secrets (sign in with APP_ACCESS_KEY)")
    if password_source == GENERATED:
        ok("MySQL root password generated into backend/.env (APP_DATABASE_URL): db-up starts MySQL with it")
        warn("for a MySQL that already runs, use its password: export DB_ROOT_PASSWORD before you run fstack, or edit backend/.env")
    elif password_source:
        ok(f"MySQL root password {password_source}")


def run(cmd: list[str], cwd: Path, label: str) -> bool:
    step(label)
    # By full path: Windows runs `pnpm.cmd` only when named, not as `pnpm`.
    proc = subprocess.run([program(cmd[0]), *cmd[1:]], cwd=cwd)
    if proc.returncode != 0:
        fail(f"{label} failed ({' '.join(cmd)})")
        return False
    return True


def ask_parts(template: Template) -> frozenset[str] | None:
    """The parts picked from a list: every one (the first choice), or one alone; None after
    Ctrl-C."""
    import questionary  # only a terminal needs it, so only this and ask_features import it

    together = f"Fullstack — {' and '.join(part.title.lower() for part in template.parts.values())} in one project"
    choices = [questionary.Choice(together, value=frozenset(template.parts))]
    choices += [questionary.Choice(f"{p.title} — {p.about}", value=frozenset({name})) for name, p in template.parts.items()]
    try:
        return questionary.select("Project", choices).unsafe_ask()
    except KeyboardInterrupt:
        return None


def ask_features(template: Template) -> frozenset[str] | None:
    """The features ticked in a checklist that starts with none ticked; None after Ctrl-C."""
    import questionary

    choices = [questionary.Choice(f"{f.title} — {f.about}", value=name) for name, f in template.features.items()]
    hint = "(space to tick, Enter when done; none = the core alone)"
    try:
        return frozenset(questionary.checkbox("Features", choices, instruction=hint).unsafe_ask())
    except KeyboardInterrupt:
        return None


def on_a_terminal() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty()


def pick_parts(template: Template, only: frozenset[str] | None, ask: bool) -> frozenset[str] | None:
    """The parts the project gets: the one --only names, else the ones picked from a list on a
    terminal (when `ask`), else every one. None when the list was cancelled."""
    if only is not None:
        return only
    if ask and template.parts and on_a_terminal():
        return ask_parts(template)
    return frozenset(template.parts)


def pick_features(template: Template, named: frozenset[str] | None) -> frozenset[str] | None:
    """The features the project gets: the ones --with `named`, else the ones ticked in a
    checklist on a terminal, else none. None when the checklist was cancelled."""
    if named is not None:
        return named
    if not template.features:
        return frozenset()
    if on_a_terminal():
        return ask_features(template)
    names = ", ".join(template.features)
    step(f"no terminal, so no checklist: no features. --with <feature> adds one ({names}), now or in `fstack update`")
    return frozenset()


def _summary(template: Template, answers: Answers) -> str:
    parts = [template.name]
    if template.parts:
        parts.append(" + ".join(name for name in template.parts if name in (answers.parts or template.parts)))
    parts += [f"api :{answers.api_port}"] if answers.api_port is not None else []
    parts += [f"web :{answers.web_port}"] if answers.web_port is not None else []
    parts += [f"pm {answers.pm}"] if answers.pm is not None else []
    if template.features:
        chosen = [name for name in template.features if name in answers.features]
        parts.append(f"features {', '.join(chosen)}" if chosen else "no features")
    return " · ".join(parts)


def cmd_new(args: argparse.Namespace) -> int:
    names = Names.from_raw(args.name, args.title)
    dest = Path(args.dir or names.slug).expanduser().resolve()
    if dest.exists() and any(dest.iterdir()) and not args.force:
        fail(f"{dest} already exists and is not empty (use --force to write into it)")
        return 1
    if args.accent and not HEX.fullmatch(args.accent):
        fail("--accent must be a 6-digit hex color, e.g. #ffbe25")
        return 1
    source = installed_source()
    template = source.template(args.template)
    only = known_parts(template, [args.only], "--only") if args.only else None
    named = known_features(template, args.features, "--with") if args.features else None

    print(f"\n  {styled('1', names.title)}  {styled('2', str(dest))}\n")
    # Ask before writing anything, so Ctrl-C leaves no half-made project. --with alone is the
    # whole template with those features: nothing to ask.
    parts = pick_parts(template, only, ask=named is None)
    features = None if parts is None else pick_features(template, named)
    if parts is None or features is None:
        fail("cancelled: nothing was written")
        return 130
    template = source.template(args.template, parts)
    given = {key: getattr(args, key) for key in ANSWER_FLAGS}
    asker = f"the {template.name} template" if len(parts) == len(template.parts) else f"a project with only its {', '.join(parts)}"
    for key, value in given.items():
        if value is not None and key not in template.asks:
            warn(f"{asker} doesn't use {ANSWER_FLAGS[key]}: ignored")
    asked = {key: value for key, value in given.items() if key in template.asks}

    answers = Answers(names, **asked, features=features, parts=parts or None).with_defaults(template.asks)
    tree = source.render(template, answers)
    has_env = ENV_EXAMPLE in tree
    if args.database_url and not has_env:
        warn(f"{asker} has no backend/.env: --database-url ignored")
    password, password_source = env_password(dest, args.database_url) if has_env else ("", "")
    write_tree(tree, dest)
    dirty = template.name in source.dirty
    write_meta(dest, answers, template, source.commit, dirty)
    created_env = has_env and write_env(dest, args.database_url, names, password)
    ok(f"files written ({len(tree)})  {_summary(template, answers)}")
    if created_env:
        say_env(password_source)
    if source.commit is None:
        warn("can't tell which fstack commit this is: `fstack update` will need --from <rev>")
    elif dirty:
        warn(f"the {template.name} template has uncommitted changes (noted in .fstack.json): commit them in fstack")

    fields = answers.fields()
    if not args.no_install:
        for where, command in template.install:
            cmd = shlex.split(command.format_map(fields))
            label = " ".join(cmd) if where == "." else f"{where}: {' '.join(cmd)}"
            if find(cmd[0]):
                run(cmd, dest / where, label)
            else:
                warn(f"{cmd[0]} not found — skipped {label}")

    if not args.no_git and (git := find("git")) and not (dest / ".git").exists():
        subprocess.run([git, "init", "-q", "-b", "main"], cwd=dest)
        subprocess.run([git, "add", "-A"], cwd=dest)
        subprocess.run(
            [git, "commit", "-q", "-m", f"chore: scaffold {names.slug} from fstack {__version__}"],
            cwd=dest,
        )
        ok("git repository initialised")

    steps = [(cmd.format_map(fields), comment and "# " + comment.format_map(fields)) for cmd, comment in template.next]
    width = max((len(cmd) for cmd, _ in steps), default=0)
    try:
        where = os.path.relpath(dest)
    except ValueError:  # Windows: on another drive than the current folder
        where = str(dest)
    print(f"\n  Next:\n    cd {shlex.quote(where) if ' ' in where else where}")
    for cmd, comment in steps:
        print(f"    {cmd:<{width}}  {styled('2', comment)}".rstrip())
    print()
    if len(parts) == 1 < len(template.parts) and (note := template.parts[min(parts)].alone):
        step(note.format_map(fields))
        print()
    return 0
