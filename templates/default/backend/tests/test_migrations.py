import io
import re
import shutil
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from app.core.config import BACKEND_ROOT
from app.db.migrations import (
    FSTACK_REVISION,
    LEGACY_PREFIX,
    LEGACY_VERSION_TABLE,
    UNPREFIXED,
    VERSION_TABLE,
    alembic_config,
    check_schema,
    merge_heads,
    migrate,
    table_renames,
)
from app.db.session import engine_for, transaction
from app.db.tables import CATEGORIES, metadata
from app.services import jobs


def tables(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(sa.inspect(connection).get_table_names())


def counts(url: str) -> dict[str, int]:
    with engine_for(url).connect() as connection:
        return {
            name: connection.execute(sa.text(f'SELECT COUNT(*) FROM "{name}"')).scalar()
            for name in sa.inspect(connection).get_table_names()
            if "alembic_version" not in name
        }


def at_head(url: str) -> bool:
    with engine_for(url).connect() as connection:
        context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
        current = set(context.get_current_heads())
    return current == set(ScriptDirectory.from_config(alembic_config(url)).get_heads())


def schema_diff(url: str, target: sa.MetaData = metadata) -> list:
    with engine_for(url).connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={
                "version_table": VERSION_TABLE,
                "compare_type": True,
                "include_name": lambda name, type_, _: type_ != "table" or name in target.tables,
            },
        )
        return compare_metadata(context, target)


def renames(url: str) -> dict[str, str]:
    """Revision 0004's table names: fstack_* (up to 0.6.0) → master_/trans_/sys_."""
    return table_renames(ScriptDirectory.from_config(alembic_config(url)))


def as_0_6_0(url: str) -> None:
    """Put a migrated database back the way 0.4.0–0.6.0 left it: fstack_* tables, the
    revision in fstack_alembic_version."""
    command.downgrade(alembic_config(url), "0003")
    with engine_for(url).begin() as connection:
        connection.execute(sa.text(f"ALTER TABLE {VERSION_TABLE} RENAME TO {LEGACY_VERSION_TABLE}"))
    assert set(renames(url)) | {LEGACY_VERSION_TABLE} <= tables(url)


def test_every_table_follows_the_naming_rule_and_matches_tables_py(database: str) -> None:
    # A project's own tables from before revision 0004 may keep their fstack_ name.
    assert all(name.startswith((*CATEGORIES, LEGACY_PREFIX)) for name in metadata.tables)
    assert all(name.startswith(CATEGORIES) for name in renames(database).values())
    assert set(renames(database).values()) <= set(metadata.tables)
    assert set(metadata.tables) | {VERSION_TABLE} == tables(database)
    assert schema_diff(database) == []


def test_other_apps_tables_and_alembic_history_are_left_alone(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'shared.db'}"
    with engine_for(url).begin() as connection:
        connection.execute(sa.text("CREATE TABLE jobs (id INTEGER PRIMARY KEY)"))
        # Another app's table with one of our category prefixes is still theirs.
        connection.execute(sa.text("CREATE TABLE trans_orders (id INTEGER PRIMARY KEY)"))
        connection.execute(sa.text("CREATE TABLE alembic_version (version_num VARCHAR(32))"))
        connection.execute(sa.text("INSERT INTO alembic_version VALUES ('their_rev')"))
    migrate(url)
    check_schema(url)
    assert {"jobs", "trans_orders", "alembic_version", "trans_jobs", VERSION_TABLE} <= tables(url)
    with engine_for(url).connect() as connection:
        version = connection.execute(sa.text("SELECT version_num FROM alembic_version")).scalar()
    assert version == "their_rev"
    assert schema_diff(url) == []  # autogenerate never proposes dropping their tables


def test_a_projects_own_fstack_table_keeps_its_names(tmp_path: Path) -> None:
    """A table a project added under the fstack_ rule: its revision named its primary key,
    unique and index without the prefix, and tables.py still agrees (no drift)."""
    url = f"sqlite:///{tmp_path / 'own.db'}"
    migrate(url)
    with engine_for(url).begin() as connection:
        connection.execute(
            sa.text(
                "CREATE TABLE fstack_widgets (id VARCHAR(80) NOT NULL, name VARCHAR(80) NOT NULL,"
                " kind VARCHAR(20) NOT NULL, CONSTRAINT pk_widgets PRIMARY KEY (id),"
                " CONSTRAINT uq_widgets_name UNIQUE (name))"
            )
        )
        connection.execute(sa.text("CREATE INDEX ix_widgets_kind ON fstack_widgets (kind)"))
    own = sa.MetaData(naming_convention=metadata.naming_convention)
    for table in metadata.tables.values():
        table.to_metadata(own)
    sa.Table(
        "fstack_widgets",
        own,
        sa.Column("id", sa.String(80), primary_key=True),
        sa.Column("name", sa.String(80), nullable=False, unique=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Index(None, "kind"),
    )
    assert schema_diff(url, own) == []


def test_a_database_from_0_4_to_0_6_takes_the_new_names(database: str) -> None:
    before = counts(database)
    assert before["master_prompts"] and before["master_prompt_versions"]
    as_0_6_0(database)

    migrate(database)
    check_schema(database)
    assert tables(database) == set(metadata.tables) | {VERSION_TABLE}
    assert at_head(database)
    assert counts(database) == before
    assert schema_diff(database) == []
    migrate(database)  # again: nothing left to do
    assert tables(database) == set(metadata.tables) | {VERSION_TABLE}
    assert counts(database) == before


def test_a_name_already_taken_stops_the_upgrade_before_anything_changes(database: str) -> None:
    as_0_6_0(database)
    with engine_for(database).begin() as connection:
        connection.execute(sa.text("CREATE TABLE sys_sessions (id INTEGER PRIMARY KEY)"))
    untouched = tables(database)

    with pytest.raises(RuntimeError, match="already has sys_sessions"):
        migrate(database)
    # 0.6.0's code still finds its tables and its revision.
    assert tables(database) == untouched
    assert VERSION_TABLE not in untouched


def test_a_database_from_before_the_prefix_is_renamed(database: str) -> None:
    before = counts(database)
    del before["sys_settings"]  # revision 0003 makes it again, empty
    # Put it back the way 0.3.0 left it: bare table names, revision in alembic_version.
    command.downgrade(alembic_config(database), "0001")
    with engine_for(database).begin() as connection:
        for name in UNPREFIXED:
            connection.execute(sa.text(f"ALTER TABLE {LEGACY_PREFIX}{name} RENAME TO {name}"))
        connection.execute(sa.text(f"ALTER TABLE {VERSION_TABLE} RENAME TO alembic_version"))
    assert set(UNPREFIXED) | {"alembic_version"} <= tables(database)

    migrate(database)
    check_schema(database)
    assert tables(database) == set(metadata.tables) | {VERSION_TABLE}
    assert at_head(database)
    after = counts(database)
    del after["sys_settings"]
    assert after == before
    assert schema_diff(database) == []


def columns(url: str, table: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return {c["name"] for c in sa.inspect(connection).get_columns(table)}


def indexes(url: str, table: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return {i["name"] for i in sa.inspect(connection).get_indexes(table)}


def execute(url: str, *statements: str) -> None:
    with engine_for(url).begin() as connection:
        for statement in statements:
            connection.execute(sa.text(statement))


def test_revision_0005_comes_off_and_back_keeping_the_rows(any_database: str) -> None:
    url = any_database
    with transaction(url) as db:
        job = jobs.enqueue(db, "llm.run", {}, priority=5)
    command.downgrade(alembic_config(url), "0004")
    assert not {"priority", "progress"} & columns(url, "trans_jobs")
    assert "retry_succeeded" not in columns(url, "trans_llm_calls")
    assert "ix_llm_calls_job_id" not in indexes(url, "trans_llm_calls")

    # MySQL commits each statement of a revision: one stopped half-way is run again.
    execute(
        url,
        "ALTER TABLE trans_jobs ADD COLUMN priority SMALLINT NOT NULL DEFAULT 0",
        "CREATE INDEX ix_llm_calls_job_id ON trans_llm_calls (job_id)",
    )
    migrate(url)
    assert at_head(url)
    assert {"priority", "progress"} <= columns(url, "trans_jobs")
    assert "retry_succeeded" in columns(url, "trans_llm_calls")
    assert "ix_llm_calls_job_id" in indexes(url, "trans_llm_calls")
    assert schema_diff(url) == []
    with transaction(url) as db:
        assert jobs.get(db, job["id"])["priority"] == 0


@pytest.mark.parametrize(
    ("statement", "named"),
    [
        ("ALTER TABLE trans_jobs ADD COLUMN progress INTEGER NULL", "trans_jobs.progress"),
        ("ALTER TABLE trans_jobs ADD COLUMN priority SMALLINT NULL", "trans_jobs.priority"),
        ("CREATE INDEX ix_llm_calls_job_id ON trans_llm_calls (source)", "ix_llm_calls_job_id"),
    ],
)
def test_revision_0005_stops_at_a_project_column_of_its_name(
    any_database: str, statement: str, named: str
) -> None:
    """A column or index already there is skipped only if it is the one 0005 makes: a
    project's own of another shape would break jobs or usage later, so 0005 names it."""
    url = any_database
    command.downgrade(alembic_config(url), "0004")
    execute(url, statement)
    with pytest.raises(RuntimeError, match=re.escape(named)):
        migrate(url)
    assert "retry_succeeded" not in columns(url, "trans_llm_calls")  # nothing was changed


def test_revision_0005_can_be_written_out_offline() -> None:
    """--sql renders every step, for a database at 0004 (nothing is read from it)."""
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0004:0005", sql=True)
    sql = config.output_buffer.getvalue()
    assert "ADD COLUMN priority SMALLINT" in sql and "ADD COLUMN progress LONGTEXT" in sql
    assert "CREATE INDEX ix_jobs_claim ON trans_jobs (status, priority, created_at)" in sql
    assert "CREATE INDEX ix_llm_calls_job_id ON trans_llm_calls (job_id)" in sql
    assert "ADD COLUMN retry_succeeded INTEGER" in sql


def test_revision_0006_comes_off_and_back_keeping_the_rows(any_database: str) -> None:
    from app.llm.backends import Usage
    from app.services import calls

    url = any_database
    with transaction(url) as db:
        call = calls.record(
            db,
            provider={"id": "p", "name": "P", "kind": "openai"},
            model="m",
            prompt_key="k",
            version=None,
            usage=Usage(10, 2),
            cost_usd=None,
            rates=None,
            latency_ms=1,
            status="ok",
        )
    command.downgrade(alembic_config(url), "0005")
    assert "trans_stored_files" not in tables(url)
    assert not {"capability", "audio_seconds", "usage_detail"} & columns(url, "trans_llm_calls")
    assert "unit_rates" not in columns(url, "master_model_prices")
    assert "media_models" not in columns(url, "master_providers")

    # MySQL commits each statement of a revision: one stopped half-way is run again.
    execute(url, "ALTER TABLE trans_llm_calls ADD COLUMN characters INTEGER NOT NULL DEFAULT 0")
    migrate(url)
    assert at_head(url)
    assert schema_diff(url) == []
    with transaction(url) as db:
        row = db.execute(
            "SELECT capability, audio_seconds, characters, input_tokens"
            " FROM trans_llm_calls WHERE id=?",
            (call,),
        ).fetchone()
    assert dict(row) == {
        "capability": "text",
        "audio_seconds": 0,
        "characters": 0,
        "input_tokens": 10,
    }


@pytest.mark.parametrize(
    ("statement", "named"),
    [
        (
            "ALTER TABLE trans_llm_calls ADD COLUMN capability INTEGER NULL",
            "trans_llm_calls.capability",
        ),
        ("ALTER TABLE master_providers ADD COLUMN media_models VARCHAR(20) NULL", "media_models"),
        ("CREATE TABLE trans_stored_files (id VARCHAR(80) PRIMARY KEY)", "trans_stored_files"),
    ],
)
def test_revision_0006_stops_at_a_project_column_or_table_of_its_name(
    any_database: str, statement: str, named: str
) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0005")
    execute(url, statement)
    with pytest.raises(RuntimeError, match=re.escape(named)):
        migrate(url)
    assert "unit_rates" not in columns(url, "master_model_prices")  # nothing was changed


def test_revision_0006_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0005:0006", sql=True)
    sql = config.output_buffer.getvalue()
    assert "ADD COLUMN capability VARCHAR(20) NOT NULL DEFAULT 'text'" in sql
    assert "ADD COLUMN audio_seconds DOUBLE" in sql and "ADD COLUMN unit_rates LONGTEXT" in sql
    assert "ADD COLUMN media_models LONGTEXT" in sql
    assert "CREATE TABLE trans_stored_files" in sql
    assert "CREATE INDEX ix_stored_files_purpose" in sql


def test_revision_0007_comes_off_and_back(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0006")
    assert not {"master_agents", "trans_agent_runs", "trans_agent_steps"} & tables(url)
    assert "run_id" not in columns(url, "trans_llm_calls")
    execute(url, "ALTER TABLE trans_llm_calls ADD COLUMN run_id VARCHAR(80) NULL")
    migrate(url)
    assert at_head(url)
    assert "ix_llm_calls_run_id" in indexes(url, "trans_llm_calls")
    assert schema_diff(url) == []


def test_revision_0007_stops_at_a_project_table_of_its_name(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0006")
    execute(url, "CREATE TABLE trans_agent_runs (id VARCHAR(80) PRIMARY KEY)")
    with pytest.raises(RuntimeError, match="trans_agent_runs"):
        migrate(url)
    assert "master_agents" not in tables(url)  # nothing was changed


def test_revision_0007_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0006:0007", sql=True)
    sql = config.output_buffer.getvalue()
    for table in ("master_agents", "trans_agent_runs", "trans_agent_steps", "trans_agent_notes"):
        assert f"CREATE TABLE {table}" in sql
    assert "ADD COLUMN run_id VARCHAR(80)" in sql


def test_revision_0008_comes_off_and_back(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0007")
    assert not {"trans_recordings", "trans_transcripts"} & tables(url)
    # MySQL commits each table of a revision: one stopped after the first is run again.
    command.upgrade(alembic_config(url), "0008")
    execute(url, "DROP TABLE trans_transcripts", f"UPDATE {VERSION_TABLE} SET version_num='0007'")
    migrate(url)
    assert at_head(url)
    assert "ix_transcripts_recording_id" in indexes(url, "trans_transcripts")
    assert schema_diff(url) == []


def test_revision_0008_stops_at_a_project_table_of_its_name(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0007")
    execute(url, "CREATE TABLE trans_transcripts (id VARCHAR(80) PRIMARY KEY)")
    with pytest.raises(RuntimeError, match="trans_transcripts"):
        migrate(url)
    assert "trans_recordings" not in tables(url)  # nothing was changed


def test_revision_0008_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0007:0008", sql=True)
    sql = config.output_buffer.getvalue()
    assert "CREATE TABLE trans_recordings" in sql and "CREATE TABLE trans_transcripts" in sql
    assert "CREATE INDEX ix_recordings_created_at ON trans_recordings (created_at)" in sql
    assert "peaks LONGTEXT NOT NULL" in sql


def test_revision_0009_keeps_only_the_providers_pricing_catalogs(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0008")
    provider = (
        "INSERT INTO master_providers (id, name, kind, catalog_id, models, encrypted_secret,"
        " created_at, updated_at) VALUES ('{0}', '{0}', 'openai', '{1}', '[]', '', 'now', 'now')"
    )
    price = (
        "INSERT INTO master_model_prices (catalog_id, model_id, source, updated_at)"
        " VALUES ('{0}', '{1}', '{2}', 'now')"
    )
    execute(
        url,
        provider.format("gateway", "openrouter"),
        provider.format("foundry", "azure"),
        provider.format("plain", ""),
        price.format("openrouter", "synced", "models.dev"),
        price.format("openrouter", "mine", "manual"),
        price.format("azure", "synced", "models.dev"),
    )
    migrate(url)
    assert at_head(url)
    with transaction(url) as db:
        kept = db.execute("SELECT name, catalog_id FROM master_providers").fetchall()
        prices = db.execute("SELECT catalog_id, model_id FROM master_model_prices").fetchall()
    assert {row["name"]: row["catalog_id"] for row in kept} == {
        "gateway": "",
        "foundry": "azure",
        "plain": "",
    }
    assert {(row["catalog_id"], row["model_id"]) for row in prices} == {
        ("openrouter", "mine"),  # a manual price is never touched
        ("azure", "synced"),
    }


def test_revision_0009_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0008:0009", sql=True)
    sql = config.output_buffer.getvalue()
    assert "UPDATE master_providers SET catalog_id=''" in sql
    assert "DELETE FROM master_model_prices WHERE source='models.dev'" in sql


# A project revision written under 0.6.0, before `fstack update` brought 0004: it names the
# fstack_* tables, and its file sorts before 0004's.
OWN_REVISION = """
from alembic import op
import sqlalchemy as sa

revision = "a1b2c3d4e5f6"
down_revision = "0003"


def upgrade():
    op.add_column("fstack_llm_calls", sa.Column("customer_ref", sa.String(80), nullable=True))


def downgrade():
    op.drop_column("fstack_llm_calls", "customer_ref")
"""


def test_merge_heads_runs_a_projects_own_revisions_before_fstacks_new_ones(
    tmp_path: Path,
) -> None:
    scripts = tmp_path / "alembic"
    shutil.copytree(
        BACKEND_ROOT / "alembic", scripts, ignore=shutil.ignore_patterns("versions", "__pycache__")
    )
    (scripts / "versions").mkdir()
    for script in ScriptDirectory.from_config(alembic_config()).walk_revisions():
        if FSTACK_REVISION.fullmatch(script.revision):
            shutil.copy(script.path, scripts / "versions")
    (scripts / "versions" / "20261120_a1b2c3d4e5f6_customer_ref.py").write_text(OWN_REVISION)
    url = f"sqlite:///{tmp_path / 'new.db'}"
    config = alembic_config(url)
    config.set_main_option("script_location", str(scripts))
    assert len(ScriptDirectory.from_config(config).get_heads()) == 2

    merged = merge_heads(config)
    assert ScriptDirectory.from_config(config).get_heads() == [merged]
    assert merge_heads(config) is None
    command.upgrade(config, "head")  # a new database: fstack_llm_calls is there for it
    with engine_for(url).connect() as connection:
        columns = {c["name"] for c in sa.inspect(connection).get_columns("trans_llm_calls")}
    assert "customer_ref" in columns


def test_revision_0010_comes_off_and_back(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0009")
    assert "deleted_at" not in columns(url, "master_model_prices")
    migrate(url)
    assert at_head(url)
    assert "deleted_at" in columns(url, "master_model_prices")
    assert schema_diff(url) == []


def test_revision_0012_makes_each_run_a_session_of_its_own(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0011")
    assert "trans_agent_sessions" not in tables(url)
    assert not {"session_id", "seq"} & columns(url, "trans_agent_runs")
    execute(
        url,
        "INSERT INTO trans_agent_runs (id, agent_id, agent_name, input, status, prompt_key,"
        " prompt_version_id, provider_id, model, turns, created_by, created_at, updated_at)"
        " VALUES ('r1', 'a1', 'Ops', 'Hi', 'completed', 'agent-ops', 'v1', 'p1', 'm', 1,"
        " 'dashboard', '2026-01-01', '2026-01-01')",
    )
    migrate(url)
    assert at_head(url)
    assert schema_diff(url) == []
    with engine_for(url).connect() as connection:
        session = connection.execute(sa.text("SELECT * FROM trans_agent_sessions")).mappings().one()
        run = connection.execute(sa.text("SELECT session_id, seq FROM trans_agent_runs")).one()
    assert dict(session) == {
        "id": "r1",
        "agent_id": "a1",
        "agent_name": "Ops",
        "prompt_key": "agent-ops",
        "prompt_version_id": "v1",
        "provider_id": "p1",
        "model": "m",
        "created_by": "dashboard",
        "created_at": "2026-01-01",
    }
    assert tuple(run) == ("r1", 1)

    # MySQL commits each step: a revision stopped part-way is run again over what it made,
    # and makes the session of a run that has its session_id but no session row yet.
    execute(
        url, "DELETE FROM trans_agent_sessions", f"UPDATE {VERSION_TABLE} SET version_num='0011'"
    )
    migrate(url)
    assert at_head(url)
    assert schema_diff(url) == []
    with engine_for(url).connect() as connection:
        made = connection.execute(sa.text("SELECT COUNT(*) FROM trans_agent_sessions")).scalar()
    assert made == 1


def test_revision_0012_stops_at_a_project_table_of_its_name(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0011")
    execute(url, "CREATE TABLE trans_agent_sessions (id VARCHAR(80) PRIMARY KEY)")
    with pytest.raises(RuntimeError, match="trans_agent_sessions"):
        migrate(url)
    assert "session_id" not in columns(url, "trans_agent_runs")  # nothing was changed


def test_revision_0012_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "0011:0012", sql=True)
    sql = config.output_buffer.getvalue()
    assert "CREATE TABLE trans_agent_sessions" in sql
    assert "ADD COLUMN session_id VARCHAR(80)" in sql
    assert "uq_agent_runs_session_id_seq" in sql


def test_revision_0013_gives_a_worker_one_slot_until_it_says_how_many(any_database: str) -> None:
    url = any_database
    command.downgrade(alembic_config(url), "0012")
    assert "slots" not in columns(url, "sys_worker_heartbeats")
    execute(
        url,
        "INSERT INTO sys_worker_heartbeats (id, host, last_seen, started_at)"
        " VALUES ('w1', 'h', 1, '2026-01-01')",
    )
    migrate(url)
    assert at_head(url)
    assert schema_diff(url) == []
    with transaction(url) as db:
        assert db.execute("SELECT slots FROM sys_worker_heartbeats WHERE id='w1'").scalar() == 1
