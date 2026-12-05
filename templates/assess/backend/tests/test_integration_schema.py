"""Revision 1002 (integration's tables, and trans_rating_imports.kind): it stops before
creating anything when a name is taken, comes off and back, and leaves the schema as
app/db/tables_integration.py says."""

import pytest
import sqlalchemy as sa
from alembic import command

from app.db import tables_integration, tables_narratives
from app.db.migrations import alembic_config, migrate
from app.db.session import engine_for
from tests.test_migrations import columns, schema_diff, tables


def names(module: object) -> set[str]:
    return {value.name for value in vars(module).values() if isinstance(value, sa.Table)}


INTEGRATION = names(tables_integration)
NARRATIVES = names(tables_narratives)


def test_the_module_has_nine_tables_with_plain_names() -> None:
    assert len(INTEGRATION) == 9
    assert all(name.startswith(("master_", "trans_")) for name in INTEGRATION)
    assert not any("assess" in name for name in INTEGRATION) and not INTEGRATION & NARRATIVES


def test_the_revision_comes_off_and_back(any_database: str) -> None:
    url = any_database
    assert tables(url) >= INTEGRATION
    assert "kind" in columns(url, "trans_rating_imports")
    command.downgrade(alembic_config(url), "1001")
    assert not INTEGRATION & tables(url)
    assert tables(url) >= NARRATIVES  # 1001's stay
    assert "kind" not in columns(url, "trans_rating_imports")
    migrate(url)
    assert tables(url) >= INTEGRATION
    assert "kind" in columns(url, "trans_rating_imports")
    assert schema_diff(url) == []


def test_revision_1002_stops_when_a_name_is_taken(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "1001")
    with engine_for(url).begin() as connection:
        connection.execute(
            sa.text("CREATE TABLE master_instruments (code VARCHAR(40) PRIMARY KEY)")
        )
    with pytest.raises(RuntimeError, match="already has master_instruments: nothing was changed"):
        migrate(url)
    assert INTEGRATION & tables(url) == {"master_instruments"}
    assert "kind" not in columns(url, "trans_rating_imports")
