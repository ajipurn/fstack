"""Members and roles' tables, on the core's metadata (app/db/tables.py). Revision 0017
(alembic/versions/rbac/) makes them."""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

# What a role may do (roles.py). Revision 0017 makes Admin, Editor and Viewer.
roles = sa.Table(
    "sys_roles",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    sa.Column("permissions", large_text(), nullable=False),  # JSON list[str] (core/permissions)
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)

# A person who may sign in: a name, one role and a key of their own (members.py).
# The owner's key (APP_ACCESS_KEY) is no row: it may do everything.
members = sa.Table(
    "sys_members",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    # Unique; members.py also refuses a name that differs from a member's only in case.
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    sa.Column("role_id", sa.String(80), sa.ForeignKey("sys_roles.id"), nullable=False),
    # sha256 of their key (security.digest). The key itself is shown once and never stored.
    sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
    ts("key_created_at"),
    # Their last sign-in in the dashboard; NULL = never. Bearer calls write nothing.
    ts("last_seen_at", nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)
