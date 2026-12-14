"""Members and roles: sys_roles (what a role may do), sys_members (a person, their role and
their key), and the member behind each session and audit event (`member_id`).

A session or event with no member is the owner's (APP_ACCESS_KEY), as every one before this
was. Admin, Editor and Viewer are made here, so every database has them. Their permissions
are written out as this revision knew them: a later change to app/core/permissions.py leaves
them as they are.
It stops before it changes anything when the database already has a sys_roles or
sys_members table (another app's): MySQL commits each statement on its own.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-14
"""

import json
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0014"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

VIEW = ["prompts.view", "agents.view", "audio.view", "usage.view", "jobs.view", "providers.view"]
EDIT = [
    "prompts.view",
    "prompts.edit",
    "prompts.run",
    "playground.use",
    "agents.view",
    "agents.edit",
    "agents.run",
    "audio.view",
    "audio.edit",
    "usage.view",
    "jobs.view",
    "providers.view",
]
ALL = [
    "prompts.view",
    "prompts.edit",
    "prompts.run",
    "playground.use",
    "agents.view",
    "agents.edit",
    "agents.run",
    "audio.view",
    "audio.edit",
    "usage.view",
    "usage.manage",
    "jobs.view",
    "jobs.manage",
    "providers.view",
    "providers.manage",
    "models.manage",
    "settings.edit",
    "roles.manage",
]
ROLES = (("admin", "Admin", ALL), ("editor", "Editor", EDIT), ("viewer", "Viewer", VIEW))
TABLES = ("sys_roles", "sys_members")


def upgrade() -> None:
    if not context.is_offline_mode():
        inspector = sa.inspect(op.get_bind())
        for name in TABLES:
            if inspector.has_table(name):
                raise RuntimeError(
                    f"This database already has {name} (another app's). Nothing was changed:"
                    " give this project a database of its own."
                )
    roles = op.create_table(
        "sys_roles",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("permissions", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_roles")),
        sa.UniqueConstraint("name", name=op.f("uq_roles_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    now = datetime.now(UTC).isoformat(timespec="milliseconds")
    op.bulk_insert(
        roles,
        [
            {
                "id": role_id,
                "name": name,
                "permissions": json.dumps(permissions, separators=(",", ":")),
                "created_by": None,
                "created_at": now,
                "updated_at": now,
            }
            for role_id, name, permissions in ROLES
        ],
    )
    op.create_table(
        "sys_members",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("role_id", sa.String(length=80), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=False),
        sa.Column("key_created_at", sa.String(length=40), nullable=False),
        sa.Column("last_seen_at", sa.String(length=40), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.ForeignKeyConstraint(
            ["role_id"], ["sys_roles.id"], name=op.f("fk_sys_members_role_id_sys_roles")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_members")),
        sa.UniqueConstraint("email", name=op.f("uq_members_email")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_members_key_hash")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.add_column("sys_sessions", sa.Column("member_id", sa.String(length=80), nullable=True))
    op.add_column("sys_audit_events", sa.Column("member_id", sa.String(length=80), nullable=True))


def downgrade() -> None:
    op.drop_column("sys_audit_events", "member_id")
    op.drop_column("sys_sessions", "member_id")
    op.drop_table("sys_members")
    op.drop_table("sys_roles")
