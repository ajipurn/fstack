"""An index on trans_jobs.created_at. The jobs list shows the newest first and Overview asks
for it again and again, and without the index each time sorted the whole table, payloads and
results included.

Revision ID: 0023
Revises: 0020
Create Date: 2026-12-25
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0023"
down_revision: str | Sequence[str] | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index("ix_jobs_created_at", "trans_jobs", ["created_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_jobs_created_at", table_name="trans_jobs")
