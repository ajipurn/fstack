"""Agents' tables are its own revision's, 0016 (alembic/versions/agents/): a branch of its own
on 0013, beside the core's."""

import io
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command

from app.db.migrations import VERSION_TABLE, alembic_config, check_schema, migrate
from app.db.session import engine_for
from app.db.tables import metadata
from tests.test_migrations import schema_diff, tables

TABLES = {
    "master_agents",
    "trans_agent_notes",
    "trans_agent_runs",
    "trans_agent_sessions",
    "trans_agent_steps",
}


def versions(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(
            connection.execute(sa.text(f"SELECT version_num FROM {VERSION_TABLE}")).scalars()
        )


def test_alembic_heads_lists_agents_beside_the_core() -> None:
    config = alembic_config()
    config.stdout = io.StringIO()
    command.heads(config)
    assert {"0014 (head)", "0016 (agents) (head)"} <= set(config.stdout.getvalue().splitlines())


def test_a_new_database_gets_agents_tables_from_0016(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'new.db'}"
    command.upgrade(alembic_config(url), "0014")  # the core's revisions
    assert not TABLES & tables(url)
    migrate(url)
    assert tables(url) >= TABLES and "0016" in versions(url)
    check_schema(url)
    assert schema_diff(url) == []  # as tables.py has them


def test_a_database_at_0014_that_has_agents_tables_keeps_them(tmp_path: Path) -> None:
    """0013 made them before Agents was a feature (and 0.12.0's revisions did): 0016 adopts
    them, rows and all."""
    url = f"sqlite:///{tmp_path / 'old.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        for name in sorted(TABLES):
            metadata.tables[name].create(connection)
        connection.execute(
            sa.text(
                "INSERT INTO master_agents (id, name, prompt_key, provider_id, model, tools,"
                " created_at, updated_at)"
                " VALUES ('kept', 'Ops Helper', 'agent-ops-helper', 'p1', 'm', '[]', '2026',"
                " '2026')"
            )
        )
    with pytest.raises(RuntimeError, match="migrations are pending"):
        check_schema(url)
    migrate(url)
    check_schema(url)
    assert "0016" in versions(url)
    with engine_for(url).connect() as connection:
        kept = connection.execute(sa.text("SELECT id FROM master_agents")).scalars().all()
    assert kept == ["kept"]
    assert schema_diff(url) == []


def test_a_database_with_only_some_of_agents_tables_is_left_as_it_is(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'part.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        metadata.tables["master_agents"].create(connection)
    with pytest.raises(RuntimeError, match="has master_agents but not trans_agent_notes"):
        migrate(url)
    assert tables(url) & TABLES == {"master_agents"} and "0016" not in versions(url)
