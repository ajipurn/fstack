"""Members and roles' tables: sys_roles (what a role may do) and sys_members (a person: their
name, their role and their key), with Admin, Editor and Viewer.

Until Members and roles were a feature, 0014 made them, so a database at 0014 may have them
already: it keeps them, rows and all (`adopt`, app/db/migrations.py). One with neither gets
them, and the three roles, and one with only one of them stops before anything is changed.

The roles' permissions are written out as 0014 wrote them, the features' too: a later change
to the registry leaves them as they are, and a permission the registry doesn't list (a
feature the project doesn't have) is dropped as it is read (`permissions.parse`).

Revision ID: 0017
Revises: 0014
Create Date: 2026-12-15
"""

import json
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.db.migrations import adopt

revision: str = "0017"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = ("rbac",)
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
TABLES = ("sys_members", "sys_roles")


def upgrade() -> None:
    if adopt(TABLES):
        return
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
        sa.UniqueConstraint("name", name=op.f("uq_members_name")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_members_key_hash")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )


def downgrade() -> None:
    op.drop_table("sys_members")
    op.drop_table("sys_roles")
