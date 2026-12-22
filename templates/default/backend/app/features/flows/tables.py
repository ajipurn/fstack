"""Flows' tables, on the one metadata (app/db/tables.py). Revisions 0018 and 0021
(alembic/versions/flows/) make them."""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

# A run of a flow (`flow`, its name in catalog.FLOWS) on an input, with the provider and
# model every model call of the run uses. One job (`job_id`) carries it, and a resume
# requeues that job, so the run's calls in trans_llm_calls are the job's. `graph` is the
# flow's as the run was queued, then that of the engine it ran on, so a later change to its
# code leaves its drawing as it ran; `current_nodes` are those running, or where the run
# failed or stopped.
flow_runs = sa.Table(
    "trans_flow_runs",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("flow", sa.String(80), nullable=False),
    sa.Column("input", large_text(), nullable=False),  # JSON: the flow's starting state
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("output", large_text(), nullable=True),  # JSON: its final state
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("graph", large_text(), nullable=True),  # JSON: graph.Graph
    sa.Column("current_nodes", large_text(), nullable=True),  # JSON list[str]
    sa.Column("job_id", sa.String(80), nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    ts("finished_at", nullable=True),
    sa.Index("ix_flow_runs_flow", "flow", "created_at"),
    sa.CheckConstraint(
        "status IN ('queued','running','completed','failed','cancelled')", name="valid_status"
    ),
    **MYSQL,
)

# llmfy's checkpoints of a run (engine.Checkpoints): one per node that finished, in the
# order they finished. They are the run's trace, and a resumed run replays a node's
# `updates` instead of running it again. `invoke_id` is one attempt at the run (llmfy's
# session).
flow_checkpoints = sa.Table(
    "trans_flow_checkpoints",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column(
        "run_id",
        sa.String(80),
        sa.ForeignKey("trans_flow_runs.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("invoke_id", sa.String(80), nullable=False),
    sa.Column("node", sa.String(120), nullable=False),
    sa.Column("prev_node", sa.String(120), nullable=False),
    sa.Column("step", sa.Integer(), nullable=False),
    sa.Column("updated_fields", large_text(), nullable=False),  # JSON list[str]
    sa.Column("attempt", sa.Integer(), nullable=True),  # None: a dynamic fan-out's
    sa.Column("dispatch_id", sa.String(80), nullable=True),
    sa.Column("updates", large_text(), nullable=True),  # JSON: what the node returned
    sa.Column("state", large_text(), nullable=False),  # JSON: the state after it
    ts("created_at"),
    sa.Index("ix_flow_checkpoints_run_id", "run_id", "created_at"),
    **MYSQL,
)
