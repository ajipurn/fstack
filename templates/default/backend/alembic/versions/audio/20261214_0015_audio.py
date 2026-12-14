"""Audio's tables: trans_recordings (an upload's audio, or speech a model made, as mono FLAC
with its waveform) and trans_transcripts (a recording's transcriptions).

Until Audio was a feature, 0013 made them (0.12.0's revisions too), so a database at 0014
may have them already: it keeps them, rows and all (`adopt`, app/db/migrations.py). One
with neither gets them, and one with only one of them stops before anything is changed.

A database that ran 0.12.0's 0008 has their CHECK constraints named twice over
(`ck_trans_recordings_ck_trans_recordings_valid_source`), and keeps them so; made here,
they're named once. A later revision that changes one of them finds its name by inspection.

Revision ID: 0015
Revises: 0013
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.db.migrations import adopt

revision: str = "0015"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = ("audio",)
depends_on: str | Sequence[str] | None = None

TABLES = ("trans_recordings", "trans_transcripts")


def upgrade() -> None:
    if adopt(TABLES):
        return
    op.create_table(
        "trans_recordings",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=255), server_default="", nullable=False),
        sa.Column("file_id", sa.String(length=80), nullable=False),
        sa.Column("source", sa.String(length=20), nullable=False),
        sa.Column("duration_s", sa.Double(), nullable=False),
        sa.Column("sample_rate", sa.Integer(), nullable=False),
        sa.Column("bytes", sa.BigInteger(), nullable=False),
        sa.Column("peaks", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "source IN ('upload','speech')", name=op.f("ck_trans_recordings_valid_source")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_recordings")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_recordings_created_at", "trans_recordings", ["created_at"], unique=False)
    op.create_table(
        "trans_transcripts",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("recording_id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("provider_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("language", sa.String(length=20), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("text", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("words", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("segments", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("parts", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','completed','failed')",
            name=op.f("ck_trans_transcripts_valid_status"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_transcripts")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_transcripts_recording_id",
        "trans_transcripts",
        ["recording_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_transcripts_recording_id", table_name="trans_transcripts")
    op.drop_table("trans_transcripts")
    op.drop_index("ix_recordings_created_at", table_name="trans_recordings")
    op.drop_table("trans_recordings")
