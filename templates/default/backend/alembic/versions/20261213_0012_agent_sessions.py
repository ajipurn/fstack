"""Agent sessions: a conversation with an agent, whose runs are its turns. A run belongs to
one session (`session_id`) as its `seq`-th turn and sees the completed turns before it.

Each run from before becomes a session of its own, under the run's id, as its first turn.
Like 0008, every step skips what is already there, so running it again after a failure
finishes the job; a table of this name that this revision didn't make stops it before
anything changes. Offline (--sql) every step is written out, for a database at 0011.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-13
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op

revision: str = "0012"
down_revision: str | Sequence[str] | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MYSQL = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}
TABLE = "trans_agent_sessions"
UNIQUE = "uq_agent_runs_session_id_seq"
PINNED = "agent_id, agent_name, prompt_key, prompt_version_id, provider_id, model"


def sessions() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("agent_id", sa.String(80), nullable=False),
        sa.Column("agent_name", sa.String(160), nullable=False, server_default=""),
        sa.Column("prompt_key", sa.String(80), nullable=False),
        sa.Column("prompt_version_id", sa.String(80), nullable=False),
        sa.Column("provider_id", sa.String(80), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("created_by", sa.String(80), nullable=True),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_agent_sessions"),
        sa.Index("ix_agent_sessions_agent_id", "agent_id", "created_at"),
    ]


def upgrade() -> None:
    inspector = None if context.is_offline_mode() else sa.inspect(op.get_bind())
    if inspector is None or not inspector.has_table(TABLE):
        op.create_table(TABLE, *sessions(), **MYSQL)
    else:
        wanted = {part.name for part in sessions() if isinstance(part, sa.Column)}
        if {c["name"] for c in inspector.get_columns(TABLE)} != wanted:
            raise RuntimeError(
                f"Revision 0012 adds the table {TABLE}, and the database already has one by"
                " that name of another shape (the project's own?): rename or drop it, then"
                " migrate again."
            )
    there = {c["name"] for c in inspector.get_columns("trans_agent_runs")} if inspector else set()
    if not {"session_id", "seq"} <= there:
        with op.batch_alter_table("trans_agent_runs") as batch:
            if "session_id" not in there:
                batch.add_column(sa.Column("session_id", sa.String(80), nullable=True))
            if "seq" not in there:
                batch.add_column(
                    sa.Column("seq", sa.Integer(), nullable=False, server_default=sa.text("1"))
                )
    # Each run its own session, under its id: the runs first, so a rerun finds every one
    # whose session row is missing, a run the app wrote between the two included.
    op.execute("UPDATE trans_agent_runs SET session_id = id WHERE session_id IS NULL")
    op.execute(
        f"INSERT INTO {TABLE} (id, {PINNED}, created_by, created_at)"
        f" SELECT r.id, {', '.join(f'r.{c}' for c in PINNED.split(', '))}, r.created_by,"
        f" r.created_at FROM trans_agent_runs r WHERE r.session_id = r.id"
        f" AND NOT EXISTS (SELECT 1 FROM {TABLE} s WHERE s.id = r.id)"
    )
    made = inspector.get_unique_constraints("trans_agent_runs") if inspector else []
    with op.batch_alter_table("trans_agent_runs") as batch:
        batch.alter_column("session_id", existing_type=sa.String(80), nullable=False)
        if UNIQUE not in {u["name"] for u in made}:
            batch.create_unique_constraint(UNIQUE, ["session_id", "seq"])


def downgrade() -> None:
    """The runs keep their journals; which session each belonged to goes."""
    with op.batch_alter_table("trans_agent_runs") as batch:
        batch.drop_constraint(UNIQUE, type_="unique")
        batch.drop_column("seq")
        batch.drop_column("session_id")
    op.drop_table(TABLE)
