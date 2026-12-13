"""Deleted prices: a model deleted on the Models page keeps its row with `deleted_at` set,
so no call is billed at it, a sync keeps it deleted, and restoring it brings its prices
back as they were.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | Sequence[str] | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("master_model_prices", sa.Column("deleted_at", sa.String(40), nullable=True))


def downgrade() -> None:
    """The deleted models are dropped, so none is billed again by surprise."""
    op.execute("DELETE FROM master_model_prices WHERE deleted_at IS NOT NULL")
    with op.batch_alter_table("master_model_prices") as batch:
        batch.drop_column("deleted_at")
