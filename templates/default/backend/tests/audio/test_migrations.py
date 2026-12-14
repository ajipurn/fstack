"""Audio's tables are its own revision's, 0015 (alembic/versions/audio/): a branch of its own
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

TABLES = {"trans_recordings", "trans_transcripts"}


def versions(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(
            connection.execute(sa.text(f"SELECT version_num FROM {VERSION_TABLE}")).scalars()
        )


def test_alembic_heads_lists_audio_beside_the_core() -> None:
    config = alembic_config()
    config.stdout = io.StringIO()
    command.heads(config)
    assert {"0014 (head)", "0015 (audio) (head)"} <= set(config.stdout.getvalue().splitlines())


def test_a_new_database_gets_audios_tables_from_0015(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'new.db'}"
    command.upgrade(alembic_config(url), "0014")  # the core's revisions
    assert not TABLES & tables(url)
    migrate(url)
    assert tables(url) >= TABLES and "0015" in versions(url)
    check_schema(url)
    assert schema_diff(url) == []  # as tables.py has them


def test_a_database_at_0014_that_has_audios_tables_keeps_them(tmp_path: Path) -> None:
    """0013 made them before Audio was a feature (and 0.12.0's revisions did): 0015 adopts
    them, rows and all."""
    url = f"sqlite:///{tmp_path / 'old.db'}"
    command.upgrade(alembic_config(url), "0014")
    with engine_for(url).begin() as connection:
        for name in sorted(TABLES):
            metadata.tables[name].create(connection)
        connection.execute(
            sa.text(
                "INSERT INTO trans_recordings (id, name, file_id, source, duration_s,"
                " sample_rate, bytes, peaks, created_at)"
                " VALUES ('kept', 'Interview', 'f1', 'upload', 1.5, 16000, 100, '[]', '2026')"
            )
        )
    with pytest.raises(RuntimeError, match="migrations are pending"):
        check_schema(url)
    migrate(url)
    check_schema(url)
    assert "0015" in versions(url)
    with engine_for(url).connect() as connection:
        kept = connection.execute(sa.text("SELECT id FROM trans_recordings")).scalars().all()
    assert kept == ["kept"]
    assert schema_diff(url) == []
