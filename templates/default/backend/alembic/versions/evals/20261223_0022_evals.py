"""Evals' tables: master_eval_sets and master_eval_cases (what a prompt is tried on), and
trans_eval_runs with its candidates, its copies of the cases and the answers.

A database that has them all already keeps them, rows and all (`adopt`,
app/db/migrations.py); one with only some of them stops before anything is changed.

Revision ID: 0022
Revises: 0014
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.db.migrations import adopt

revision: str = "0022"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = ("evals",)
depends_on: str | Sequence[str] | None = None

# Each after the ones it points to.
TABLES = (
    "master_eval_sets",
    "master_eval_cases",
    "trans_eval_runs",
    "trans_eval_candidates",
    "trans_eval_run_cases",
    "trans_eval_answers",
)


def upgrade() -> None:
    if adopt(TABLES):
        return
    op.create_table(
        "master_eval_sets",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=500), server_default="", nullable=False),
        sa.Column("checks", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_sets")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_eval_sets_prompt_key", "master_eval_sets", ["prompt_key"], unique=False)
    op.create_table(
        "master_eval_cases",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("set_id", sa.String(length=80), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("variables", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("expected", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.ForeignKeyConstraint(
            ["set_id"],
            ["master_eval_sets.id"],
            name=op.f("fk_master_eval_cases_set_id_master_eval_sets"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_cases")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_eval_cases_set_id", "master_eval_cases", ["set_id", "position"], unique=False
    )
    op.create_table(
        "trans_eval_runs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("set_id", sa.String(length=80), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("checks", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("judge_provider_id", sa.String(length=80), nullable=True),
        sa.Column("judge_model", sa.String(length=200), nullable=True),
        sa.Column("judge_version_id", sa.String(length=80), nullable=True),
        sa.Column("cases", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','completed','failed','cancelled')",
            name=op.f("ck_trans_eval_runs_valid_status"),
        ),
        sa.ForeignKeyConstraint(
            ["set_id"],
            ["master_eval_sets.id"],
            name=op.f("fk_trans_eval_runs_set_id_master_eval_sets"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_runs")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_eval_runs_set_id", "trans_eval_runs", ["set_id", "created_at"], unique=False
    )
    op.create_table(
        "trans_eval_candidates",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("version_id", sa.String(length=80), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("draft", sa.Integer(), nullable=False),
        sa.Column("digest", sa.String(length=64), nullable=False),
        sa.Column("system", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column(
            "user_template", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False
        ),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("provider", sa.String(length=160), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("reasoning_effort", sa.String(length=20), nullable=True),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_eval_runs.id"],
            name=op.f("fk_trans_eval_candidates_run_id_trans_eval_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_candidates")),
        sa.UniqueConstraint("run_id", "position", name=op.f("uq_eval_candidates_run_id_position")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_eval_run_cases",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("variables", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("expected", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_eval_runs.id"],
            name=op.f("fk_trans_eval_run_cases_run_id_trans_eval_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_run_cases")),
        sa.UniqueConstraint("run_id", "position", name=op.f("uq_eval_run_cases_run_id_position")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_eval_answers",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("candidate_id", sa.String(length=80), nullable=False),
        sa.Column("case_id", sa.String(length=80), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("output", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("verdicts", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("failed", sa.String(length=200), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("cost_usd", sa.Double(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "status IN ('answered','done','error')", name=op.f("ck_trans_eval_answers_valid_status")
        ),
        sa.ForeignKeyConstraint(
            ["candidate_id"],
            ["trans_eval_candidates.id"],
            name=op.f("fk_trans_eval_answers_candidate_id_trans_eval_candidates"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["case_id"],
            ["trans_eval_run_cases.id"],
            name=op.f("fk_trans_eval_answers_case_id_trans_eval_run_cases"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["trans_eval_runs.id"],
            name=op.f("fk_trans_eval_answers_run_id_trans_eval_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_eval_answers")),
        sa.UniqueConstraint(
            "candidate_id", "case_id", name=op.f("uq_eval_answers_candidate_id_case_id")
        ),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_eval_answers_run_id", "trans_eval_answers", ["run_id"], unique=False)


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
