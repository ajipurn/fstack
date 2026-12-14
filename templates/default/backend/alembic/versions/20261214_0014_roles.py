"""Roles: sys_roles, and the role that opened each session (sys_sessions.role_id).

A session with no role is the owner's (APP_ACCESS_KEY), as every session before this was.
It stops before it changes anything when the database already has a sys_roles table
(another app's): MySQL commits each statement on its own.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0014"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    if not context.is_offline_mode() and sa.inspect(op.get_bind()).has_table("sys_roles"):
        raise RuntimeError(
            "This database already has sys_roles (another app's). Nothing was changed:"
            " give this project a database of its own."
        )
    op.create_table(
        "sys_roles",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("permissions", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=True),
        sa.Column("key_created_at", sa.String(length=40), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_roles")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_roles_key_hash")),
        sa.UniqueConstraint("name", name=op.f("uq_roles_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.add_column("sys_sessions", sa.Column("role_id", sa.String(length=80), nullable=True))


def downgrade() -> None:
    op.drop_column("sys_sessions", "role_id")
    op.drop_table("sys_roles")
