"""Evals' tables are its own revision's, 0022 (alembic/versions/evals/): a branch of its own
on 0014, beside the core's."""

import io
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command

from app.db.migrations import VERSION_TABLE, alembic_config, check_schema, migrate
from app.db.session import engine_for
from app.db.tables import metadata
from tests.test_migrations import schema_diff, tables

# Each after the ones it points to.
TABLES = [
    "master_eval_sets",
    "master_eval_cases",
    "trans_eval_runs",
    "trans_eval_candidates",
    "trans_eval_run_cases",
    "trans_eval_answers",
]


def versions(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(
            connection.execute(sa.text(f"SELECT version_num FROM {VERSION_TABLE}")).scalars()
        )


def before_evals(path: Path) -> str:
    url = f"sqlite:///{path}"
    command.upgrade(alembic_config(url), "0014")  # the core's revisions
    return url


def test_alembic_heads_lists_evals_beside_the_core() -> None:
    config = alembic_config()
    config.stdout = io.StringIO()
    command.heads(config)
    assert "0022 (evals) (head)" in config.stdout.getvalue().splitlines()


def test_a_new_database_gets_evals_tables_from_its_revision(tmp_path: Path) -> None:
    url = before_evals(tmp_path / "new.db")
    assert not set(TABLES) & tables(url)
    migrate(url)
    assert tables(url) >= set(TABLES) and "0022" in versions(url)
    check_schema(url)
    assert schema_diff(url) == []  # as tables.py has them


def test_a_database_that_has_evals_tables_keeps_them(tmp_path: Path) -> None:
    url = before_evals(tmp_path / "old.db")
    with engine_for(url).begin() as connection:
        for name in TABLES:
            metadata.tables[name].create(connection)
        connection.execute(
            sa.text(
                "INSERT INTO master_eval_sets (id, prompt_key, name, checks, created_at,"
                " updated_at) VALUES ('kept', 'rewrite', 'Tone', '[]', '2026', '2026')"
            )
        )
    migrate(url)
    with engine_for(url).connect() as connection:
        kept = connection.execute(sa.text("SELECT id FROM master_eval_sets")).scalars().all()
    assert kept == ["kept"] and "0022" in versions(url)
    assert schema_diff(url) == []


def test_a_database_with_only_some_of_evals_tables_is_left_as_it_is(tmp_path: Path) -> None:
    url = before_evals(tmp_path / "part.db")
    with engine_for(url).begin() as connection:
        metadata.tables["master_eval_sets"].create(connection)
    with pytest.raises(RuntimeError, match="has master_eval_sets but not"):
        migrate(url)
    assert tables(url) & set(TABLES) == {"master_eval_sets"} and "0022" not in versions(url)


def test_taking_the_revision_back_drops_the_tables(any_database: str) -> None:
    command.downgrade(alembic_config(any_database), "evals@0014")
    assert not set(TABLES) & tables(any_database)
