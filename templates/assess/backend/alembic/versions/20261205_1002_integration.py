"""Integration (app/db/tables_integration.py): instruments, each level's parameters and
weights, the rating lookup, the instrument results imported for participants and what was
computed from them; and trans_rating_imports.kind, which tells the row integration writes
ratings under from a ratings workbook.

It stops before creating anything when one of its table names is already taken (MySQL
commits each table on its own). The downgrade drops the tables that hold rows of others
first, so it works on SQLite (the tests) as on MySQL.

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

# In creation order; the downgrade drops them in reverse.
TABLES = (
    "master_instruments",
    "master_integration_settings",
    "master_integration_weights",
    "master_rating_lookup",
    "trans_instrument_imports",
    "trans_instrument_results",
    "trans_integration_participants",
    "trans_integration_key_actions",
    "trans_integration_competencies",
)
MYSQL = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin", "mysql_engine": "InnoDB"}


def large_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql")


def _stamp(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.String(length=40), nullable=nullable)


def upgrade() -> None:
    if not context.is_offline_mode():
        taken = sorted(set(TABLES) & set(sa.inspect(op.get_bind()).get_table_names()))
        if taken:
            raise RuntimeError(
                f"This database already has {', '.join(taken)}: nothing was changed."
            )

    op.create_table(
        "master_instruments",
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=1000), server_default="", nullable=False),
        sa.Column("scope", sa.String(length=20), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("level_min", sa.Integer(), nullable=True),
        sa.Column("level_max", sa.Integer(), nullable=True),
        sa.Column("red_to", sa.Integer(), nullable=True),
        sa.Column("green_from", sa.Integer(), nullable=True),
        sa.Column("required", sa.Integer(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("updated_by", sa.String(length=160), nullable=False),
        _stamp("updated_at"),
        sa.CheckConstraint(
            "scope IN ('key_action','competency')", name=op.f("ck_master_instruments_valid_scope")
        ),
        sa.CheckConstraint(
            "kind IN ('colour','level','score')", name=op.f("ck_master_instruments_valid_kind")
        ),
        sa.CheckConstraint(
            "kind <> 'level' OR (level_min IS NOT NULL AND level_max IS NOT NULL"
            " AND red_to IS NOT NULL AND green_from IS NOT NULL"
            " AND level_min <= red_to AND red_to < green_from AND green_from <= level_max)",
            name=op.f("ck_master_instruments_valid_levels"),
        ),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_instruments")),
        **MYSQL,
    )
    op.create_table(
        "master_integration_settings",
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("rule", sa.String(length=40), nullable=False),
        sa.Column("colour_value", sa.Double(), nullable=False),
        sa.Column("neutral_band", sa.Double(), nullable=False),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("updated_by", sa.String(length=160), nullable=False),
        _stamp("updated_at"),
        sa.CheckConstraint(
            "colour_value > 0 AND colour_value <= 1",
            name=op.f("ck_master_integration_settings_valid_colour_value"),
        ),
        sa.CheckConstraint(
            "neutral_band >= 0 AND neutral_band < 1",
            name=op.f("ck_master_integration_settings_valid_neutral_band"),
        ),
        sa.PrimaryKeyConstraint("level", name=op.f("pk_integration_settings")),
        **MYSQL,
    )
    op.create_table(
        "master_integration_weights",
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("scope", sa.String(length=20), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("instrument_code", sa.String(length=40), nullable=False),
        sa.Column("weight", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "scope IN ('default','competency','key_action')",
            name=op.f("ck_master_integration_weights_valid_scope"),
        ),
        sa.CheckConstraint(
            "weight >= 0 AND weight <= 1000",
            name=op.f("ck_master_integration_weights_valid_weight"),
        ),
        sa.ForeignKeyConstraint(
            ["instrument_code"],
            ["master_instruments.code"],
            name=op.f("fk_master_integration_weights_instrument_code_master_instruments"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "level", "scope", "code", "instrument_code", name=op.f("pk_integration_weights")
        ),
        **MYSQL,
    )
    op.create_index(
        "ix_integration_weights_instrument_code",
        "master_integration_weights",
        ["instrument_code"],
    )
    op.create_table(
        "master_rating_lookup",
        sa.Column("key_action_count", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("red", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("yellow", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("green", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("updated_by", sa.String(length=160), nullable=False),
        _stamp("updated_at"),
        sa.CheckConstraint(
            "red >= 0 AND yellow >= 0 AND green >= 0 AND red + yellow + green = key_action_count",
            name=op.f("ck_master_rating_lookup_valid_counts"),
        ),
        sa.PrimaryKeyConstraint(
            "key_action_count", "red", "yellow", "green", name=op.f("pk_rating_lookup")
        ),
        **MYSQL,
    )
    op.create_table(
        "trans_instrument_imports",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("source_file", sa.String(length=255), nullable=False),
        sa.Column("source_sha256", sa.String(length=64), nullable=False),
        sa.Column("imported_by", sa.String(length=160), nullable=False),
        _stamp("imported_at"),
        sa.Column("summary", large_text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_instrument_imports")),
        **MYSQL,
    )
    op.create_index(
        "ix_instrument_imports_imported_at", "trans_instrument_imports", ["imported_at"]
    )
    op.create_table(
        "trans_instrument_results",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("instrument_code", sa.String(length=40), nullable=False),
        sa.Column("target_code", sa.String(length=40), nullable=False),
        sa.Column("value", sa.Double(), nullable=True),
        sa.Column("colour", sa.String(length=6), nullable=True),
        sa.Column("reason", sa.String(length=20), nullable=True),
        sa.Column("note", sa.String(length=1000), nullable=True),
        sa.Column("import_id", sa.String(length=80), nullable=False),
        sa.CheckConstraint(
            "(value IS NOT NULL) + (colour IS NOT NULL) + (reason IS NOT NULL) = 1",
            name=op.f("ck_trans_instrument_results_one_of_value_colour_reason"),
        ),
        sa.CheckConstraint(
            "colour IS NULL OR colour IN ('red','yellow','green')",
            name=op.f("ck_trans_instrument_results_valid_colour"),
        ),
        sa.CheckConstraint(
            "reason IS NULL OR reason IN ('not_rated','not_assessed','flagged')",
            name=op.f("ck_trans_instrument_results_valid_reason"),
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_instrument_results_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["instrument_code"],
            ["master_instruments.code"],
            name=op.f("fk_trans_instrument_results_instrument_code_master_instruments"),
        ),
        sa.ForeignKeyConstraint(
            ["import_id"],
            ["trans_instrument_imports.id"],
            name=op.f("fk_trans_instrument_results_import_id_trans_instrument_imports"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "participant_id",
            "instrument_code",
            "target_code",
            name=op.f("pk_instrument_results"),
        ),
        **MYSQL,
    )
    op.create_index("ix_instrument_results_import_id", "trans_instrument_results", ["import_id"])
    op.create_index(
        "ix_instrument_results_instrument_code", "trans_instrument_results", ["instrument_code"]
    )
    op.create_table(
        "trans_integration_participants",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("level", sa.String(length=40), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("rule", sa.String(length=40), nullable=False),
        sa.Column("params_digest", sa.String(length=64), nullable=False),
        sa.Column("inputs_digest", sa.String(length=64), nullable=False),
        sa.Column("reasons", large_text(), nullable=False),
        _stamp("computed_at"),
        sa.CheckConstraint(
            "status IN ('final','provisional','pending')",
            name=op.f("ck_trans_integration_participants_valid_status"),
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_integration_participants_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("participant_id", name=op.f("pk_integration_participants")),
        **MYSQL,
    )
    op.create_table(
        "trans_integration_key_actions",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("key_action_code", sa.String(length=40), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("score", sa.Double(), nullable=True),
        sa.Column("colour", sa.String(length=6), nullable=True),
        sa.Column("weights_from", sa.String(length=20), nullable=True),
        sa.Column("contributions", large_text(), nullable=False),
        sa.Column("reasons", large_text(), nullable=False),
        sa.CheckConstraint(
            "status IN ('final','provisional','pending')",
            name=op.f("ck_trans_integration_key_actions_valid_status"),
        ),
        sa.CheckConstraint(
            "colour IS NULL OR colour IN ('red','yellow','green')",
            name=op.f("ck_trans_integration_key_actions_valid_colour"),
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_integration_key_actions_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "participant_id", "key_action_code", name=op.f("pk_integration_key_actions")
        ),
        **MYSQL,
    )
    op.create_table(
        "trans_integration_competencies",
        sa.Column("participant_id", sa.String(length=80), nullable=False),
        sa.Column("competency_code", sa.String(length=40), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("red", sa.Integer(), nullable=False),
        sa.Column("yellow", sa.Integer(), nullable=False),
        sa.Column("green", sa.Integer(), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=True),
        sa.Column("reason", sa.String(length=1000), nullable=True),
        sa.CheckConstraint(
            "status IN ('final','provisional','pending','no_lookup')",
            name=op.f("ck_trans_integration_competencies_valid_status"),
        ),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["trans_participants.id"],
            name=op.f("fk_trans_integration_competencies_participant_id_trans_participants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "participant_id", "competency_code", name=op.f("pk_integration_competencies")
        ),
        **MYSQL,
    )
    op.add_column(
        "trans_rating_imports",
        sa.Column("kind", sa.String(length=20), server_default="ratings", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("trans_rating_imports", "kind")
    # A table goes with its indexes; MySQL won't drop an index a foreign key still uses.
    for table in reversed(TABLES):
        op.drop_table(table)
