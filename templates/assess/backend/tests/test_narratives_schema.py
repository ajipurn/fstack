"""Revision 1001 (the narratives tables): it stops before creating anything when a name is
taken, comes off and back, and leaves the schema as app/db/tables_narratives.py says. And
the join revision fstack ships with each default revision keeps a project's own revisions
first (`app.cli.merge_heads`)."""

import shutil
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from app.core.config import BACKEND_ROOT
from app.db import tables_narratives
from app.db.migrations import FSTACK_REVISION, alembic_config, merge_heads, migrate
from app.db.session import engine_for
from tests.test_migrations import schema_diff, tables

NARRATIVES = {
    value.name for value in vars(tables_narratives).values() if isinstance(value, sa.Table)
}


def test_the_module_has_fourteen_tables_with_plain_names() -> None:
    assert len(NARRATIVES) == 14
    assert all(name.startswith(("master_", "trans_")) for name in NARRATIVES)
    assert not any("narratives_" in name or "assess" in name for name in NARRATIVES)


def test_the_revision_comes_off_and_back(any_database: str) -> None:
    url = any_database
    assert tables(url) >= NARRATIVES
    command.downgrade(alembic_config(url), "0005")
    assert not NARRATIVES & tables(url)
    assert "sys_settings" in tables(url)  # the output language's, the core's own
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


# A project's own revision, on the template's head, written before an update brought
# default's next revision.
OWN_REVISION = """
from alembic import op
import sqlalchemy as sa

revision = "a1b2c3d4e5f6"
down_revision = "{head}"


def upgrade():
    op.add_column("trans_participants", sa.Column("team", sa.String(80), nullable=True))


def downgrade():
    op.drop_column("trans_participants", "team")
"""
# What fstack ships when default adds a revision: default's new one, and the template's
# empty join with default's new head first (CONTRIBUTING.md, "Overlay templates").
DEFAULT_NEXT = """
revision = "{rev}"
down_revision = "{down}"


def upgrade():
    pass


def downgrade():
    pass
"""
JOIN = """
revision = "{rev}"
down_revision = ("{theirs}", "{ours}")


def upgrade():
    pass


def downgrade():
    pass
"""


def scripts_at(tmp_path: Path, url: str) -> Config:
    """An Alembic config on `url` whose scripts are a copy of fstack's revisions only."""
    config = alembic_config(url)
    config.set_main_option("script_location", str(tmp_path / "alembic"))
    return config


def test_a_projects_own_revision_still_merges_after_a_join(tmp_path: Path) -> None:
    shutil.copytree(
        BACKEND_ROOT / "alembic",
        tmp_path / "alembic",
        ignore=shutil.ignore_patterns("versions", "__pycache__"),
    )
    versions = tmp_path / "alembic" / "versions"
    versions.mkdir()
    shipped = ScriptDirectory.from_config(alembic_config())
    for script in shipped.walk_revisions():
        if FSTACK_REVISION.fullmatch(script.revision):
            shutil.copy(script.path, versions)
    [ours] = shipped.get_heads()
    theirs = max(r.revision for r in shipped.walk_revisions() if int(r.revision) < 1000)
    (versions / "20261210_a1b2c3d4e5f6_team.py").write_text(OWN_REVISION.format(head=ours))
    existing = scripts_at(tmp_path, f"sqlite:///{tmp_path / 'existing.db'}")
    command.upgrade(existing, "head")

    for _ in range(2):  # two updates in a row, each a default revision and its join
        nxt, join = f"{int(theirs) + 1:04}", f"{int(ours) + 1:04}"
        (versions / f"20261211_{nxt}_next.py").write_text(DEFAULT_NEXT.format(rev=nxt, down=theirs))
        (versions / f"20261211_{join}_after_{nxt}.py").write_text(
            JOIN.format(rev=join, theirs=nxt, ours=ours)
        )
        assert len(ScriptDirectory.from_config(existing).get_heads()) == 2
        merged = merge_heads(existing)
        assert merged and ScriptDirectory.from_config(existing).get_heads() == [merged]
        theirs, ours = nxt, join

    command.upgrade(existing, "head")  # a database from before the updates
    fresh = f"sqlite:///{tmp_path / 'new.db'}"
    command.upgrade(scripts_at(tmp_path, fresh), "head")
    with engine_for(fresh).connect() as connection:
        columns = {c["name"] for c in sa.inspect(connection).get_columns("trans_participants")}
    assert "team" in columns
    command.downgrade(scripts_at(tmp_path, fresh), "0005")
    assert not NARRATIVES & tables(fresh)
