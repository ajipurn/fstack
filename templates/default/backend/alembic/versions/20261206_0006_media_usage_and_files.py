"""Usage in units besides tokens, media model lists, and stored files.

trans_llm_calls says what each request did (`capability`: text, transcribe, speech, image)
and records what a provider bills besides tokens: seconds of audio heard, characters
spoken, images made, and how many of the tokens were audio or images (`usage_detail`).
master_model_prices keeps those rates (`unit_rates`), master_providers the models each
media capability can use (`media_models`), and trans_stored_files lists the files uploaded
or made (their bytes live on disk or in S3, app/core/storage.py).

Like 0005, every step skips what is already there, so running it again after a failure
finishes the job; what is there must be what this revision makes, else it stops naming
it before anything changes. Offline (--sql) every step is written out, for a database at
0005. Calls recorded before this revision read capability 'text' and zero units.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-06
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0006"
down_revision: str | Sequence[str] | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FILES = "trans_stored_files"
MYSQL = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}


def _long_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql")


def columns() -> dict[str, list[sa.Column]]:
    """New Column objects on each call: one can only be added to one table."""
    zero = sa.text("0")
    return {
        "trans_llm_calls": [
            sa.Column("capability", sa.String(20), server_default="text", nullable=False),
            sa.Column("usage_detail", _long_text(), nullable=True),
            sa.Column("audio_seconds", sa.Double(), server_default=zero, nullable=False),
            sa.Column("characters", sa.Integer(), server_default=zero, nullable=False),
            sa.Column("images", sa.Integer(), server_default=zero, nullable=False),
        ],
        "master_model_prices": [sa.Column("unit_rates", _long_text(), nullable=True)],
        "master_providers": [sa.Column("media_models", _long_text(), nullable=True)],
    }


def files_parts() -> list[Any]:
    """trans_stored_files' columns, key, index and CHECK, new on each call."""
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("purpose", sa.String(20), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False, server_default=""),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("storage", sa.String(10), nullable=False),
        sa.Column("storage_key", sa.String(500), nullable=False),
        sa.Column("created_by", sa.String(80), nullable=True),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_stored_files"),
        sa.Index("ix_stored_files_purpose", "purpose", "created_at"),
        sa.CheckConstraint("storage IN ('local','s3')", name="ck_trans_stored_files_valid_storage"),
    ]


def upgrade() -> None:
    offline = context.is_offline_mode()
    inspector = None if offline else sa.inspect(op.get_bind())
    steps: list[tuple[str, list[sa.Column]]] = []
    for table, wanted in columns().items():
        there = {c["name"]: c for c in inspector.get_columns(table)} if inspector else {}
        for column in wanted:
            if column.name in there and not _same_column(there[column.name], column):
                raise _taken(f"{table}.{column.name}", "column")
        steps.append((table, [c for c in wanted if c.name not in there]))
    create = True
    if inspector is not None and inspector.has_table(FILES):
        names = {part.name for part in files_parts() if isinstance(part, sa.Column)}
        if {c["name"] for c in inspector.get_columns(FILES)} != names:
            raise _taken(FILES, "table")
        create = False  # made by a run of this revision that stopped later
    for table, new_columns in steps:
        if not new_columns:
            continue
        with op.batch_alter_table(table) as batch:
            for column in new_columns:
                batch.add_column(column)
    if create:
        op.create_table(FILES, *files_parts(), **MYSQL)


_FAMILIES = (sa.Text, sa.String, sa.Float, sa.Integer)


def _family(type_: sa.types.TypeEngine) -> type:
    for family in _FAMILIES:  # Text before String: Text is a String
        if isinstance(type_, family):
            return family
    return type(type_)


def _same_column(found: dict[str, Any], column: sa.Column) -> bool:
    """The column already there is the one this revision adds (a run stopped half-way)."""
    default = str(found.get("default") or "").strip("'\"() ") or None
    wanted = None if column.server_default is None else str(column.server_default.arg)  # type: ignore[attr-defined]
    return (
        _family(found["type"]) is _family(column.type)
        and bool(found["nullable"]) == column.nullable
        and default == wanted
    )


def _taken(name: str, what: str) -> RuntimeError:
    return RuntimeError(
        f"Revision 0006 adds the {what} {name}, and the database already has one by that"
        " name of another shape (the project's own?): rename or drop it, then migrate again."
    )


def downgrade() -> None:
    op.drop_table(FILES)
    # Batch mode: SQLite (tests) rebuilds the tables; MySQL alters them in place.
    for table, added in columns().items():
        with op.batch_alter_table(table) as batch:
            for column in reversed(added):
                batch.drop_column(column.name)
