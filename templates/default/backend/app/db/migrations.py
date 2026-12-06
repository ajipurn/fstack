"""Alembic is the only migrator — no create_all, never edit an applied revision."""

import re
from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, make_url, text
from sqlalchemy.pool import NullPool

from app.core.config import BACKEND_ROOT
from app.db.session import database_url, engine_for
from app.db.tables import LEGACY_PREFIX

# Alembic's bookkeeping is the framework's own machinery, so it's a sys_ table; having our
# own keeps another app's Alembic in the same database on its `alembic_version`.
VERSION_TABLE = "sys_alembic_version"

# fstack's revisions have four-digit ids: default's 0001–0999, an overlay template's its own
# thousand (1001–1999 for the first); a project's are Alembic's hex.
FSTACK_REVISION = re.compile(r"\d{4}")

# ── Databases made by older versions ─────────────────────────────────────────
# 0.4.0–0.6.0 named every table fstack_* and kept the revision in fstack_alembic_version.
# Revisions 0001–0003 still create those names; 0004 gives them master_/trans_/sys_ ones.
LEGACY_VERSION_TABLE = f"{LEGACY_PREFIX}alembic_version"
# Before 0.4.0 they had bare names and the revision was in `alembic_version`
# (ai_tasks only exists before revision 0002).
UNPREFIXED = (
    "sessions",
    "login_attempts",
    "audit_events",
    "providers",
    "prompts",
    "prompt_versions",
    "model_prices",
    "llm_calls",
    "jobs",
    "worker_heartbeats",
    "ai_tasks",
)


def table_renames(script: ScriptDirectory) -> dict[str, str]:
    """Revision 0004's map: a table's fstack_* name → its master_/trans_/sys_ one."""
    return script.get_revision("0004").module.RENAMES


def adopt_legacy_version_table(connection: sa.Connection, renames: dict[str, str]) -> bool:
    """Move a 0.4.0–0.6.0 database's revision from LEGACY_VERSION_TABLE to VERSION_TABLE,
    so Alembic finds it and runs what's left (revision 0004 renames the tables). Returns
    whether it moved. Runs under the migration lock, before the revisions."""
    names = set(sa.inspect(connection).get_table_names())
    if VERSION_TABLE in names or LEGACY_VERSION_TABLE not in names:
        return False
    _refuse_taken(names, {old: new for old, new in renames.items() if old in names})
    _rename_tables(connection, [(LEGACY_VERSION_TABLE, VERSION_TABLE)])
    connection.commit()
    return True


def adopt_unprefixed(
    connection: sa.Connection, revisions: set[str], renames: dict[str, str]
) -> list[str]:
    """Give a database migrated before 0.4.0 the fstack_* names its next revisions expect.
    Returns the tables renamed (none when there's nothing to adopt).

    Such a database keeps its revision in `alembic_version` and fstack's tables under
    their bare names. Only when that revision is one of ours, and those tables are
    there, are they renamed and `alembic_version` becomes VERSION_TABLE; another
    app's Alembic history is never touched. Revision 0004 then moves the tables to their
    master_/trans_/sys_ names and renames their CHECK and foreign keys, which still have
    the bare-name form (ck_jobs_…). Runs under the migration lock, before the revisions.
    """
    names = set(sa.inspect(connection).get_table_names())
    if {VERSION_TABLE, LEGACY_VERSION_TABLE} & names or "alembic_version" not in names:
        return []
    if not {"prompts", "prompt_versions", "llm_calls"} <= names:
        return []
    stamped = {
        row[0] for row in connection.execute(text("SELECT version_num FROM alembic_version"))
    }
    if not stamped or not stamped <= revisions:
        return []
    _refuse_taken(
        names,
        {old: new for old, new in renames.items() if old.removeprefix(LEGACY_PREFIX) in names},
    )
    renamed = [(name, LEGACY_PREFIX + name) for name in UNPREFIXED if name in names]
    _rename_tables(connection, [*renamed, ("alembic_version", VERSION_TABLE)])
    connection.commit()
    return [new for _, new in renamed]


def _refuse_taken(names: set[str], renames: dict[str, str]) -> None:
    """Stop before anything changes when a name revision 0004 gives is already taken:
    it would fail there, with the revision already moved where older code doesn't look."""
    taken = sorted(new for new in renames.values() if new in names)
    if taken:
        raise RuntimeError(
            "Revision 0004 renames fstack's tables, but this database already has"
            f" {', '.join(taken)} (another app's, or another fstack project's)."
            " Nothing was changed: give this project a database of its own."
        )


def _rename_tables(connection: sa.Connection, pairs: list[tuple[str, str]]) -> None:
    quote = connection.dialect.identifier_preparer.quote
    if connection.dialect.name == "mysql":  # one atomic statement
        connection.execute(
            text("RENAME TABLE " + ", ".join(f"{quote(a)} TO {quote(b)}" for a, b in pairs))
        )
    else:  # SQLite (tests)
        for old, new in pairs:
            connection.execute(text(f"ALTER TABLE {quote(old)} RENAME TO {quote(new)}"))


def ensure_database(url: str | None = None) -> str | None:
    """Create the MySQL database when the server doesn't have it yet.

    A shared dev server (Apple container's one `mysql`, Homebrew…) hosts every
    project, so nothing else creates it. Returns the name it created, or None.
    """
    target = make_url(database_url(url))
    if target.get_backend_name() != "mysql" or not target.database:
        return None
    # URL.set(database=None) means "unchanged"; _replace really drops it.
    server = create_engine(
        target._replace(database=None), poolclass=NullPool, connect_args={"connect_timeout": 10}
    )
    try:
        with server.connect() as connection:
            found = connection.execute(
                text("SELECT 1 FROM information_schema.schemata WHERE schema_name = :name"),
                {"name": target.database},
            ).first()
            if found:
                return None
            quoted = target.database.replace("`", "``")
            connection.execute(
                text(f"CREATE DATABASE `{quoted}` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin")
            )
            connection.commit()
    finally:
        server.dispose()
    return target.database


def alembic_config(url: str | None = None) -> Config:
    config = Config(str(BACKEND_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_ROOT / "alembic"))
    config.attributes["database_url"] = database_url(url)
    return config


def migrate(url: str | None = None) -> None:
    command.upgrade(alembic_config(url), "head")


def check_schema(url: str | None = None) -> None:
    config = alembic_config(url)
    heads = set(ScriptDirectory.from_config(config).get_heads())
    with engine_for(database_url(url)).connect() as connection:
        context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
        current = set(context.get_current_heads())
    if current != heads:
        raise RuntimeError("Database migrations are pending. Run `uv run tasks.py migrate`.")


def merge_heads(config: Config | None = None, message: str = "fstack update") -> str | None:
    """Join the project's own revisions and fstack's new ones into one head, after an
    `fstack update` brought revisions (`uv run python -m app.cli.merge_heads`). A new
    database then runs the project's first, as its existing databases did: they were
    written for the tables as they were before the update. Returns the merge revision,
    or None when there's one head."""
    config = config or alembic_config()
    heads = ScriptDirectory.from_config(config).get_heads()
    if len(heads) < 2:
        return None
    fstack = [head for head in heads if FSTACK_REVISION.fullmatch(head)]
    own = [head for head in heads if head not in fstack]
    if not fstack or not own:
        raise RuntimeError(f"Heads {', '.join(heads)}: join them with `uv run alembic merge`.")
    # Alembic runs a merge's parents last to first; check that instead of trusting it.
    for parents in ([*fstack, *own], [*own, *fstack]):
        merge = command.merge(config, parents, message=message)
        if merge is not None and _runs_first(ScriptDirectory.from_config(config), own, fstack):
            return merge.revision
        if merge is not None:
            Path(merge.path).unlink()
    raise RuntimeError("Alembic won't run the project's revisions first: merge them by hand.")


def _runs_first(script: ScriptDirectory, first: list[str], then: list[str]) -> bool:
    """Whether a new database runs what only `first` leads to before what only `then` does."""
    order = [rev.revision for rev in reversed(list(script.iterate_revisions("heads", "base")))]

    def reach(heads: list[str]) -> set[str]:
        return {rev.revision for rev in script.iterate_revisions(tuple(heads), "base")}

    mine, theirs = reach(first), reach(then)
    return max(map(order.index, mine - theirs)) < min(map(order.index, theirs - mine))
