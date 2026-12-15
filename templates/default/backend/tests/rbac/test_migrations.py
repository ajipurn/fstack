"""Members and roles' tables are its own revision's, 0017 (alembic/versions/rbac/): a branch of
its own on 0014, the core's revision that gives sessions and audit events their member."""

import io
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.script import ScriptDirectory

from app.db.migrations import VERSION_TABLE, alembic_config, check_schema, migrate
from app.db.session import engine_for
from app.db.tables import metadata
from tests.test_migrations import schema_diff, tables

TABLES = {"sys_members", "sys_roles"}


def versions(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(
            connection.execute(sa.text(f"SELECT version_num FROM {VERSION_TABLE}")).scalars()
        )


def rows(url: str, table: str) -> list[str]:
    with engine_for(url).connect() as connection:
        return list(connection.execute(sa.text(f"SELECT id FROM {table} ORDER BY id")).scalars())


def test_alembic_heads_lists_rbac_where_the_core_ends() -> None:
    config = alembic_config()
    config.stdout = io.StringIO()
    command.heads(config)
    heads = set(config.stdout.getvalue().splitlines())
    assert "0017 (rbac) (head)" in heads
    assert "0014 (head)" not in heads  # 0017 follows it


def test_a_new_database_gets_rbacs_tables_and_roles_from_0017(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'new.db'}"
    command.upgrade(alembic_config(url), "0014")  # the core's revisions
    assert not TABLES & tables(url)
    migrate(url)
    assert tables(url) >= TABLES and "0017" in versions(url)
    assert rows(url, "sys_roles") == ["admin", "editor", "viewer"]
    check_schema(url)
    assert schema_diff(url) == []  # as tables.py has them


def test_a_database_at_0014_that_has_rbacs_tables_keeps_them(tmp_path: Path) -> None:
    """0014 made them before Members and roles were a feature: 0017 adopts them, rows and
    all, and adds no roles."""
    url = f"sqlite:///{tmp_path / 'old.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        for name in ("sys_roles", "sys_members"):  # a member's role is a foreign key
            metadata.tables[name].create(connection)
        connection.execute(
            sa.text(
                "INSERT INTO sys_roles (id, name, permissions, created_at, updated_at)"
                " VALUES ('kept', 'Auditors', '[\"usage.view\"]', '2026', '2026')"
            )
        )
        connection.execute(
            sa.text(
                "INSERT INTO sys_members (id, name, role_id, key_hash, key_created_at,"
                " created_at, updated_at) VALUES ('m1', 'Jo', 'kept', 'h', '2026', '2026', '2026')"
            )
        )
    with pytest.raises(RuntimeError, match="migrations are pending"):
        check_schema(url)
    migrate(url)
    check_schema(url)
    assert "0017" in versions(url)
    assert rows(url, "sys_roles") == ["kept"] and rows(url, "sys_members") == ["m1"]
    assert schema_diff(url) == []


def test_a_database_with_only_one_of_rbacs_tables_is_left_as_it_is(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'part.db'}"
    config = alembic_config(url)
    command.upgrade(config, "0014")
    for head in ScriptDirectory.from_config(config).get_heads():
        if head != "0017":
            command.upgrade(config, head)  # every other feature's: only 0017 is left to run
    with engine_for(url).begin() as connection:
        metadata.tables["sys_roles"].create(connection)
    before = (tables(url), versions(url))
    with pytest.raises(RuntimeError, match="has sys_roles but not sys_members"):
        migrate(url)
    assert (tables(url), versions(url)) == before  # nothing was changed
    assert rows(url, "sys_roles") == []  # nor any role made
