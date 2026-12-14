"""A worker's slots: how many jobs it runs at once (APP_WORKER_CONCURRENCY), so the status
counts what can run, not processes. A worker from before it says reads as 1. Like 0012, it
skips a column already there, so running it again after a failure is safe.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op

revision: str = "0013"
down_revision: str | Sequence[str] | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "sys_worker_heartbeats"


def upgrade() -> None:
    inspector = None if context.is_offline_mode() else sa.inspect(op.get_bind())
    if inspector and "slots" in {c["name"] for c in inspector.get_columns(TABLE)}:
        return
    op.add_column(
        TABLE, sa.Column("slots", sa.Integer(), nullable=False, server_default=sa.text("1"))
    )


def downgrade() -> None:
    with op.batch_alter_table(TABLE) as batch:
        batch.drop_column("slots")
