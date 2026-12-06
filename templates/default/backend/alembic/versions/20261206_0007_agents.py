"""Agents: their definitions, runs, each run's journal of steps, and the notes they save;
and the agent run a model request was made for (trans_llm_calls.run_id).

Like 0005 and 0006, every step skips what is already there, so running it again after a
failure finishes the job; a table or column of these names that this revision didn't make
stops it, naming it, before anything changes. Offline (--sql) every step is written out,
for a database at 0006.

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-06
"""

from collections.abc import Callable, Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0007"
down_revision: str | Sequence[str] | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MYSQL = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}
INDEX = ("ix_llm_calls_run_id", ["run_id"])


def _long_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql")


def _ts(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.String(40), nullable=nullable)


def agents() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("description", sa.String(500), nullable=False, server_default=""),
        sa.Column("prompt_key", sa.String(80), nullable=False),
        sa.Column("provider_id", sa.String(80), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("tools", _long_text(), nullable=False),
        sa.Column("max_turns", sa.Integer(), nullable=False, server_default=sa.text("8")),
        sa.Column("temperature", sa.Double(), nullable=True),
        sa.Column("max_tokens", sa.Integer(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("created_by", sa.String(80), nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        sa.PrimaryKeyConstraint("id", name="pk_agents"),
        sa.UniqueConstraint("name", name="uq_agents_name"),
    ]


def agent_runs() -> list[Any]:
    statuses = "'queued','running','waiting','completed','failed','cancelled'"
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("agent_id", sa.String(80), nullable=False),
        sa.Column("agent_name", sa.String(160), nullable=False, server_default=""),
        sa.Column("input", _long_text(), nullable=False),
        sa.Column("attachments", _long_text(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("prompt_key", sa.String(80), nullable=False),
        sa.Column("prompt_version_id", sa.String(80), nullable=False),
        sa.Column("provider_id", sa.String(80), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("answer", _long_text(), nullable=True),
        sa.Column("error", sa.String(1000), nullable=True),
        sa.Column("approval_label", sa.String(40), nullable=True),
        sa.Column("awaiting", sa.String(1000), nullable=True),
        sa.Column("turns", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("job_id", sa.String(80), nullable=True),
        sa.Column("created_by", sa.String(80), nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        _ts("finished_at", nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_agent_runs"),
        sa.Index("ix_agent_runs_agent_id", "agent_id", "created_at"),
        sa.Index("ix_agent_runs_status", "status", "created_at"),
        sa.CheckConstraint(f"status IN ({statuses})", name="ck_trans_agent_runs_valid_status"),
    ]


def agent_steps() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("run_id", sa.String(80), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("output", _long_text(), nullable=False),
        sa.Column("job_id", sa.String(80), nullable=True),
        _ts("started_at"),
        _ts("finished_at"),
        sa.PrimaryKeyConstraint("id", name="pk_agent_steps"),
        sa.UniqueConstraint("run_id", "name", name="uq_agent_steps_run_id_name"),
        sa.CheckConstraint(
            "kind IN ('model','tool','approval')", name="ck_trans_agent_steps_valid_kind"
        ),
    ]


def agent_notes() -> list[Any]:
    return [
        sa.Column("id", sa.String(80), nullable=False),
        sa.Column("run_id", sa.String(80), nullable=False),
        sa.Column("step", sa.String(120), nullable=False),
        sa.Column("body", _long_text(), nullable=False),
        _ts("created_at"),
        sa.PrimaryKeyConstraint("id", name="pk_agent_notes"),
        sa.UniqueConstraint("run_id", "step", name="uq_agent_notes_run_id_step"),
    ]


TABLES: dict[str, Callable[[], list[Any]]] = {
    "master_agents": agents,
    "trans_agent_runs": agent_runs,
    "trans_agent_steps": agent_steps,
    "trans_agent_notes": agent_notes,
}


def upgrade() -> None:
    offline = context.is_offline_mode()
    inspector = None if offline else sa.inspect(op.get_bind())
    create = []
    for name, parts in TABLES.items():
        if inspector is not None and inspector.has_table(name):
            wanted = {part.name for part in parts() if isinstance(part, sa.Column)}
            if {c["name"] for c in inspector.get_columns(name)} != wanted:
                raise _taken(name, "table")
            continue  # made by a run of this revision that stopped later
        create.append(name)
    column = sa.Column("run_id", sa.String(80), nullable=True)
    there = {c["name"]: c for c in inspector.get_columns("trans_llm_calls")} if inspector else {}
    indexed = {i["name"]: i for i in inspector.get_indexes("trans_llm_calls")} if inspector else {}
    if "run_id" in there and not (
        isinstance(there["run_id"]["type"], sa.String) and there["run_id"]["nullable"]
    ):
        raise _taken("trans_llm_calls.run_id", "column")
    if INDEX[0] in indexed and indexed[INDEX[0]]["column_names"] != INDEX[1]:
        raise _taken(INDEX[0], "index")
    for name in create:
        op.create_table(name, *TABLES[name](), **MYSQL)
    if "run_id" not in there or INDEX[0] not in indexed:
        with op.batch_alter_table("trans_llm_calls") as batch:
            if "run_id" not in there:
                batch.add_column(column)
            if INDEX[0] not in indexed:
                batch.create_index(INDEX[0], INDEX[1], unique=False)


def _taken(name: str, what: str) -> RuntimeError:
    return RuntimeError(
        f"Revision 0007 adds the {what} {name}, and the database already has one by that"
        " name of another shape (the project's own?): rename or drop it, then migrate again."
    )


def downgrade() -> None:
    with op.batch_alter_table("trans_llm_calls") as batch:
        batch.drop_index(INDEX[0])
        batch.drop_column("run_id")
    for name in reversed(TABLES):
        op.drop_table(name)
