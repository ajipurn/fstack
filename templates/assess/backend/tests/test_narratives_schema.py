"""Revisions 1001 (the narratives tables) and 1002 (their settings): each stops before
creating anything when a name is taken, comes off and back, and leaves the schema as
app/db/tables_narratives.py says."""

import pytest
import sqlalchemy as sa
from alembic import command

from app.db import tables_narratives
from app.db.migrations import alembic_config, migrate
from app.db.session import engine_for
from tests.test_migrations import schema_diff, tables

NARRATIVES = {
    value.name for value in vars(tables_narratives).values() if isinstance(value, sa.Table)
}
SETTINGS = "sys_narrative_settings"


def test_the_module_has_fifteen_tables_with_plain_names() -> None:
    assert len(NARRATIVES) == 15
    assert all(name.startswith(("master_", "trans_", "sys_")) for name in NARRATIVES)
    assert not any("narratives_" in name or "assess" in name for name in NARRATIVES)


def test_the_revisions_come_off_and_back(any_database: str) -> None:
    url = any_database
    assert tables(url) >= NARRATIVES
    command.downgrade(alembic_config(url), "1001")
    assert NARRATIVES - tables(url) == {SETTINGS}
    command.downgrade(alembic_config(url), "0005")
    assert not NARRATIVES & tables(url)
    migrate(url)
    assert tables(url) >= NARRATIVES
    assert schema_diff(url) == []


def test_revision_1001_stops_when_a_name_is_taken(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0005")
    with engine_for(url).begin() as connection:
        connection.execute(sa.text("CREATE TABLE trans_participants (id INTEGER PRIMARY KEY)"))
    with pytest.raises(RuntimeError, match="already has trans_participants: nothing was changed"):
        migrate(url)
    assert NARRATIVES & tables(url) == {"trans_participants"}


def test_revision_1002_stops_when_its_name_is_taken(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "1001")
    with engine_for(url).begin() as connection:
        connection.execute(sa.text(f"CREATE TABLE {SETTINGS} (id INTEGER PRIMARY KEY)"))
    with pytest.raises(RuntimeError, match=f"already has {SETTINGS}: nothing was changed"):
        migrate(url)
