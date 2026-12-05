"""Jobs get a priority (claimed highest first, then oldest) and the progress their handler
last reported; a model call records whether a later attempt of its run made up for it,
and a job's calls are found through an index on trans_llm_calls.job_id (MySQL builds it
in place, keeping the table writable meanwhile).

MySQL commits each statement on its own, so every step skips what is already there:
running it again after a failure finishes the job. What is there must be what this
revision makes: a project's own column or index of the same name and another shape
stops it with an error naming it, before anything changes. Offline (--sql) every step is
written out, for a database at 0004. Calls recorded before this revision read
retry_succeeded 0.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-05
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0005"
down_revision: str | Sequence[str] | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INDEXES = {
    "trans_jobs": {"ix_jobs_claim": ["status", "priority", "created_at"]},
    "trans_llm_calls": {"ix_llm_calls_job_id": ["job_id"]},
}


def columns() -> dict[str, list[sa.Column]]:
    """New Column objects on each call: one can only be added to one table."""
    zero = sa.text("0")
    return {
        "trans_jobs": [
            sa.Column("priority", sa.SmallInteger(), server_default=zero, nullable=False),
            sa.Column("progress", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        ],
        "trans_llm_calls": [
            sa.Column("retry_succeeded", sa.Integer(), server_default=zero, nullable=False),
        ],
    }


def upgrade() -> None:
    offline = context.is_offline_mode()
    inspector = None if offline else sa.inspect(op.get_bind())
    steps: list[tuple[str, list[sa.Column], dict[str, list[str]]]] = []
    for table, wanted in columns().items():
        there = {c["name"]: c for c in inspector.get_columns(table)} if inspector else {}
        indexed = {i["name"]: i for i in inspector.get_indexes(table)} if inspector else {}
        for column in wanted:
            if column.name in there and not _same_column(there[column.name], column):
                raise _taken(f"{table}.{column.name}", "column")
        for name, names in INDEXES[table].items():
            if name in indexed and indexed[name]["column_names"] != names:
                raise _taken(name, "index")
        new_columns = [c for c in wanted if c.name not in there]
        new_indexes = {n: c for n, c in INDEXES[table].items() if n not in indexed}
        steps.append((table, new_columns, new_indexes))
    for table, new_columns, new_indexes in steps:
        if not new_columns and not new_indexes:
            continue
        with op.batch_alter_table(table) as batch:
            for column in new_columns:
                batch.add_column(column)
            for name, names in new_indexes.items():
                batch.create_index(name, names, unique=False)


def _same_column(found: dict[str, Any], column: sa.Column) -> bool:
    """The column already there is the one this revision adds (a run stopped half-way)."""
    family = sa.Text if isinstance(column.type, sa.Text) else sa.Integer
    default = str(found.get("default") or "").strip("'\"() ") or None
    return (
        isinstance(found["type"], family)
        and bool(found["nullable"]) == column.nullable
        and default == (None if column.server_default is None else "0")
    )


def _taken(name: str, what: str) -> RuntimeError:
    return RuntimeError(
        f"Revision 0005 adds the {what} {name}, and the database already has one by that"
        " name of another shape (the project's own?): rename or drop it, then migrate again."
    )


def downgrade() -> None:
    # Batch mode: SQLite (tests) rebuilds the tables; MySQL alters them in place.
    with op.batch_alter_table("trans_llm_calls") as batch:
        batch.drop_index("ix_llm_calls_job_id")
        batch.drop_column("retry_succeeded")
    with op.batch_alter_table("trans_jobs") as batch:
        batch.drop_index("ix_jobs_claim")
        batch.drop_column("progress")
        batch.drop_column("priority")
