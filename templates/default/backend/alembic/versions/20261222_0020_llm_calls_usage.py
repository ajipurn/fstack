"""Indexes for what the dashboard reads of trans_llm_calls. Usage's figures read every call
of their period, and a prompt's page counted each version's calls by reading the whole
table once per version. ix_llm_calls_usage holds every column the figures need and starts
with created_at, so it takes the place of ix_llm_calls_created_at.

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-22
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0020"
down_revision: str | Sequence[str] | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_llm_calls_prompt_version_id", "trans_llm_calls", ["prompt_version_id"], unique=False
    )
    op.create_index(
        "ix_llm_calls_usage",
        "trans_llm_calls",
        [
            "created_at",
            "status",
            "capability",
            "provider_id",
            "provider_name",
            "model",
            "prompt_key",
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cost_usd",
            "latency_ms",
            "audio_seconds",
            "characters",
        ],
        unique=False,
    )
    op.drop_index("ix_llm_calls_created_at", table_name="trans_llm_calls")


def downgrade() -> None:
    op.create_index("ix_llm_calls_created_at", "trans_llm_calls", ["created_at"], unique=False)
    op.drop_index("ix_llm_calls_usage", table_name="trans_llm_calls")
    op.drop_index("ix_llm_calls_prompt_version_id", table_name="trans_llm_calls")
