"""Audio: recordings (an upload's audio as mono FLAC, with its waveform) and their
transcripts.

Like 0005–0007, every step skips what is already there, so running it again after a
failure finishes the job; a table of these names that this revision didn't make stops it,
naming it, before anything changes. Offline (--sql) every step is written out, for a
database at 0007.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-06
"""

from collections.abc import Callable, Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0008"
down_revision: str | Sequence[str] | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MYSQL = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}


def _long_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql")


def _ts(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.String(40), nullable=nullable)


def recordings() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("name", sa.String(255), nullable=False, server_default=""),
        sa.Column("file_id", sa.String(80), nullable=False),
        sa.Column("source", sa.String(20), nullable=False),
        sa.Column("duration_s", sa.Double(), nullable=False),
        sa.Column("sample_rate", sa.Integer(), nullable=False),
        sa.Column("bytes", sa.BigInteger(), nullable=False),
        sa.Column("peaks", _long_text(), nullable=False),
        sa.Column("created_by", sa.String(80), nullable=True),
        _ts("created_at"),
        sa.PrimaryKeyConstraint("id", name="pk_recordings"),
        sa.Index("ix_recordings_created_at", "created_at"),
        sa.CheckConstraint(
            "source IN ('upload','speech')", name="ck_trans_recordings_valid_source"
        ),
    ]


def transcripts() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("recording_id", sa.String(80), nullable=False),
        sa.Column("provider_id", sa.String(80), nullable=False),
        sa.Column("provider_name", sa.String(160), nullable=False, server_default=""),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("language", sa.String(20), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("text", _long_text(), nullable=True),
        sa.Column("words", _long_text(), nullable=True),
        sa.Column("segments", _long_text(), nullable=True),
        sa.Column("parts", _long_text(), nullable=True),
        sa.Column("error", sa.String(1000), nullable=True),
        sa.Column("job_id", sa.String(80), nullable=True),
        sa.Column("created_by", sa.String(80), nullable=True),
        _ts("created_at"),
        _ts("finished_at", nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_transcripts"),
        sa.Index("ix_transcripts_recording_id", "recording_id", "created_at"),
        sa.CheckConstraint(
            "status IN ('queued','running','completed','failed')",
            name="ck_trans_transcripts_valid_status",
        ),
    ]


TABLES: dict[str, Callable[[], list[Any]]] = {
    "trans_recordings": recordings,
    "trans_transcripts": transcripts,
}


def upgrade() -> None:
    inspector = None if context.is_offline_mode() else sa.inspect(op.get_bind())
    create = []
    for name, parts in TABLES.items():
        if inspector is not None and inspector.has_table(name):
            wanted = {part.name for part in parts() if isinstance(part, sa.Column)}
            if {c["name"] for c in inspector.get_columns(name)} != wanted:
                raise RuntimeError(
                    f"Revision 0008 adds the table {name}, and the database already has one"
                    " by that name of another shape (the project's own?): rename or drop it,"
                    " then migrate again."
                )
            continue  # made by a run of this revision that stopped later
        create.append(name)
    for name in create:
        op.create_table(name, *TABLES[name](), **MYSQL)


def downgrade() -> None:
    for name in reversed(TABLES):
        op.drop_table(name)
