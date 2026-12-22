"""What a run's drawing needs, on trans_flow_runs: its flow's graph as the run was queued,
and the nodes it is at. Runs older than this have neither, and show no drawing.

Revision ID: 0021
Revises: 0018
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0021"
down_revision: str | Sequence[str] | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for name in ("graph", "current_nodes"):
        op.add_column(
            "trans_flow_runs",
            sa.Column(name, sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        )


def downgrade() -> None:
    op.drop_column("trans_flow_runs", "current_nodes")
    op.drop_column("trans_flow_runs", "graph")
