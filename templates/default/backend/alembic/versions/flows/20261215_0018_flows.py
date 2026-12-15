"""Flows' tables: trans_flow_runs (a run of a flow on an input) and trans_flow_checkpoints
(llmfy's checkpoint of each node a run finished, its trace).

A database that has both already keeps them, rows and all (`adopt`, app/db/migrations.py).
One with neither gets them, and one with only one of them stops before anything is changed.

Revision ID: 0018
Revises: 0014
Create Date: 2026-12-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.db.migrations import adopt

revision: str = "0018"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = ("flows",)
depends_on: str | Sequence[str] | None = None

TABLES = ("trans_flow_checkpoints", "trans_flow_runs")


def upgrade() -> None:
    if adopt(TABLES):
        return
    op.create_table(
        "trans_flow_runs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("flow", sa.String(length=80), nullable=False),
        sa.Column("input", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("output", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','completed','failed','cancelled')",
            name=op.f("ck_trans_flow_runs_valid_status"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_flow_runs")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_flow_runs_flow", "trans_flow_runs", ["flow", "created_at"], unique=False)
    op.create_table(
        "trans_flow_checkpoints",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("invoke_id", sa.String(length=80), nullable=False),
        sa.Column("node", sa.String(length=120), nullable=False),
        sa.Column("prev_node", sa.String(length=120), nullable=False),
        sa.Column("step", sa.Integer(), nullable=False),
        sa.Column(
            "updated_fields", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False
        ),
        sa.Column("attempt", sa.Integer(), nullable=True),
        sa.Column("dispatch_id", sa.String(length=80), nullable=True),
        sa.Column("updates", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("state", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_flow_runs.id"],
            name=op.f("fk_trans_flow_checkpoints_run_id_trans_flow_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_flow_checkpoints")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_flow_checkpoints_run_id",
        "trans_flow_checkpoints",
        ["run_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_flow_checkpoints_run_id", table_name="trans_flow_checkpoints")
    op.drop_table("trans_flow_checkpoints")
    op.drop_index("ix_flow_runs_flow", table_name="trans_flow_runs")
    op.drop_table("trans_flow_runs")
