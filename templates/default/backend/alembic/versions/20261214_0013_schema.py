"""The whole schema in one revision: fstack's revisions 0001–0012 are merged into it.

A database already at 0013 has all of it and runs nothing; a new one gets every table here.
A database still at 0001–0012 is migrated with fstack 0.12.0's template first
(`refuse_merged` in app/db/migrations.py stops it with that). It stops before it creates
anything when the database already has one of these tables (another app's, or another
fstack project's): MySQL commits each table on its own.

A database that ran the old 0007, 0008 and 0012 has five CHECK constraints named twice over
(`ck_trans_recordings_ck_trans_recordings_valid_source`); here they're named once. A later
revision that changes one of them finds its name by inspection.

Revision ID: 0013
Revises:
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import mysql

revision: str = "0013"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = (
    "master_agents",
    "master_model_prices",
    "master_prompt_versions",
    "master_prompts",
    "master_providers",
    "sys_audit_events",
    "sys_login_attempts",
    "sys_sessions",
    "sys_settings",
    "sys_worker_heartbeats",
    "trans_agent_notes",
    "trans_agent_runs",
    "trans_agent_sessions",
    "trans_agent_steps",
    "trans_jobs",
    "trans_llm_calls",
    "trans_recordings",
    "trans_stored_files",
    "trans_transcripts",
)


def upgrade() -> None:
    if not context.is_offline_mode():
        taken = sorted(set(TABLES) & set(sa.inspect(op.get_bind()).get_table_names()))
        if taken:
            raise RuntimeError(
                f"This database already has {', '.join(taken)} (another app's, or another"
                " fstack project's). Nothing was changed: give this project a database of its own."
            )
    op.create_table(
        "master_agents",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=500), server_default="", nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("tools", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("max_turns", sa.Integer(), server_default=sa.text("8"), nullable=False),
        sa.Column("temperature", sa.Double(), nullable=True),
        sa.Column("max_tokens", sa.Integer(), nullable=True),
        sa.Column("reasoning_effort", sa.String(length=20), nullable=True),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agents")),
        sa.UniqueConstraint("name", name=op.f("uq_agents_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "master_model_prices",
        sa.Column("catalog_id", sa.String(length=80), nullable=False),
        sa.Column("model_id", sa.String(length=200), nullable=False),
        sa.Column("name", sa.String(length=200), server_default="", nullable=False),
        sa.Column("input", sa.Double(), nullable=True),
        sa.Column("output", sa.Double(), nullable=True),
        sa.Column("cache_read", sa.Double(), nullable=True),
        sa.Column("cache_write", sa.Double(), nullable=True),
        sa.Column("tiers", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("unit_rates", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("context_limit", sa.Integer(), nullable=True),
        sa.Column("output_limit", sa.Integer(), nullable=True),
        sa.Column("reasoning", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("source", sa.String(length=20), server_default="models.dev", nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("deleted_at", sa.String(length=40), nullable=True),
        sa.PrimaryKeyConstraint("catalog_id", "model_id", name=op.f("pk_model_prices")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_model_prices_model_id", "master_model_prices", ["model_id"], unique=False)
    op.create_table(
        "master_prompts",
        sa.Column("key", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=500), server_default="", nullable=False),
        sa.Column("active_version_id", sa.String(length=80), nullable=True),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_prompts")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "master_providers",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("kind", sa.String(length=40), nullable=False),
        sa.Column("protocol", sa.String(length=40), server_default="chat", nullable=False),
        sa.Column("base_url", sa.String(length=500), server_default="", nullable=False),
        sa.Column("region", sa.String(length=60), server_default="", nullable=False),
        sa.Column("catalog_id", sa.String(length=80), server_default="", nullable=False),
        sa.Column("models", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("media_models", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column(
            "encrypted_secret", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False
        ),
        sa.Column("secret_hint", sa.String(length=40), server_default="", nullable=False),
        sa.Column("enabled", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("last_tested_at", sa.String(length=40), nullable=True),
        sa.Column("last_test_ok", sa.Integer(), nullable=True),
        sa.Column("last_test_ms", sa.Integer(), nullable=True),
        sa.Column("last_test_message", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "kind IN ('openai','anthropic','bedrock','google')",
            name=op.f("ck_master_providers_valid_kind"),
        ),
        sa.CheckConstraint(
            "protocol IN ('chat','responses')", name=op.f("ck_master_providers_valid_protocol")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_providers")),
        sa.UniqueConstraint("name", name=op.f("uq_providers_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "sys_audit_events",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("actor", sa.String(length=80), nullable=True),
        sa.Column("entity_id", sa.String(length=160), nullable=False),
        sa.Column("action", sa.String(length=80), nullable=False),
        sa.Column("detail", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_events")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_audit_events_entity_id", "sys_audit_events", ["entity_id", "created_at"], unique=False
    )
    op.create_table(
        "sys_login_attempts",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("ip", sa.String(length=45), nullable=False),
        sa.Column("attempted_at", sa.Double(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_login_attempts")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_login_attempts_ip", "sys_login_attempts", ["ip", "attempted_at"], unique=False
    )
    op.create_table(
        "sys_sessions",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("key_id", sa.String(length=16), nullable=False),
        sa.Column("csrf_token", sa.String(length=80), nullable=False),
        sa.Column("expires_at", sa.Double(), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("token_hash", name=op.f("pk_sessions")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "sys_settings",
        sa.Column("key", sa.String(length=80), nullable=False),
        sa.Column("value", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("updated_by", sa.String(length=80), nullable=True),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_settings")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "sys_worker_heartbeats",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("host", sa.String(length=255), nullable=False),
        sa.Column("last_seen", sa.Double(), nullable=False),
        sa.Column("slots", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("started_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_worker_heartbeats")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_agent_notes",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("step", sa.String(length=120), nullable=False),
        sa.Column("body", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_notes")),
        sa.UniqueConstraint("run_id", "step", name=op.f("uq_agent_notes_run_id_step")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_agent_runs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("session_id", sa.String(length=80), nullable=False),
        sa.Column("seq", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("agent_id", sa.String(length=80), nullable=False),
        sa.Column("agent_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("input", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("attachments", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("answer", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("approval_label", sa.String(length=40), nullable=True),
        sa.Column("awaiting", sa.String(length=1000), nullable=True),
        sa.Column("turns", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("updated_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','waiting','completed','failed','cancelled')",
            name=op.f("ck_trans_agent_runs_valid_status"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_runs")),
        sa.UniqueConstraint("session_id", "seq", name=op.f("uq_agent_runs_session_id_seq")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_agent_runs_agent_id", "trans_agent_runs", ["agent_id", "created_at"], unique=False
    )
    op.create_index(
        "ix_agent_runs_status", "trans_agent_runs", ["status", "created_at"], unique=False
    )
    op.create_table(
        "trans_agent_sessions",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("agent_id", sa.String(length=80), nullable=False),
        sa.Column("agent_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_sessions")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_agent_sessions_agent_id",
        "trans_agent_sessions",
        ["agent_id", "created_at"],
        unique=False,
    )
    op.create_table(
        "trans_agent_steps",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("run_id", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("output", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("started_at", sa.String(length=40), nullable=False),
        sa.Column("finished_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "kind IN ('model','tool','approval')", name=op.f("ck_trans_agent_steps_valid_kind")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_steps")),
        sa.UniqueConstraint("run_id", "name", name=op.f("uq_agent_steps_run_id_name")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_table(
        "trans_jobs",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=80), nullable=False),
        sa.Column("payload", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("result", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("priority", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("progress", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("lease_token", sa.String(length=80), nullable=True),
        sa.Column("lease_until", sa.Double(), nullable=True),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("started_at", sa.String(length=40), nullable=True),
        sa.Column("finished_at", sa.String(length=40), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued','running','succeeded','failed','interrupted','cancelled')",
            name=op.f("ck_trans_jobs_valid_status"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_jobs")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_jobs_claim", "trans_jobs", ["status", "priority", "created_at"], unique=False
    )
    op.create_index("ix_jobs_lease", "trans_jobs", ["status", "lease_until"], unique=False)
    op.create_index("ix_jobs_status", "trans_jobs", ["status", "created_at"], unique=False)
    op.create_table(
        "trans_llm_calls",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("provider_id", sa.String(length=80), nullable=True),
        sa.Column("provider_name", sa.String(length=160), server_default="", nullable=False),
        sa.Column("provider_kind", sa.String(length=40), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("prompt_version_id", sa.String(length=80), nullable=True),
        sa.Column("prompt_version", sa.Integer(), nullable=True),
        sa.Column("prompt_digest", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("error", sa.String(length=1000), nullable=True),
        sa.Column("input_tokens", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("output_tokens", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("cache_read_tokens", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("cache_write_tokens", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("capability", sa.String(length=20), server_default="text", nullable=False),
        sa.Column("usage_detail", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("audio_seconds", sa.Double(), server_default=sa.text("0"), nullable=False),
        sa.Column("characters", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("cost_usd", sa.Double(), nullable=True),
        sa.Column("pricing", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("latency_ms", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("source", sa.String(length=20), server_default="api", nullable=False),
        sa.Column("job_id", sa.String(length=80), nullable=True),
        sa.Column("user_id", sa.String(length=80), nullable=True),
        sa.Column("run_id", sa.String(length=80), nullable=True),
        sa.Column("retry_succeeded", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("request", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("response", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "status IN ('ok','error')", name=op.f("ck_trans_llm_calls_valid_status")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_llm_calls")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index("ix_llm_calls_created_at", "trans_llm_calls", ["created_at"], unique=False)
    op.create_index("ix_llm_calls_job_id", "trans_llm_calls", ["job_id"], unique=False)
    op.create_index("ix_llm_calls_model", "trans_llm_calls", ["model", "created_at"], unique=False)
    op.create_index(
        "ix_llm_calls_prompt_key", "trans_llm_calls", ["prompt_key", "created_at"], unique=False
    )
    op.create_index("ix_llm_calls_run_id", "trans_llm_calls", ["run_id"], unique=False)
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
        "trans_stored_files",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("purpose", sa.String(length=20), nullable=False),
        sa.Column("filename", sa.String(length=255), server_default="", nullable=False),
        sa.Column("content_type", sa.String(length=100), nullable=False),
        sa.Column("bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("storage", sa.String(length=10), nullable=False),
        sa.Column("storage_key", sa.String(length=500), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.CheckConstraint(
            "storage IN ('local','s3')", name=op.f("ck_trans_stored_files_valid_storage")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stored_files")),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )
    op.create_index(
        "ix_stored_files_purpose", "trans_stored_files", ["purpose", "created_at"], unique=False
    )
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
    op.create_table(
        "master_prompt_versions",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("prompt_key", sa.String(length=80), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("system", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column(
            "user_template", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False
        ),
        sa.Column("variables", sa.Text().with_variant(mysql.LONGTEXT(), "mysql"), nullable=False),
        sa.Column("note", sa.String(length=500), server_default="", nullable=False),
        sa.Column("source", sa.String(length=20), server_default="ui", nullable=False),
        sa.Column("digest", sa.String(length=64), nullable=False),
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=80), nullable=True),
        sa.Column("created_at", sa.String(length=40), nullable=False),
        sa.Column("published_at", sa.String(length=40), nullable=True),
        sa.Column(
            "draft_key",
            sa.String(length=80),
            sa.Computed(
                "CASE WHEN status = 'draft' THEN prompt_key ELSE NULL END",
            ),
            nullable=True,
        ),
        sa.CheckConstraint(
            "status IN ('draft','published','retired')",
            name=op.f("ck_master_prompt_versions_valid_status"),
        ),
        sa.ForeignKeyConstraint(
            ["prompt_key"],
            ["master_prompts.key"],
            name=op.f("fk_master_prompt_versions_prompt_key_master_prompts"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_prompt_versions")),
        sa.UniqueConstraint("draft_key", name=op.f("uq_prompt_versions_draft_key")),
        sa.UniqueConstraint(
            "prompt_key", "version", name=op.f("uq_prompt_versions_prompt_key_version")
        ),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_bin",
        mysql_engine="InnoDB",
    )


def downgrade() -> None:
    op.drop_table("master_prompt_versions")
    op.drop_index("ix_transcripts_recording_id", table_name="trans_transcripts")
    op.drop_table("trans_transcripts")
    op.drop_index("ix_stored_files_purpose", table_name="trans_stored_files")
    op.drop_table("trans_stored_files")
    op.drop_index("ix_recordings_created_at", table_name="trans_recordings")
    op.drop_table("trans_recordings")
    op.drop_index("ix_llm_calls_run_id", table_name="trans_llm_calls")
    op.drop_index("ix_llm_calls_prompt_key", table_name="trans_llm_calls")
    op.drop_index("ix_llm_calls_model", table_name="trans_llm_calls")
    op.drop_index("ix_llm_calls_job_id", table_name="trans_llm_calls")
    op.drop_index("ix_llm_calls_created_at", table_name="trans_llm_calls")
    op.drop_table("trans_llm_calls")
    op.drop_index("ix_jobs_status", table_name="trans_jobs")
    op.drop_index("ix_jobs_lease", table_name="trans_jobs")
    op.drop_index("ix_jobs_claim", table_name="trans_jobs")
    op.drop_table("trans_jobs")
    op.drop_table("trans_agent_steps")
    op.drop_index("ix_agent_sessions_agent_id", table_name="trans_agent_sessions")
    op.drop_table("trans_agent_sessions")
    op.drop_index("ix_agent_runs_status", table_name="trans_agent_runs")
    op.drop_index("ix_agent_runs_agent_id", table_name="trans_agent_runs")
    op.drop_table("trans_agent_runs")
    op.drop_table("trans_agent_notes")
    op.drop_table("sys_worker_heartbeats")
    op.drop_table("sys_settings")
    op.drop_table("sys_sessions")
    op.drop_index("ix_login_attempts_ip", table_name="sys_login_attempts")
    op.drop_table("sys_login_attempts")
    op.drop_index("ix_audit_events_entity_id", table_name="sys_audit_events")
    op.drop_table("sys_audit_events")
    op.drop_table("master_providers")
    op.drop_table("master_prompts")
    op.drop_index("ix_model_prices_model_id", table_name="master_model_prices")
    op.drop_table("master_model_prices")
    op.drop_table("master_agents")
