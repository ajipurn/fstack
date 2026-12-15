"""The member behind each session and audit event: `member_id` on sys_sessions and
sys_audit_events. One with no member is the owner's (APP_ACCESS_KEY), as every one before
this was. Who a member is, a feature says (app/features/<f>/keys.py), in tables of its own.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("sys_sessions", sa.Column("member_id", sa.String(length=80), nullable=True))
    op.add_column("sys_audit_events", sa.Column("member_id", sa.String(length=80), nullable=True))


def downgrade() -> None:
    op.drop_column("sys_audit_events", "member_id")
    op.drop_column("sys_sessions", "member_id")
