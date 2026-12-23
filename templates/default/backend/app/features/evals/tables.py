"""Evals' tables, on the one metadata (app/db/tables.py). Revision 0022
(alembic/versions/evals/) makes them."""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

# Cases to try a prompt on, and the checks its answers have to pass.
eval_sets = sa.Table(
    "master_eval_sets",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("name", sa.String(160), nullable=False),
    sa.Column("description", sa.String(500), nullable=False, server_default=""),
    sa.Column("checks", large_text(), nullable=False),  # JSON list[schemas.Check]
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    sa.Index("ix_eval_sets_prompt_key", "prompt_key"),
    **MYSQL,
)

eval_cases = sa.Table(
    "master_eval_cases",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column(
        "set_id",
        sa.String(80),
        sa.ForeignKey("master_eval_sets.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("position", sa.Integer(), nullable=False),
    sa.Column("name", sa.String(160), nullable=False, server_default=""),
    sa.Column("variables", large_text(), nullable=False),  # JSON dict[str, str]
    sa.Column("expected", large_text(), nullable=False),  # blank: none given
    ts("created_at"),
    ts("updated_at"),
    sa.Index("ix_eval_cases_set_id", "set_id", "position"),
    **MYSQL,
)

# A run answers every case with every candidate and grades the answers. It keeps the checks,
# the candidates' texts and the cases as they were when it started, so an edit meanwhile
# never mixes two of them in one result. One job (`job_id`) carries it, and a resume requeues
# that job, so the run's calls in trans_llm_calls are the job's.
eval_runs = sa.Table(
    "trans_eval_runs",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column(
        "set_id",
        sa.String(80),
        sa.ForeignKey("master_eval_sets.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("checks", large_text(), nullable=False),  # JSON, the set's
    # Who grades the `judge` checks, and with which version of the eval-judge prompt. NULL
    # without such a check.
    sa.Column("judge_provider_id", sa.String(80), nullable=True),
    sa.Column("judge_model", sa.String(200), nullable=True),
    sa.Column("judge_version_id", sa.String(80), nullable=True),
    sa.Column("cases", sa.Integer(), nullable=False),  # how many
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("job_id", sa.String(80), nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    ts("finished_at", nullable=True),
    sa.Index("ix_eval_runs_set_id", "set_id", "created_at"),
    sa.CheckConstraint(
        "status IN ('queued','running','completed','failed','cancelled')", name="valid_status"
    ),
    **MYSQL,
)


def _run_id() -> sa.Column:
    return sa.Column(
        "run_id",
        sa.String(80),
        sa.ForeignKey("trans_eval_runs.id", ondelete="CASCADE"),
        nullable=False,
    )


# What a run compares: a prompt version's text on a provider's model. The one at position 0
# is what the others are held against.
eval_candidates = sa.Table(
    "trans_eval_candidates",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    _run_id(),
    sa.Column("position", sa.Integer(), nullable=False),
    sa.Column("version_id", sa.String(80), nullable=False),
    sa.Column("version", sa.Integer(), nullable=False),
    sa.Column("draft", sa.Integer(), nullable=False),  # 1: it was one when the run started
    sa.Column("digest", sa.String(64), nullable=False),
    sa.Column("system", large_text(), nullable=False),
    sa.Column("user_template", large_text(), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("provider", sa.String(160), nullable=False),  # its name then
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("reasoning_effort", sa.String(20), nullable=True),
    sa.UniqueConstraint("run_id", "position"),
    **MYSQL,
)

eval_run_cases = sa.Table(
    "trans_eval_run_cases",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    _run_id(),
    sa.Column("position", sa.Integer(), nullable=False),
    sa.Column("name", sa.String(160), nullable=False),
    sa.Column("variables", large_text(), nullable=False),
    sa.Column("expected", large_text(), nullable=False),
    sa.UniqueConstraint("run_id", "position"),
    **MYSQL,
)

# One candidate's answer to one case. It is written as soon as the model answered, so a run
# that stops never pays for it twice: `answered` still waits for its judge, `done` is graded,
# and `error` is a call that failed (the answer's, or with an `output` the judge's).
eval_answers = sa.Table(
    "trans_eval_answers",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    _run_id(),
    sa.Column(
        "candidate_id",
        sa.String(80),
        sa.ForeignKey("trans_eval_candidates.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column(
        "case_id",
        sa.String(80),
        sa.ForeignKey("trans_eval_run_cases.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("output", large_text(), nullable=True),
    # JSON, once graded: a {passed, reason} per check, in the run's order, and the numbers of
    # the checks that failed ([] = the answer passed).
    sa.Column("verdicts", large_text(), nullable=True),
    sa.Column("failed", sa.String(200), nullable=True),
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("cost_usd", sa.Double(), nullable=True),  # the answer's own; NULL = unpriced
    sa.Column("latency_ms", sa.Integer(), nullable=True),
    ts("created_at"),
    sa.UniqueConstraint("candidate_id", "case_id"),
    sa.Index("ix_eval_answers_run_id", "run_id"),
    sa.CheckConstraint("status IN ('answered','done','error')", name="valid_status"),
    **MYSQL,
)
