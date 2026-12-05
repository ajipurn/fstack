"""Report narratives (app/db/tables_narratives.py): the competency library and rating levels,
participants with the ratings and key action marks imported for them, and the narrative
runs, narratives, paragraphs and points generated from those.

It stops before creating anything when one of its table names is already taken (MySQL
commits each table on its own). The downgrade drops the tables that hold rows of others
first, so it works on SQLite (the tests) as on MySQL.

Revision ID: 1001
Revises: 0005
Create Date: 2026-12-05
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "1001"
down_revision: str | Sequence[str] | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# In creation order; the downgrade drops them in reverse.
TABLES = (
    "master_competencies",
    "master_key_actions",
    "master_library_items",
    "master_rating_levels",
    "trans_participants",
    "trans_rating_imports",
    "trans_competency_ratings",
    "trans_key_action_marks",
    "trans_narrative_runs",
    "trans_narrative_run_participants",
    "trans_narratives",
    "trans_narrative_paragraphs",
    "trans_narrative_points",
    "trans_narrative_point_actions",
)
MYSQL = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin", "mysql_engine": "InnoDB"}


def large_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql")


def upgrade() -> None:
    if not context.is_offline_mode():
        taken = sorted(set(TABLES) & set(sa.inspect(op.get_bind()).get_table_names()))
        if taken:
            raise RuntimeError(
                f"This database already has {', '.join(taken)}: nothing was changed."
            )

    op.create_table(
        "master_competencies",
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("definition", large_text(), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("library_digest", sa.String(length=64), nullable=False),
        sa.Column("source_file", sa.String(length=255), nullable=False),
        sa.Column("source_sha256", sa.String(length=64), nullable=False),
        sa.Column("imported_by", sa.String(length=160), nullable=False),
        sa.Column("imported_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("level", "code", name=op.f("pk_competencies")),
        **MYSQL,
    )
    op.create_table(
        "master_key_actions",
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("competency_code", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("activity", sa.String(length=255), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["level", "competency_code"],
            ["master_competencies.level", "master_competencies.code"],
            name=op.f("fk_master_key_actions_level_master_competencies"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("level", "code", name=op.f("pk_key_actions")),
        **MYSQL,
    )
    op.create_index(
        "ix_key_actions_competency",
        "master_key_actions",
        ["level", "competency_code"],
        unique=False,
    )
    op.create_table(
        "master_library_items",
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("competency_code", sa.String(length=40), nullable=False),
        sa.Column("list", sa.String(length=20), nullable=False),
        sa.Column("item_no", sa.Integer(), nullable=False),
        sa.Column("text", large_text(), nullable=False),
        sa.CheckConstraint(
            "list IN ('strengths','development','advice')",
            name=op.f("ck_master_library_items_valid_list"),
        ),
        sa.CheckConstraint("item_no >= 1", name=op.f("ck_master_library_items_valid_item_no")),
        sa.ForeignKeyConstraint(
            ["level", "competency_code"],
            ["master_competencies.level", "master_competencies.code"],
            name=op.f("fk_master_library_items_level_master_competencies"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "level", "competency_code", "list", "item_no", name=op.f("pk_library_items")
        ),
        **MYSQL,
    )
    op.create_table(
        "master_rating_levels",
        sa.Column("score", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("label", sa.String(length=80), nullable=False),
        sa.Column("interpretation", sa.String(length=1000), server_default="", nullable=False),
        sa.Column("band_start", sa.Double(), nullable=False),
        sa.Column("band_end", sa.Double(), nullable=False),
        sa.Column("updated_by", sa.String(length=160), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "band_start <= band_end", name=op.f("ck_master_rating_levels_valid_band")
        ),
        sa.PrimaryKeyConstraint("score", name=op.f("pk_rating_levels")),
        **MYSQL,
    )
    op.create_table(
        "trans_participants",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("ref", sa.String(length=80), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("input_digest", sa.String(length=64), nullable=True),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=160), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_participants")),
        sa.UniqueConstraint("email", name=op.f("uq_participants_email")),
        sa.UniqueConstraint("ref", name=op.f("uq_participants_ref")),
        **MYSQL,
    )
    op.create_index("ix_participants_level", "trans_participants", ["level", "ref"], unique=False)
    op.create_table(
        "trans_rating_imports",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("source_file", sa.String(length=255), nullable=False),
        sa.Column("source_sha256", sa.String(length=64), nullable=False),
        sa.Column("imported_by", sa.String(length=160), nullable=False),
        sa.Column("imported_at", sa.String(length=40), nullable=False),
        sa.Column("summary", large_text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_rating_imports")),
        **MYSQL,
    )
    op.create_index(
        "ix_rating_imports_imported_at", "trans_rating_imports", ["imported_at"], unique=False
    )
    op.create_table(
        "trans_competency_ratings",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("competency_code", sa.String(length=40), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=True),
        sa.Column("note", large_text(), nullable=True),
        sa.Column("import_id", sa.String(length=80), nullable=False),
        sa.ForeignKeyConstraint(
            ["import_id"],
            ["trans_rating_imports.id"],
            name=op.f("fk_trans_competency_ratings_import_id_trans_rating_imports"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_competency_ratings_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "participant_id", "competency_code", name=op.f("pk_competency_ratings")
        ),
        **MYSQL,
    )
    op.create_index(
        "ix_competency_ratings_import_id",
        "trans_competency_ratings",
        ["import_id"],
        unique=False,
    )
    op.create_table(
        "trans_key_action_marks",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("key_action_code", sa.String(length=40), nullable=False),
        sa.Column("mark", sa.String(length=1), nullable=False),
        sa.Column("score", sa.Double(), nullable=True),
        sa.Column("import_id", sa.String(length=80), nullable=False),
        sa.CheckConstraint(
            "mark IN ('+','/','-')", name=op.f("ck_trans_key_action_marks_valid_mark")
        ),
        sa.ForeignKeyConstraint(
            ["import_id"],
            ["trans_rating_imports.id"],
            name=op.f("fk_trans_key_action_marks_import_id_trans_rating_imports"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_key_action_marks_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "participant_id", "key_action_code", name=op.f("pk_key_action_marks")
        ),
        **MYSQL,
    )
    op.create_index(
        "ix_key_action_marks_import_id", "trans_key_action_marks", ["import_id"], unique=False
    )
    op.create_table(
        "trans_narrative_runs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=False),
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("provider", sa.String(length=160), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("prompts", large_text(), nullable=False),
        sa.Column("ranking_rule", sa.String(length=40), nullable=False),
        sa.Column("selection_rule", sa.String(length=40), nullable=False),
        sa.Column("language", sa.String(length=10), nullable=False),
        sa.Column("concurrency", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=160), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_narrative_runs")),
        sa.UniqueConstraint("job_id", name=op.f("uq_narrative_runs_job_id")),
        **MYSQL,
    )
    op.create_index(
        "ix_narrative_runs_level", "trans_narrative_runs", ["level", "created_at"], unique=False
    )
    op.create_table(
        "trans_narrative_run_participants",
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("reason", sa.String(length=1000), nullable=True),
        sa.Column("narrative_id", sa.String(length=80), nullable=True),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','succeeded','failed','skipped')",
            name=op.f("ck_trans_narrative_run_participants_valid_status"),
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_narrative_runs.id"],
            name=op.f("fk_trans_narrative_run_participants_run_id_trans_narrative_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "run_id", "participant_id", name=op.f("pk_narrative_run_participants")
        ),
        **MYSQL,
    )
    op.create_table(
        "trans_narratives",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("source_digest", sa.String(length=64), nullable=False),
        sa.Column("ranking_rule", sa.String(length=40), nullable=False),
        sa.Column("selection_rule", sa.String(length=40), nullable=False),
        sa.Column("language", sa.String(length=10), nullable=False),
        sa.Column("inputs", large_text(), nullable=False),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("approved_at", sa.String(length=40), nullable=True),
        sa.Column("approved_by", sa.String(length=160), nullable=True),
        sa.CheckConstraint(
            "status IN ('draft','approved')", name=op.f("ck_trans_narratives_valid_status")
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_narratives_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_narrative_runs.id"],
            name=op.f("fk_trans_narratives_run_id_trans_narrative_runs"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_narratives")),
        **MYSQL,
    )
    op.create_index(
        "ix_narratives_participant_id",
        "trans_narratives",
        ["participant_id", "created_at"],
        unique=False,
    )
    op.create_index("ix_narratives_run_id", "trans_narratives", ["run_id"], unique=False)
    op.create_table(
        "trans_narrative_paragraphs",
        sa.Column("narrative_id", sa.String(length=80), nullable=False),
        sa.Column("section", sa.String(length=40), nullable=False),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column("competency_code", sa.String(length=40), nullable=True),
        sa.Column("paragraph", large_text(), nullable=False),
        sa.Column("edited", large_text(), nullable=True),
        sa.Column("edited_by", sa.String(length=160), nullable=True),
        sa.Column("edited_at", sa.String(length=40), nullable=True),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=False),
        sa.Column("prompt_version", sa.Integer(), nullable=False),
        sa.Column("prompt_digest", sa.String(length=64), nullable=False),
        sa.Column("payload", large_text(), nullable=False),
        sa.Column("payload_digest", sa.String(length=64), nullable=False),
        sa.Column("library_digest", sa.String(length=64), nullable=True),
        sa.Column("call_ids", large_text(), nullable=False),
        sa.CheckConstraint(
            "section IN ('strengths','development','advice','competency_summary',"
            "'executive_summary')",
            name=op.f("ck_trans_narrative_paragraphs_valid_section"),
        ),
        sa.CheckConstraint("slot >= 1", name=op.f("ck_trans_narrative_paragraphs_valid_slot")),
        sa.ForeignKeyConstraint(
            ["narrative_id"],
            ["trans_narratives.id"],
            name=op.f("fk_trans_narrative_paragraphs_narrative_id_trans_narratives"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "narrative_id", "section", "slot", name=op.f("pk_narrative_paragraphs")
        ),
        **MYSQL,
    )
    op.create_table(
        "trans_narrative_points",
        sa.Column("narrative_id", sa.String(length=80), nullable=False),
        sa.Column("section", sa.String(length=40), nullable=False),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column("point_no", sa.Integer(), nullable=False),
        sa.Column("mark", sa.String(length=1), nullable=False),
        sa.Column("list", sa.String(length=20), nullable=False),
        sa.Column("item_no", sa.Integer(), nullable=False),
        sa.Column("text", large_text(), nullable=False),
        sa.CheckConstraint(
            "list IN ('strengths','development','advice')",
            name=op.f("ck_trans_narrative_points_valid_list"),
        ),
        sa.CheckConstraint(
            "mark IN ('+','/','-')", name=op.f("ck_trans_narrative_points_valid_mark")
        ),
        sa.ForeignKeyConstraint(
            ["narrative_id"],
            ["trans_narratives.id"],
            name=op.f("fk_trans_narrative_points_narrative_id_trans_narratives"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "narrative_id", "section", "slot", "point_no", name=op.f("pk_narrative_points")
        ),
        **MYSQL,
    )
    op.create_table(
        "trans_narrative_point_actions",
        sa.Column("narrative_id", sa.String(length=80), nullable=False),
        sa.Column("section", sa.String(length=40), nullable=False),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column("point_no", sa.Integer(), nullable=False),
        sa.Column("key_action_code", sa.String(length=40), nullable=False),
        sa.Column("activity", sa.String(length=255), nullable=False),
        sa.ForeignKeyConstraint(
            ["narrative_id"],
            ["trans_narratives.id"],
            name=op.f("fk_trans_narrative_point_actions_narrative_id_trans_narratives"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "narrative_id",
            "section",
            "slot",
            "point_no",
            "key_action_code",
            name=op.f("pk_narrative_point_actions"),
        ),
        **MYSQL,
    )


def downgrade() -> None:
    # A table goes with its indexes; MySQL won't drop an index a foreign key still uses.
    for table in reversed(TABLES):
        op.drop_table(table)
