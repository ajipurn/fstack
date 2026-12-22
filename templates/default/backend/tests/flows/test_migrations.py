"""Flows' tables are its own revisions', 0018 and 0021 (alembic/versions/flows/): a branch of
its own on 0014, beside the core's."""

import io
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command

from app.db.migrations import VERSION_TABLE, alembic_config, check_schema, migrate
from app.db.session import engine_for
from app.db.tables import metadata
from tests.test_migrations import schema_diff, tables

TABLES = {"trans_flow_checkpoints", "trans_flow_runs"}


def versions(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(
            connection.execute(sa.text(f"SELECT version_num FROM {VERSION_TABLE}")).scalars()
        )


def test_alembic_heads_lists_flows_beside_the_core() -> None:
    config = alembic_config()
    config.stdout = io.StringIO()
    command.heads(config)
    assert "0021 (flows) (head)" in config.stdout.getvalue().splitlines()


def test_a_new_database_gets_flows_tables_from_its_revisions(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'new.db'}"
    command.upgrade(alembic_config(url), "0014")  # the core's revisions
    assert not TABLES & tables(url)
    migrate(url)
    assert tables(url) >= TABLES and "0021" in versions(url)
    check_schema(url)
    assert schema_diff(url) == []  # as tables.py has them


def test_a_database_that_has_flows_tables_keeps_them(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'old.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        for name in sorted(TABLES, reverse=True):  # runs first: checkpoints refer to it
            metadata.tables[name].create(connection)
        for column in ("graph", "current_nodes"):  # 0021's: such a database is older
            connection.execute(sa.text(f"ALTER TABLE trans_flow_runs DROP COLUMN {column}"))
        connection.execute(
            sa.text(
                "INSERT INTO trans_flow_runs (id, flow, input, provider_id, model, status,"
                " created_at, updated_at) VALUES ('kept', 'digest', '{}', 'p1', 'm', 'queued',"
                " '2026', '2026')"
            )
        )
    migrate(url)
    check_schema(url)
    assert "0021" in versions(url)
    with engine_for(url).connect() as connection:
        kept = connection.execute(sa.text("SELECT id FROM trans_flow_runs")).scalars().all()
    assert kept == ["kept"]
    assert schema_diff(url) == []


def test_a_database_with_only_one_of_flows_tables_is_left_as_it_is(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'part.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        metadata.tables["trans_flow_runs"].create(connection)
    with pytest.raises(RuntimeError, match="has trans_flow_runs but not trans_flow_checkpoints"):
        migrate(url)
    assert tables(url) & TABLES == {"trans_flow_runs"} and "0018" not in versions(url)


def test_deleting_a_run_takes_its_checkpoints(any_database: str) -> None:
    """Their foreign key cascades, on SQLite and on MySQL."""
    with engine_for(any_database).begin() as connection:
        connection.execute(
            sa.text(
                "INSERT INTO trans_flow_runs (id, flow, input, provider_id, model, status,"
                " created_at, updated_at) VALUES ('r1', 'digest', '{}', 'p1', 'm', 'queued',"
                " '2026', '2026')"
            )
        )
        connection.execute(
            sa.text(
                "INSERT INTO trans_flow_checkpoints (id, run_id, invoke_id, node, prev_node,"
                " step, updated_fields, state, created_at)"
                " VALUES ('c1', 'r1', 'i1', 'a', '__start__', 1, '[]', '{}', '2026')"
            )
        )
        connection.execute(sa.text("DELETE FROM trans_flow_runs WHERE id='r1'"))
        left = connection.execute(sa.text("SELECT COUNT(*) FROM trans_flow_checkpoints"))
        assert left.scalar() == 0
