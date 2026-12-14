"""Agents' tables: master_agents (each agent: its prompt, provider, model and tools),
trans_agent_sessions (a conversation with one), trans_agent_runs (a session's turns),
trans_agent_steps (each run's journal) and trans_agent_notes (what save_note keeps).

Until Agents was a feature, 0013 made them (0.12.0's revisions too), so a database at 0014
may have them already: it keeps them, rows and all (`adopt`, app/db/migrations.py). One
with none of them gets them, and one with only some stops before anything is changed.

A database that ran 0.12.0's 0007 and 0012 has their CHECK constraints named twice over
(`ck_trans_agent_runs_ck_trans_agent_runs_valid_status`), and keeps them so; made here,
they're named once. A later revision that changes one of them finds its name by inspection.

Revision ID: 0016
Revises: 0013
Create Date: 2026-12-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.db.migrations import adopt

revision: str = "0016"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = ("agents",)
depends_on: str | Sequence[str] | None = None

TABLES = (
    "master_agents",
    "trans_agent_notes",
    "trans_agent_runs",
    "trans_agent_sessions",
    "trans_agent_steps",
)


def upgrade() -> None:
    if adopt(TABLES):
        return
    op.create_table(
        "master_agents",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=500), server_default="", nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("tools", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("max_turns", sa.Integer(), server_default=sa.text("8"), nullable=False),
        sa.Column("temperature", sa.Double(), nullable=True),
        sa.Column("max_tokens", sa.Integer(), nullable=True),
        sa.Column("reasoning_effort", sa.String(length=20), nullable=True),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agents")),
        sa.UniqueConstraint("name", name=op.f("uq_agents_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_agent_notes",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("step", sa.String(length=120), nullable=False),
        sa.Column("body", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_notes")),
        sa.UniqueConstraint("run_id", "step", name=op.f("uq_agent_notes_run_id_step")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_agent_runs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("session_id", sa.String(length=80), nullable=False),
        sa.Column("seq", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("agent_id", sa.String(length=80), nullable=False),
        sa.Column("agent_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("input", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("attachments", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("answer", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("approval_label", sa.String(length=40), nullable=True),
        sa.Column("awaiting", sa.String(length=1000), nullable=True),
        sa.Column("turns", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','waiting','completed','failed','cancelled')",
            name=op.f("ck_trans_agent_runs_valid_status"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_runs")),
        sa.UniqueConstraint("session_id", "seq", name=op.f("uq_agent_runs_session_id_seq")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_agent_runs_agent_id", "trans_agent_runs", ["agent_id", "created_at"], unique=False
    )
    op.create_index(
        "ix_agent_runs_status", "trans_agent_runs", ["status", "created_at"], unique=False
    )
    op.create_table(
        "trans_agent_sessions",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("agent_id", sa.String(length=80), nullable=False),
        sa.Column("agent_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_sessions")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_agent_sessions_agent_id",
        "trans_agent_sessions",
        ["agent_id", "created_at"],
        unique=False,
    )
    op.create_table(
        "trans_agent_steps",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("output", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("started_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "kind IN ('model','tool','approval')", name=op.f("ck_trans_agent_steps_valid_kind")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_steps")),
        sa.UniqueConstraint("run_id", "name", name=op.f("uq_agent_steps_run_id_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )


def downgrade() -> None:
    op.drop_table("trans_agent_steps")
    op.drop_index("ix_agent_sessions_agent_id", table_name="trans_agent_sessions")
    op.drop_table("trans_agent_sessions")
    op.drop_index("ix_agent_runs_status", table_name="trans_agent_runs")
    op.drop_index("ix_agent_runs_agent_id", table_name="trans_agent_runs")
    op.drop_table("trans_agent_runs")
    op.drop_table("trans_agent_notes")
    op.drop_table("master_agents")
