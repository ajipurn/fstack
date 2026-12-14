"""Alembic is the only migrator — no create_all, never edit an applied revision."""

import re
from collections.abc import Collection
from pathlib import Path

import sqlalchemy as sa
from alembic import command, op
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, make_url, text
from sqlalchemy.pool import NullPool

from app.core.config import BACKEND_ROOT
from app.db.session import database_url, engine_for

# Alembic's bookkeeping is the framework's own machinery, so it's a sys_ table; having our
# own keeps another app's Alembic in the same database on its `alembic_version`.
VERSION_TABLE = "sys_alembic_version"

# fstack's revisions have four-digit ids, 0001–0999; a project's are Alembic's hex.
FSTACK_REVISION = re.compile(r"\d{4}")

# ── Databases from before the template's revisions were merged ────────────────
# fstack's revisions 0001–0012 are merged into 0013. A database still at one of them (in
# VERSION_TABLE, or, older still, in fstack_alembic_version or a bare alembic_version) is
# migrated with fstack 0.12.0's template first: Alembic can't find those revisions here.
MERGED = frozenset(f"{n:04d}" for n in range(1, 13))
OLD_VERSION_TABLES = ("fstack_alembic_version", "alembic_version")


def refuse_merged(connection: sa.Connection) -> None:
    """Stop before any revision runs on a database at a revision 0013 replaced. Another
    app's history in `alembic_version` (Alembic's hex ids) isn't fstack's and doesn't count."""
    names = set(sa.inspect(connection).get_table_names())
    quote = connection.dialect.identifier_preparer.quote
    stamped: set[str] = set()
    for table in (VERSION_TABLE, *OLD_VERSION_TABLES):
        if table in names:
            stamped |= {
                row[0]
                for row in connection.execute(text(f"SELECT version_num FROM {quote(table)}"))
            }
    if old := sorted(stamped & MERGED):
        raise RuntimeError(
            f"This database is at fstack revision {old[-1]}, from before fstack merged its"
            " revisions into 0013. Nothing was changed: migrate it with the project as it was"
            " before this update (fstack 0.12.0's template), then migrate again."
        )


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
    """Every revision there is to run: the core's and each feature's (one head each)."""
    command.upgrade(alembic_config(url), "heads")


def check_schema(url: str | None = None) -> None:
    config = alembic_config(url)
    heads = set(ScriptDirectory.from_config(config).get_heads())
    with engine_for(database_url(url)).connect() as connection:
        context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
        current = set(context.get_current_heads())
    if current != heads:
        raise RuntimeError("Database migrations are pending. Run `uv run tasks.py migrate`.")


def merge_heads(config: Config | None = None, message: str = "fstack update") -> str | None:
    """Join the heads into one (`uv run python -m app.cli.merge_heads`, and `tasks.py
    revision` before it writes one). After an `fstack update` brought revisions, the
    project's own and fstack's new ones: a new database then runs the project's first, as
    its existing databases did, since they were written for the tables as they were before
    the update. Heads that are all fstack's (the core's and each feature's) are joined as
    they are: nothing orders them. Returns the merge revision, or None when there's one head."""
    config = config or alembic_config()
    heads = ScriptDirectory.from_config(config).get_heads()
    if len(heads) < 2:
        return None
    fstack = [head for head in heads if FSTACK_REVISION.fullmatch(head)]
    own = [head for head in heads if head not in fstack]
    if not own:
        return command.merge(config, sorted(fstack), message=message).revision
    if not fstack:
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


def adopt(tables: Collection[str]) -> bool:
    """For a feature's first revision, which makes `tables`: True when the database has them
    all already (made before the feature had revisions of its own), so the revision adopts
    them and changes nothing (`if adopt(TABLES): return`); False when it has none, or there
    is no database to look at (`alembic upgrade --sql`), so the revision makes them. With
    only some of them, it raises before anything is changed (MySQL commits each table on
    its own)."""
    if op.get_context().as_sql:
        return False
    found = set(sa.inspect(op.get_bind()).get_table_names())
    there = sorted(name for name in tables if name in found)
    missing = sorted(name for name in tables if name not in found)
    if there and missing:
        raise RuntimeError(
            f"This database has {', '.join(there)} but not {', '.join(missing)}, which are made"
            " together. Nothing was changed: drop the ones it has if they are left from this"
            " project, or give it a database of its own if they are another app's."
        )
    return not missing
