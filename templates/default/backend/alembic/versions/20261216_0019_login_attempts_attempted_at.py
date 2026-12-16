"""An index on sys_login_attempts.attempted_at. Every login deletes the attempts older than
the throttle's window (app/services/auth.py), and without it that DELETE read every row of
the table, which anyone can fill with failed logins from many addresses.

Revision ID: 0019
Revises: 0014
Create Date: 2026-12-16
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0019"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_login_attempts_attempted_at", "sys_login_attempts", ["attempted_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_login_attempts_attempted_at", table_name="sys_login_attempts")
