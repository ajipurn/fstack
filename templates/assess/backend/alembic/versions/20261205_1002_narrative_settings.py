"""The narratives module's own settings (sys_narrative_settings, in
app/db/tables_narratives.py): the language narratives are written in, a key and its JSON
value like the core's sys_settings. A key without a row reads as its default.

It stops before creating anything when the name is already taken.

Revision ID: 1002
Revises: 1001
Create Date: 2026-12-05
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "1002"
down_revision: str | Sequence[str] | None = "1001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "sys_narrative_settings"
MYSQL = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin", "mysql_engine": "InnoDB"}


def upgrade() -> None:
    if not context.is_offline_mode():
        taken = sorted({TABLE} & set(sa.inspect(op.get_bind()).get_table_names()))
        if taken:
            raise RuntimeError(
                f"This database already has {', '.join(taken)}: nothing was changed."
            )
    op.create_table(
        TABLE,
        sa.Column("key", sa.String(length=80), nullable=False),
        sa.Column("value", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("updated_by", sa.String(length=160), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_narrative_settings")),
        **MYSQL,
    )


def downgrade() -> None:
    op.drop_table(TABLE)
