"""An agent's reasoning effort: how long its model thinks (low, medium or high), or NULL
for the model's own default.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | Sequence[str] | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("master_agents", sa.Column("reasoning_effort", sa.String(20), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("master_agents") as batch:
        batch.drop_column("reasoning_effort")
