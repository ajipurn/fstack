"""Agents' tables, on the one metadata (app/db/tables.py). Revision 0016
(alembic/versions/agents/) makes them."""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

# An agent: its instructions are a prompt (`prompt_key`, versioned in Prompts), and it
# runs on a provider's model with the tools it may call (tools.registered() names).
agents = sa.Table(
    "master_agents",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    sa.Column("description", sa.String(500), nullable=False, server_default=""),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("tools", large_text(), nullable=False),  # JSON list[str]
    sa.Column("max_turns", sa.Integer(), nullable=False, server_default=sa.text("8")),
    sa.Column("temperature", sa.Double(), nullable=True),
    sa.Column("max_tokens", sa.Integer(), nullable=True),
    sa.Column("reasoning_effort", sa.String(20), nullable=True),  # None = the model's default
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)

# A conversation with an agent: its runs are its turns, and each sees the completed turns
# before it. Its prompt version, provider and model are fixed when it starts, so every turn
# talks to the same model under the same instructions.
agent_sessions = sa.Table(
    "trans_agent_sessions",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("agent_id", sa.String(80), nullable=False),
    sa.Column("agent_name", sa.String(160), nullable=False, server_default=""),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("prompt_version_id", sa.String(80), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    sa.Index("ix_agent_sessions_agent_id", "agent_id", "created_at"),
    **MYSQL,
)

# A turn of a session: the agent working on one input. It runs on its session's prompt
# version, provider and model, so a run that waits days for an approval goes on as it started.
agent_runs = sa.Table(
    "trans_agent_runs",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("session_id", sa.String(80), nullable=False),
    sa.Column("seq", sa.Integer(), nullable=False, server_default=sa.text("1")),  # its turn
    sa.Column("agent_id", sa.String(80), nullable=False),
    sa.Column("agent_name", sa.String(160), nullable=False, server_default=""),
    sa.Column("input", large_text(), nullable=False),
    # JSON list of stored images (trans_stored_files ids) sent with the input.
    sa.Column("attachments", large_text(), nullable=True),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("prompt_version_id", sa.String(80), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("answer", large_text(), nullable=True),
    sa.Column("error", sa.String(1000), nullable=True),
    # While it waits for a person: the call (`3.1`) and what it would do.
    sa.Column("approval_label", sa.String(40), nullable=True),
    sa.Column("awaiting", sa.String(1000), nullable=True),
    sa.Column("turns", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("job_id", sa.String(80), nullable=True),  # the job advancing it now, or last
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    ts("finished_at", nullable=True),
    sa.Index("ix_agent_runs_agent_id", "agent_id", "created_at"),
    sa.Index("ix_agent_runs_status", "status", "created_at"),
    sa.UniqueConstraint("session_id", "seq"),
    sa.CheckConstraint(
        "status IN ('queued','running','waiting','completed','failed','cancelled')",
        name="valid_status",
    ),
    **MYSQL,
)

# A run's journal: every model turn, tool call and approval, once each (`name` is unique
# in its run), so a run that starts again replays them instead of doing them twice.
agent_steps = sa.Table(
    "trans_agent_steps",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("run_id", sa.String(80), nullable=False),
    sa.Column("name", sa.String(120), nullable=False),  # model turn 2 | tool 2.1 x | approval 2.1
    sa.Column("kind", sa.String(20), nullable=False),
    sa.Column("output", large_text(), nullable=False),  # JSON
    sa.Column("job_id", sa.String(80), nullable=True),
    ts("started_at"),
    ts("finished_at"),
    sa.UniqueConstraint("run_id", "name"),
    sa.CheckConstraint("kind IN ('model','tool','approval')", name="valid_kind"),
    **MYSQL,
)

# What the save_note tool keeps: one note per run step, so a replayed step finds its own.
agent_notes = sa.Table(
    "trans_agent_notes",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("run_id", sa.String(80), nullable=False),
    sa.Column("step", sa.String(120), nullable=False),
    sa.Column("body", large_text(), nullable=False),
    ts("created_at"),
    sa.UniqueConstraint("run_id", "step"),
    **MYSQL,
)
