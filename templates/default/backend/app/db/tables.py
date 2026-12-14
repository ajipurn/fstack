"""Table definitions (SQLAlchemy Core). Alembic owns the schema; this module is
the typed reference services and tests use. Conventions:

- ids are String(80) uuid4 text; timestamps are ISO-8601 String(40) via stamp();
  lease/heartbeat times are epoch seconds (Double)
- JSON lives in LONGTEXT (`large_text()`), booleans are Integer 0/1
- every MySQL table: InnoDB, utf8mb4, utf8mb4_bin
- optimistic locking with an integer `revision`
- every table name starts with what it holds (new tables too):
  `master_` reference and configuration data people maintain (providers, prompts, prices),
  `trans_` records the app produces as work happens (calls, jobs),
  `sys_` the framework's own machinery (sessions, login attempts, settings, audit log,
  worker heartbeats, and Alembic's `sys_alembic_version`).
- the schema can share a database with other apps: migrations and autogenerate only
  touch the tables defined here, by exact name, never "anything starting with sys_".
  Another app's table with the same name as one of these would collide.
- CHECK and foreign key names, which MySQL scopes to the whole database, carry the full
  table name (`ck_trans_jobs_valid_status`); index, unique and primary key names are per
  table and drop the category prefix (`ix_jobs_status`).
- tables a project added under the old rule (`fstack_widgets`) keep working: their index,
  unique and primary key names drop `fstack_` the same way, as their revisions made them.
- a module's tables live in `app/db/tables_<m>.py` (app.core.discover), on this `metadata`
  with MYSQL, ts() and large_text(). This file imports them right after those helpers, so
  Alembic's autogenerate and the tests see them like these. Their names are plain
  master_/trans_/sys_ ones like these, with no module infix (`trans_participants`, not
  `trans_<m>_participants`), so every table shares one namespace: make the module's first
  revision stop, before it creates anything, when one of its names is already taken
  (AGENTS.md, Modules, has the lines). They have no foreign keys into these tables (a
  plain id column), so a revision that renames one of these leaves them alone.
"""

import sqlalchemy as sa
from sqlalchemy.dialects.mysql import LONGTEXT

from app.core.discover import modules

CATEGORIES = ("master_", "trans_", "sys_")
# The old naming rule: every table started with this. A project's own may still.
LEGACY_PREFIX = "fstack_"


def _bare_table(constraint: sa.Constraint, table: sa.Table) -> str:
    """The table's name without its category (or legacy) prefix: `trans_jobs` → `jobs`."""
    for prefix in (*CATEGORIES, LEGACY_PREFIX):
        if table.name.startswith(prefix):
            return table.name.removeprefix(prefix)
    return table.name


metadata = sa.MetaData(
    naming_convention={
        "bare_table": _bare_table,
        "ix": "ix_%(bare_table)s_%(column_0_name)s",
        "uq": "uq_%(bare_table)s_%(column_0_N_name)s",
        "ck": "ck_%(table_name)s_%(constraint_name)s",
        "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
        "pk": "pk_%(bare_table)s",
    }
)
MYSQL = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}


def large_text() -> sa.types.TypeEngine:
    return sa.Text().with_variant(LONGTEXT(), "mysql")


def ts(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.String(40), nullable=nullable)


# Modules' tables (app/db/tables_<m>.py) join this metadata; they need only what is above.
# A tables_ module imported first works too: this only imports, and gets the one loading.
modules("app.db", "tables_")

sessions = sa.Table(
    "sys_sessions",
    metadata,
    sa.Column("token_hash", sa.String(64), primary_key=True),
    # Fingerprint of the access key that opened it: a new key ends old sessions.
    sa.Column("key_id", sa.String(16), nullable=False),
    sa.Column("csrf_token", sa.String(80), nullable=False),
    sa.Column("expires_at", sa.Double(), nullable=False),
    ts("created_at"),
    # The member whose key opened it (sys_members); NULL = the owner's key (APP_ACCESS_KEY).
    sa.Column("member_id", sa.String(80), nullable=True),
    **MYSQL,
)

# What a role may do (services/roles.py). Revision 0014 makes Admin, Editor and Viewer.
roles = sa.Table(
    "sys_roles",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    sa.Column("permissions", large_text(), nullable=False),  # JSON list[str] (core/permissions)
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)

# A person who may sign in: a name, one role and a key of their own (services/members.py).
# The owner's key (APP_ACCESS_KEY) is no row: it may do everything.
members = sa.Table(
    "sys_members",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    # Unique; members.py also refuses a name that differs from a member's only in case.
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    sa.Column("role_id", sa.String(80), sa.ForeignKey("sys_roles.id"), nullable=False),
    # sha256 of their key (security.digest). The key itself is shown once and never stored.
    sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
    ts("key_created_at"),
    # Their last sign-in in the dashboard; NULL = never. Bearer calls write nothing.
    ts("last_seen_at", nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)

login_attempts = sa.Table(
    "sys_login_attempts",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("ip", sa.String(45), nullable=False),
    sa.Column("attempted_at", sa.Double(), nullable=False),
    sa.Index("ix_login_attempts_ip", "ip", "attempted_at"),
    **MYSQL,
)

audit_events = sa.Table(
    "sys_audit_events",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("actor", sa.String(80), nullable=True),  # dashboard | api | NULL (seed)
    sa.Column("entity_id", sa.String(160), nullable=False),
    sa.Column("action", sa.String(80), nullable=False),
    sa.Column("detail", large_text(), nullable=False),
    ts("created_at"),
    sa.Column("member_id", sa.String(80), nullable=True),  # who acted; NULL = owner or system
    sa.Index("ix_audit_events_entity_id", "entity_id", "created_at"),
    **MYSQL,
)

# ── LLM: providers, prompts ───────────────────────────────────────────────────

providers = sa.Table(
    "master_providers",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False, unique=True),
    # openai | anthropic | bedrock | google. "openai" also covers every
    # OpenAI-compatible endpoint (OpenRouter, Groq, vLLM, Ollama, Bedrock Mantle,
    # Cloudflare Workers AI…).
    sa.Column("kind", sa.String(40), nullable=False),
    sa.Column("protocol", sa.String(40), nullable=False, server_default="chat"),
    sa.Column("base_url", sa.String(500), nullable=False, server_default=""),
    sa.Column("region", sa.String(60), nullable=False, server_default=""),
    # models.dev catalog its calls are priced from (backends.CATALOGS), blank = its kind's
    # own (backends.default_catalog)
    sa.Column("catalog_id", sa.String(80), nullable=False, server_default=""),
    sa.Column("models", large_text(), nullable=False),  # JSON list[str]
    # JSON {"transcribe": [...], "speech": [...]}: the listed models each
    # media capability can use. NULL = none listed.
    sa.Column("media_models", large_text(), nullable=True),
    sa.Column("encrypted_secret", large_text(), nullable=False),
    sa.Column("secret_hint", sa.String(40), nullable=False, server_default=""),
    sa.Column("enabled", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ts("last_tested_at", nullable=True),
    sa.Column("last_test_ok", sa.Integer(), nullable=True),
    sa.Column("last_test_ms", sa.Integer(), nullable=True),
    sa.Column("last_test_message", sa.String(500), nullable=True),
    ts("created_at"),
    ts("updated_at"),
    sa.CheckConstraint("kind IN ('openai','anthropic','bedrock','google')", name="valid_kind"),
    sa.CheckConstraint("protocol IN ('chat','responses')", name="valid_protocol"),
    **MYSQL,
)

prompts = sa.Table(
    "master_prompts",
    metadata,
    sa.Column("key", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False),
    sa.Column("description", sa.String(500), nullable=False, server_default=""),
    # The version runs use by default. Rollback = point at an older version.
    sa.Column("active_version_id", sa.String(80), nullable=True),
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ts("created_at"),
    ts("updated_at"),
    **MYSQL,
)

prompt_versions = sa.Table(
    "master_prompt_versions",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("prompt_key", sa.String(80), sa.ForeignKey("master_prompts.key"), nullable=False),
    sa.Column("version", sa.Integer(), nullable=False),
    sa.Column("status", sa.String(20), nullable=False),  # draft | published | retired
    sa.Column("system", large_text(), nullable=False),
    sa.Column("user_template", large_text(), nullable=False),
    sa.Column("variables", large_text(), nullable=False),  # JSON list[str]
    sa.Column("note", sa.String(500), nullable=False, server_default=""),
    sa.Column("source", sa.String(20), nullable=False, server_default="ui"),  # ui | file
    sa.Column("digest", sa.String(64), nullable=False),
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("published_at", nullable=True),
    # MySQL has no partial unique index: a generated column that is only
    # non-NULL for drafts makes "one draft per prompt" a unique constraint.
    sa.Column(
        "draft_key",
        sa.String(80),
        sa.Computed("CASE WHEN status = 'draft' THEN prompt_key ELSE NULL END"),
        nullable=True,
    ),
    sa.UniqueConstraint("prompt_key", "version"),
    sa.UniqueConstraint("draft_key"),
    sa.CheckConstraint("status IN ('draft','published','retired')", name="valid_status"),
    **MYSQL,
)


# ── Observability ────────────────────────────────────────────────────────────

model_prices = sa.Table(
    "master_model_prices",
    metadata,
    sa.Column("catalog_id", sa.String(80), primary_key=True),
    sa.Column("model_id", sa.String(200), primary_key=True),
    sa.Column("name", sa.String(200), nullable=False, server_default=""),
    # USD per 1M tokens, as published by models.dev
    sa.Column("input", sa.Double(), nullable=True),
    sa.Column("output", sa.Double(), nullable=True),
    sa.Column("cache_read", sa.Double(), nullable=True),
    sa.Column("cache_write", sa.Double(), nullable=True),
    sa.Column("tiers", large_text(), nullable=True),  # JSON, context-size price tiers
    # JSON: audio and image tokens' own rates (USD per 1M), and prices per unit for models
    # billed by something else: audio_minute, characters (per 1M) (pricing.UNIT_KEYS).
    sa.Column("unit_rates", large_text(), nullable=True),
    sa.Column("context_limit", sa.Integer(), nullable=True),
    sa.Column("output_limit", sa.Integer(), nullable=True),
    sa.Column("reasoning", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("source", sa.String(20), nullable=False, server_default="models.dev"),
    ts("updated_at"),
    # Set when someone deletes the model on the Models page: no call is billed at it, and a
    # sync keeps it deleted until it is restored (pricing.delete_prices, restore_prices).
    ts("deleted_at", nullable=True),
    sa.Index("ix_model_prices_model_id", "model_id"),
    **MYSQL,
)

llm_calls = sa.Table(
    "trans_llm_calls",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("provider_id", sa.String(80), nullable=True),
    sa.Column("provider_name", sa.String(160), nullable=False, server_default=""),
    sa.Column("provider_kind", sa.String(40), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("prompt_version_id", sa.String(80), nullable=True),
    sa.Column("prompt_version", sa.Integer(), nullable=True),
    sa.Column("prompt_digest", sa.String(64), nullable=True),
    sa.Column("status", sa.String(20), nullable=False),  # ok | error
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("input_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("output_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("cache_read_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("cache_write_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
    # What the request did: text (a model answered) | transcribe | speech.
    sa.Column("capability", sa.String(20), nullable=False, server_default="text"),
    # JSON: how many of the tokens above were audio or images (Usage.detail()), else NULL.
    sa.Column("usage_detail", large_text(), nullable=True),
    sa.Column("audio_seconds", sa.Double(), nullable=False, server_default=sa.text("0")),
    sa.Column("characters", sa.Integer(), nullable=False, server_default=sa.text("0")),
    # NULL = no price known for this model (shown as "unpriced", never as $0).
    sa.Column("cost_usd", sa.Double(), nullable=True),
    sa.Column("pricing", large_text(), nullable=True),  # rate snapshot used for cost_usd
    sa.Column("latency_ms", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("source", sa.String(20), nullable=False, server_default="api"),  # api|job|dashboard
    sa.Column("job_id", sa.String(80), nullable=True),
    sa.Column("user_id", sa.String(80), nullable=True),
    # The agent run (trans_agent_runs) that made the request, if one did.
    sa.Column("run_id", sa.String(80), nullable=True),
    # 1 on a failed attempt that a later attempt of the same run made up for.
    sa.Column("retry_succeeded", sa.Integer(), nullable=False, server_default=sa.text("0")),
    sa.Column("request", large_text(), nullable=True),  # only with APP_LOG_LLM_PAYLOADS
    sa.Column("response", large_text(), nullable=True),
    ts("created_at"),
    sa.Index("ix_llm_calls_created_at", "created_at"),
    sa.Index("ix_llm_calls_prompt_key", "prompt_key", "created_at"),
    sa.Index("ix_llm_calls_model", "model", "created_at"),
    sa.Index("ix_llm_calls_job_id", "job_id"),  # a job's calls (calls.by_job)
    sa.Index("ix_llm_calls_run_id", "run_id"),
    sa.CheckConstraint("status IN ('ok','error')", name="valid_status"),
    **MYSQL,
)

# ── Files: uploads and what models make ─────────────────────────────────────

# The bytes live in app/core/storage.py (disk or S3), under storage_key; a row per file.
stored_files = sa.Table(
    "trans_stored_files",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    # attachment (sent to a model) | recording | speech (services/files.PURPOSES)
    sa.Column("purpose", sa.String(20), nullable=False),
    sa.Column("filename", sa.String(255), nullable=False, server_default=""),
    sa.Column("content_type", sa.String(100), nullable=False),
    sa.Column("bytes", sa.BigInteger(), nullable=False),
    sa.Column("sha256", sa.String(64), nullable=False),
    sa.Column("storage", sa.String(10), nullable=False),
    sa.Column("storage_key", sa.String(500), nullable=False),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    sa.Index("ix_stored_files_purpose", "purpose", "created_at"),
    sa.CheckConstraint("storage IN ('local','s3')", name="valid_storage"),
    **MYSQL,
)

# ── Agents ───────────────────────────────────────────────────────────────────

# An agent: its instructions are a prompt (`prompt_key`, versioned in Prompts), and it
# runs on a provider's model with the tools it may call (services/tools.py names).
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

# ── Audio ────────────────────────────────────────────────────────────────────

# A recording: the audio of an upload (or of speech a model made), kept as mono FLAC in
# trans_stored_files, with its loudness for a waveform worked out once.
recordings = sa.Table(
    "trans_recordings",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(255), nullable=False, server_default=""),
    sa.Column("file_id", sa.String(80), nullable=False),  # the FLAC (trans_stored_files)
    sa.Column("source", sa.String(20), nullable=False),
    sa.Column("duration_s", sa.Double(), nullable=False),
    sa.Column("sample_rate", sa.Integer(), nullable=False),
    sa.Column("bytes", sa.BigInteger(), nullable=False),
    sa.Column("peaks", large_text(), nullable=False),  # JSON: 1000 loudness values, 0–1
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    sa.Index("ix_recordings_created_at", "created_at"),
    sa.CheckConstraint("source IN ('upload','speech')", name="valid_source"),
    **MYSQL,
)

# A transcription of a recording, made by an `audio.transcribe` job. A long recording is
# sent in parts; `parts` keeps the ones done, so a requeued job carries on after them.
transcripts = sa.Table(
    "trans_transcripts",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("recording_id", sa.String(80), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("provider_name", sa.String(160), nullable=False, server_default=""),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("language", sa.String(20), nullable=True),  # asked for; NULL = the model tells
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("text", large_text(), nullable=True),
    sa.Column("words", large_text(), nullable=True),  # JSON [{text, start, end}], seconds
    sa.Column("segments", large_text(), nullable=True),  # JSON [{text, start, end}]
    sa.Column("parts", large_text(), nullable=True),  # JSON: the parts transcribed so far
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("job_id", sa.String(80), nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("finished_at", nullable=True),
    sa.Index("ix_transcripts_recording_id", "recording_id", "created_at"),
    sa.CheckConstraint("status IN ('queued','running','completed','failed')", name="valid_status"),
    **MYSQL,
)

# ── Background jobs (MySQL-leased, no blind replay) ──────────────────────────

jobs = sa.Table(
    "trans_jobs",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("kind", sa.String(80), nullable=False),
    sa.Column("payload", large_text(), nullable=False),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("result", large_text(), nullable=True),
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
    # Higher runs first; jobs of one priority run oldest first.
    sa.Column("priority", sa.SmallInteger(), nullable=False, server_default=sa.text("0")),
    # What its handler last reported, JSON: {"done": 3, "total": 10, "message": "…"}.
    sa.Column("progress", large_text(), nullable=True),
    sa.Column("lease_token", sa.String(80), nullable=True),
    sa.Column("lease_until", sa.Double(), nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("started_at", nullable=True),
    ts("finished_at", nullable=True),
    sa.Index("ix_jobs_status", "status", "created_at"),
    sa.Index("ix_jobs_lease", "status", "lease_until"),
    sa.Index("ix_jobs_claim", "status", "priority", "created_at"),
    sa.CheckConstraint(
        "status IN ('queued','running','succeeded','failed','interrupted','cancelled')",
        name="valid_status",
    ),
    **MYSQL,
)

worker_heartbeats = sa.Table(
    "sys_worker_heartbeats",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("host", sa.String(255), nullable=False),
    sa.Column("last_seen", sa.Double(), nullable=False),
    # How many jobs it runs at once (APP_WORKER_CONCURRENCY).
    sa.Column("slots", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ts("started_at"),
    **MYSQL,
)

# Workspace-wide preferences set from the dashboard (Configure → Layout): one row per
# key, the value as JSON. A key with no row reads as its default (services/settings.py).
settings = sa.Table(
    "sys_settings",
    metadata,
    sa.Column("key", sa.String(80), primary_key=True),
    sa.Column("value", large_text(), nullable=False),
    ts("updated_at"),
    sa.Column("updated_by", sa.String(80), nullable=True),
    **MYSQL,
)
