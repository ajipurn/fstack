import io
import shutil
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from app.core.config import BACKEND_ROOT
from app.db import migrations
from app.db.migrations import (
    FSTACK_REVISION,
    VERSION_TABLE,
    alembic_config,
    check_schema,
    merge_heads,
    migrate,
)
from app.db.session import engine_for
from app.db.tables import CATEGORIES, LEGACY_PREFIX, metadata


def tables(url: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return set(sa.inspect(connection).get_table_names())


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


def execute(url: str, *statements: str) -> None:
    with engine_for(url).begin() as connection:
        for statement in statements:
            connection.execute(sa.text(statement))


def test_fstacks_core_revisions_are_0013_and_one_line_on_it() -> None:
    """fstack's revisions 0001–0012 are merged into 0013: a new database starts there, and
    each later core revision follows the one before it. A feature's revisions are a line of
    their own, in versions/<feature>/."""
    script = ScriptDirectory.from_config(alembic_config())
    versions = BACKEND_ROOT / "alembic" / "versions"
    core = [
        rev
        for rev in script.walk_revisions()
        if FSTACK_REVISION.fullmatch(rev.revision) and Path(rev.path).parent == versions
    ]
    ids = [rev.revision for rev in reversed(core)]
    assert ids[0] == "0013"
    assert [rev.down_revision for rev in reversed(core)] == [None, *ids[:-1]]


def test_every_table_follows_the_naming_rule_and_matches_tables_py(database: str) -> None:
    # A project's own table named under the old fstack_ rule may keep its name.
    assert all(name.startswith((*CATEGORIES, LEGACY_PREFIX)) for name in metadata.tables)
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


def test_a_name_already_taken_stops_the_schema_before_anything_is_made(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'shared.db'}"
    execute(url, "CREATE TABLE master_providers (id INTEGER PRIMARY KEY)")
    with pytest.raises(RuntimeError, match="already has master_providers"):
        migrate(url)
    # None of ours was made; Alembic's own table stays, empty, so a later run starts over.
    assert tables(url) <= {"master_providers", VERSION_TABLE}
    with engine_for(url).connect() as connection:
        if VERSION_TABLE in tables(url):
            assert (
                connection.execute(sa.text(f"SELECT COUNT(*) FROM {VERSION_TABLE}")).scalar() == 0
            )


@pytest.mark.parametrize(
    ("table", "revision"),
    [
        (VERSION_TABLE, "0012"),  # 0.7.0 to 0.12.0
        ("fstack_alembic_version", "0003"),  # 0.4.0 to 0.6.0
        ("alembic_version", "0001"),  # before 0.4.0
    ],
)
def test_a_database_at_a_merged_revision_is_told_to_migrate_with_0_12_first(
    tmp_path: Path, table: str, revision: str
) -> None:
    url = f"sqlite:///{tmp_path / 'old.db'}"
    execute(
        url,
        f"CREATE TABLE {table} (version_num VARCHAR(32) NOT NULL)",
        f"INSERT INTO {table} VALUES ('{revision}')",
        "CREATE TABLE master_prompts (key VARCHAR(80) PRIMARY KEY)",
    )
    with pytest.raises(RuntimeError, match=f"at fstack revision {revision}.*fstack 0.12.0"):
        migrate(url)
    assert tables(url) == {table, "master_prompts"}  # nothing was changed


def test_the_schema_can_be_written_out_offline() -> None:
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "heads", sql=True)
    sql = config.output_buffer.getvalue()
    assert sql.count("CREATE TABLE") == len(metadata.tables) + 1  # and the version table
    assert "ENGINE=InnoDB" in sql and "COLLATE utf8mb4_bin" in sql


# A project's own revision, written on fstack's latest (HEAD), and the revision a later
# fstack brings on it too (NEXT): `fstack update` leaves two heads.
OWN_REVISION = """
from alembic import op
import sqlalchemy as sa

revision = "a1b2c3d4e5f6"
down_revision = "HEAD"


def upgrade():
    op.add_column("trans_llm_calls", sa.Column("customer_ref", sa.String(80), nullable=True))


def downgrade():
    op.drop_column("trans_llm_calls", "customer_ref")
"""
FSTACK_NEXT = """
from alembic import op
import sqlalchemy as sa

revision = "NEXT"
down_revision = "HEAD"


def upgrade():
    op.add_column("trans_jobs", sa.Column("note", sa.String(80), nullable=True))


def downgrade():
    op.drop_column("trans_jobs", "note")
"""


def test_merge_heads_runs_a_projects_own_revisions_before_fstacks_new_ones(
    tmp_path: Path,
) -> None:
    scripts = tmp_path / "alembic"
    shutil.copytree(
        BACKEND_ROOT / "alembic", scripts, ignore=shutil.ignore_patterns("versions", "__pycache__")
    )
    (scripts / "versions").mkdir()
    versions = BACKEND_ROOT / "alembic" / "versions"
    for script in ScriptDirectory.from_config(alembic_config()).walk_revisions():
        if FSTACK_REVISION.fullmatch(script.revision) and Path(script.path).parent == versions:
            shutil.copy(script.path, scripts / "versions")  # the core's, without the features'
    url = f"sqlite:///{tmp_path / 'new.db'}"
    config = alembic_config(url)
    config.set_main_option("script_location", str(scripts))
    head = ScriptDirectory.from_config(config).get_current_head()
    assert head is not None
    following = f"{int(head) + 1:04d}"
    own = OWN_REVISION.replace("HEAD", head)
    (scripts / "versions" / "20261220_a1b2c3d4e5f6_customer_ref.py").write_text(own)
    fstack_next = FSTACK_NEXT.replace("HEAD", head).replace("NEXT", following)
    (scripts / "versions" / f"20261221_{following}_job_note.py").write_text(fstack_next)
    assert len(ScriptDirectory.from_config(config).get_heads()) == 2

    merged = merge_heads(config)
    script = ScriptDirectory.from_config(config)
    assert script.get_heads() == [merged]
    assert merge_heads(config) is None
    order = [rev.revision for rev in reversed(list(script.walk_revisions()))]
    assert order.index("a1b2c3d4e5f6") < order.index(following)
    command.upgrade(config, "head")
    with engine_for(url).connect() as connection:
        inspector = sa.inspect(connection)
        assert "customer_ref" in {c["name"] for c in inspector.get_columns("trans_llm_calls")}
        assert "note" in {c["name"] for c in inspector.get_columns("trans_jobs")}


# ── features' revisions ──────────────────────────────────────────────────────

# A feature's revisions, on a branch of its own in versions/demo/: the first follows 0013
# and makes two tables unless the database has them, the next adds a column.
FEATURE_FIRST = """
import sqlalchemy as sa
from alembic import op

from app.db.migrations import adopt

revision = "0901"
down_revision = "0013"
branch_labels = "demo"
TABLES = ("trans_demo_items", "trans_demo_notes")


def upgrade():
    if adopt(TABLES):
        return
    for name in TABLES:
        op.create_table(name, sa.Column("id", sa.String(80), primary_key=True))


def downgrade():
    for name in TABLES:
        op.drop_table(name)
"""
FEATURE_NEXT = """
import sqlalchemy as sa
from alembic import op

revision = "0902"
down_revision = "0901"


def upgrade():
    op.add_column("trans_demo_items", sa.Column("label", sa.String(80), nullable=True))


def downgrade():
    op.drop_column("trans_demo_items", "label")
"""


@pytest.fixture()
def backend(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A copy of backend/alembic.ini and backend/alembic/ that migrate(), check_schema() and
    merge_heads() use instead of the project's."""
    root = tmp_path / "backend"
    root.mkdir()
    shutil.copy(BACKEND_ROOT / "alembic.ini", root)
    shutil.copytree(
        BACKEND_ROOT / "alembic", root / "alembic", ignore=shutil.ignore_patterns("__pycache__")
    )
    monkeypatch.setattr(migrations, "BACKEND_ROOT", root)
    return root


def add_feature(backend: Path, *sources: str) -> None:
    folder = backend / "alembic" / "versions" / "demo"
    folder.mkdir(exist_ok=True)
    for number, source in enumerate(sources, start=1):
        (folder / f"20261220_090{number}_demo.py").write_text(source, encoding="utf-8")


def columns(url: str, table: str) -> set[str]:
    with engine_for(url).connect() as connection:
        return {column["name"] for column in sa.inspect(connection).get_columns(table)}


def test_migrate_runs_each_features_revisions_from_their_folder(
    backend: Path, tmp_path: Path
) -> None:
    add_feature(backend, FEATURE_FIRST, FEATURE_NEXT)
    url = f"sqlite:///{tmp_path / 'new.db'}"
    assert "0902" in ScriptDirectory.from_config(alembic_config(url)).get_heads()  # its own
    migrate(url)
    check_schema(url)  # at every head
    assert {"trans_jobs", "trans_demo_items", "trans_demo_notes"} <= tables(url)
    assert columns(url, "trans_demo_items") == {"id", "label"}


def test_a_features_first_revision_adopts_its_tables_made_before_it(
    backend: Path, tmp_path: Path
) -> None:
    """A database whose tables came from before the feature had revisions of its own: the
    revision changes nothing, and the next one carries on from there."""
    url = f"sqlite:///{tmp_path / 'old.db'}"
    migrate(url)
    execute(
        url,
        "CREATE TABLE trans_demo_items (id VARCHAR(80) PRIMARY KEY)",
        "CREATE TABLE trans_demo_notes (id VARCHAR(80) PRIMARY KEY)",
        "INSERT INTO trans_demo_items VALUES ('kept')",
    )
    add_feature(backend, FEATURE_FIRST, FEATURE_NEXT)
    migrate(url)
    check_schema(url)
    with engine_for(url).connect() as connection:
        kept = connection.execute(sa.text("SELECT id FROM trans_demo_items")).scalars().all()
    assert kept == ["kept"]
    assert columns(url, "trans_demo_items") == {"id", "label"}


def test_a_features_first_revision_stops_when_only_some_of_its_tables_are_there(
    backend: Path, tmp_path: Path
) -> None:
    url = f"sqlite:///{tmp_path / 'half.db'}"
    migrate(url)
    execute(url, "CREATE TABLE trans_demo_items (id VARCHAR(80) PRIMARY KEY)")
    add_feature(backend, FEATURE_FIRST)
    with pytest.raises(RuntimeError, match="has trans_demo_items but not trans_demo_notes"):
        migrate(url)
    assert "trans_demo_notes" not in tables(url)  # nothing was changed
    with pytest.raises(RuntimeError, match="migrations are pending"):
        check_schema(url)


def test_a_features_first_revision_is_written_out_offline(backend: Path) -> None:
    add_feature(backend, FEATURE_FIRST)
    config = alembic_config("mysql+pymysql://user:secret@127.0.0.1:1/offline")
    config.output_buffer = io.StringIO()
    command.upgrade(config, "heads", sql=True)
    sql = config.output_buffer.getvalue()
    assert "CREATE TABLE trans_demo_items" in sql and "CREATE TABLE trans_demo_notes" in sql


def test_merge_heads_joins_heads_that_are_all_fstacks(backend: Path, tmp_path: Path) -> None:
    """The core's head and a feature's: nothing orders them, so they are joined as they are,
    and a new database runs every revision."""
    add_feature(backend, FEATURE_FIRST, FEATURE_NEXT)
    url = f"sqlite:///{tmp_path / 'new.db'}"
    heads = ScriptDirectory.from_config(alembic_config(url)).get_heads()
    merged = merge_heads()
    assert merged is not None and not FSTACK_REVISION.fullmatch(merged)  # the project's own
    script = ScriptDirectory.from_config(alembic_config(url))
    assert script.get_heads() == [merged]
    assert set(script.get_revision(merged).down_revision) == set(heads)
    assert merge_heads() is None
    migrate(url)
    check_schema(url)
    assert {"trans_jobs", "trans_demo_items", "trans_demo_notes"} <= tables(url)
