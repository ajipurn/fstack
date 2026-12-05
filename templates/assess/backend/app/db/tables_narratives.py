"""Report narratives' tables (a module of app/db/tables.py; revision 1001 creates them).

The library people maintain is `master_`: competencies and their key actions per level, the
numbered sentences of each competency's strengths, development and advice lists, and the
rating levels (label, interpretation and the band of mean ratings each one covers).
Participants, the ratings imported for them and the narratives generated from those are
`trans_`.

- `level` partitions the library: a framework per job level, say. A workspace with one level
  uses one value. Codes are the framework's own (`PLAN`, `PLAN-1`), unique within a level,
  and are how a ratings workbook names its columns.
- A participant's ratings and marks all come from one import (`import_id`): a ratings import
  replaces every row of each participant it matches, and deleting an import deletes its
  rows. `input_digest` hashes them; `revision` grows when it changes.
- A narrative run pins its provider, model, prompt versions and rules; each participant's
  narrative keeps its paragraphs with the payload as sent, and each paragraph its points
  (library items) with the key actions behind them.
- Foreign keys only between these tables: jobs, providers and prompts are plain ids.
- `sys_narrative_settings` (revision 1002) holds the module's workspace settings, the output
  language today, a key and its JSON value like the core's sys_settings.

Spec: docs/narratives.md §1.
"""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

LISTS = ("strengths", "development", "advice")
MARKS = ("+", "/", "-")
SECTIONS = ("strengths", "development", "advice", "competency_summary", "executive_summary")


def _within(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({','.join(repr(value) for value in values)})"


# ── library ──────────────────────────────────────────────────────────────────

competencies = sa.Table(
    "master_competencies",
    metadata,
    sa.Column("level", sa.String(40), primary_key=True),
    sa.Column("code", sa.String(40), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False),
    sa.Column("definition", large_text(), nullable=True),
    sa.Column("sort_order", sa.Integer(), nullable=False),
    # Digest of its three lists: a paragraph written from other items is stale.
    sa.Column("library_digest", sa.String(64), nullable=False),
    sa.Column("source_file", sa.String(255), nullable=False),
    sa.Column("source_sha256", sa.String(64), nullable=False),
    sa.Column("imported_by", sa.String(160), nullable=False),
    ts("imported_at"),
    **MYSQL,
)

key_actions = sa.Table(
    "master_key_actions",
    metadata,
    sa.Column("level", sa.String(40), primary_key=True),
    sa.Column("code", sa.String(40), primary_key=True),
    sa.Column("competency_code", sa.String(40), nullable=False),
    sa.Column("name", sa.String(255), nullable=False),
    # How a paragraph names it ("checking progress against the schedule"); NULL: its name.
    sa.Column("activity", sa.String(255), nullable=True),
    sa.Column("sort_order", sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(
        ["level", "competency_code"],
        ["master_competencies.level", "master_competencies.code"],
        ondelete="CASCADE",
    ),
    sa.Index("ix_key_actions_competency", "level", "competency_code"),
    **MYSQL,
)

library_items = sa.Table(
    "master_library_items",
    metadata,
    sa.Column("level", sa.String(40), primary_key=True),
    sa.Column("competency_code", sa.String(40), primary_key=True),
    sa.Column("list", sa.String(20), primary_key=True),
    sa.Column("item_no", sa.Integer(), primary_key=True),
    sa.Column("text", large_text(), nullable=False),
    sa.ForeignKeyConstraint(
        ["level", "competency_code"],
        ["master_competencies.level", "master_competencies.code"],
        ondelete="CASCADE",
    ),
    sa.CheckConstraint(_within("list", LISTS), name="valid_list"),
    sa.CheckConstraint("item_no >= 1", name="valid_item_no"),
    **MYSQL,
)

rating_levels = sa.Table(
    "master_rating_levels",
    metadata,
    sa.Column("score", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("label", sa.String(80), nullable=False),
    sa.Column("interpretation", sa.String(1000), nullable=False, server_default=""),
    # The overall category: the level whose band holds a participant's mean rating.
    sa.Column("band_start", sa.Double(), nullable=False),
    sa.Column("band_end", sa.Double(), nullable=False),
    sa.Column("updated_by", sa.String(160), nullable=False),
    ts("updated_at"),
    sa.CheckConstraint("band_start <= band_end", name="valid_band"),
    **MYSQL,
)

# ── participants and their ratings ───────────────────────────────────────────

participants = sa.Table(
    "trans_participants",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("ref", sa.String(80), nullable=False),
    sa.Column("email", sa.String(320), nullable=True),  # lower case; ratings match on it
    sa.Column("name", sa.String(255), nullable=False),  # the UI and exports only, never a model
    sa.Column("level", sa.String(40), nullable=False),
    sa.Column("input_digest", sa.String(64), nullable=True),  # NULL: no ratings or marks
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("created_by", sa.String(160), nullable=False),
    ts("created_at"),
    ts("updated_at"),
    sa.UniqueConstraint("ref"),
    sa.UniqueConstraint("email"),
    sa.Index("ix_participants_level", "level", "ref"),
    **MYSQL,
)

rating_imports = sa.Table(
    "trans_rating_imports",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("source_file", sa.String(255), nullable=False),
    sa.Column("source_sha256", sa.String(64), nullable=False),
    sa.Column("imported_by", sa.String(160), nullable=False),
    ts("imported_at"),
    sa.Column("summary", large_text(), nullable=False),  # JSON: what the import found
    sa.Index("ix_rating_imports_imported_at", "imported_at"),
    **MYSQL,
)

competency_ratings = sa.Table(
    "trans_competency_ratings",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("competency_code", sa.String(40), primary_key=True),
    sa.Column("rating", sa.Integer(), nullable=True),  # a master_rating_levels score; NULL: unrated
    sa.Column("note", large_text(), nullable=True),  # the assessor's
    sa.Column(
        "import_id",
        sa.String(80),
        sa.ForeignKey("trans_rating_imports.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Index("ix_competency_ratings_import_id", "import_id"),
    **MYSQL,
)

key_action_marks = sa.Table(
    "trans_key_action_marks",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("key_action_code", sa.String(40), primary_key=True),
    sa.Column("mark", sa.String(1), nullable=False),
    sa.Column("score", sa.Double(), nullable=True),  # orders points within a mark
    sa.Column(
        "import_id",
        sa.String(80),
        sa.ForeignKey("trans_rating_imports.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.CheckConstraint(_within("mark", MARKS), name="valid_mark"),
    sa.Index("ix_key_action_marks_import_id", "import_id"),
    **MYSQL,
)

# ── generated narratives ─────────────────────────────────────────────────────

narrative_runs = sa.Table(
    "trans_narrative_runs",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("job_id", sa.String(80), nullable=False),  # trans_jobs.id
    sa.Column("level", sa.String(40), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("provider", sa.String(160), nullable=False),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("prompts", large_text(), nullable=False),  # JSON {section: {key, version_id, …}}
    sa.Column("ranking_rule", sa.String(40), nullable=False),
    sa.Column("selection_rule", sa.String(40), nullable=False),
    sa.Column("language", sa.String(10), nullable=False),
    sa.Column("concurrency", sa.Integer(), nullable=False),
    sa.Column("created_by", sa.String(160), nullable=False),
    ts("created_at"),
    sa.UniqueConstraint("job_id"),
    sa.Index("ix_narrative_runs_level", "level", "created_at"),
    **MYSQL,
)

narrative_run_participants = sa.Table(
    "trans_narrative_run_participants",
    metadata,
    sa.Column(
        "run_id",
        sa.String(80),
        sa.ForeignKey("trans_narrative_runs.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("participant_id", sa.String(80), primary_key=True),
    sa.Column("status", sa.String(16), nullable=False),
    sa.Column("reason", sa.String(1000), nullable=True),
    sa.Column("narrative_id", sa.String(80), nullable=True),
    ts("finished_at", nullable=True),
    sa.CheckConstraint(
        _within("status", ("queued", "succeeded", "failed", "skipped")), name="valid_status"
    ),
    **MYSQL,
)

narratives = sa.Table(
    "trans_narratives",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("run_id", sa.String(80), sa.ForeignKey("trans_narrative_runs.id"), nullable=False),
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("level", sa.String(40), nullable=False),
    sa.Column("status", sa.String(16), nullable=False),
    # Level, rules, ratings, marks and scores it was written from: a change makes it stale.
    sa.Column("source_digest", sa.String(64), nullable=False),
    sa.Column("ranking_rule", sa.String(40), nullable=False),
    sa.Column("selection_rule", sa.String(40), nullable=False),
    sa.Column("language", sa.String(10), nullable=False),
    sa.Column("inputs", large_text(), nullable=False),  # JSON: the ranking with decided_by
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    ts("created_at"),
    ts("approved_at", nullable=True),
    sa.Column("approved_by", sa.String(160), nullable=True),
    sa.CheckConstraint(_within("status", ("draft", "approved")), name="valid_status"),
    sa.Index("ix_narratives_participant_id", "participant_id", "created_at"),
    sa.Index("ix_narratives_run_id", "run_id"),
    **MYSQL,
)

narrative_paragraphs = sa.Table(
    "trans_narrative_paragraphs",
    metadata,
    sa.Column(
        "narrative_id",
        sa.String(80),
        sa.ForeignKey("trans_narratives.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("section", sa.String(40), primary_key=True),
    sa.Column("slot", sa.Integer(), primary_key=True),
    sa.Column("competency_code", sa.String(40), nullable=True),  # NULL: executive_summary
    sa.Column("paragraph", large_text(), nullable=False),
    sa.Column("edited", large_text(), nullable=True),  # a reviewer's text; NULL: as generated
    sa.Column("edited_by", sa.String(160), nullable=True),
    ts("edited_at", nullable=True),
    sa.Column("prompt_key", sa.String(80), nullable=False),
    sa.Column("prompt_version_id", sa.String(80), nullable=False),
    sa.Column("prompt_version", sa.Integer(), nullable=False),
    sa.Column("prompt_digest", sa.String(64), nullable=False),
    sa.Column("payload", large_text(), nullable=False),  # the model's input, as sent
    sa.Column("payload_digest", sa.String(64), nullable=False),
    sa.Column("library_digest", sa.String(64), nullable=True),
    sa.Column("call_ids", large_text(), nullable=False),  # JSON: trans_llm_calls ids
    sa.CheckConstraint(_within("section", SECTIONS), name="valid_section"),
    sa.CheckConstraint("slot >= 1", name="valid_slot"),
    **MYSQL,
)

narrative_points = sa.Table(
    "trans_narrative_points",
    metadata,
    sa.Column(
        "narrative_id",
        sa.String(80),
        sa.ForeignKey("trans_narratives.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("section", sa.String(40), primary_key=True),
    sa.Column("slot", sa.Integer(), primary_key=True),
    sa.Column("point_no", sa.Integer(), primary_key=True),
    sa.Column("mark", sa.String(1), nullable=False),
    sa.Column("list", sa.String(20), nullable=False),
    sa.Column("item_no", sa.Integer(), nullable=False),
    sa.Column("text", large_text(), nullable=False),  # the item, as offered
    sa.CheckConstraint(_within("mark", MARKS), name="valid_mark"),
    sa.CheckConstraint(_within("list", LISTS), name="valid_list"),
    **MYSQL,
)

narrative_point_actions = sa.Table(
    "trans_narrative_point_actions",
    metadata,
    sa.Column(
        "narrative_id",
        sa.String(80),
        sa.ForeignKey("trans_narratives.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("section", sa.String(40), primary_key=True),
    sa.Column("slot", sa.Integer(), primary_key=True),
    sa.Column("point_no", sa.Integer(), primary_key=True),
    sa.Column("key_action_code", sa.String(40), primary_key=True),
    sa.Column("activity", sa.String(255), nullable=False),  # as the payload named it
    **MYSQL,
)

# ── settings ─────────────────────────────────────────────────────────────────

# Revision 1002. Key → JSON value; a key with no row reads as its default
# (services/narratives/settings.py).
narrative_settings = sa.Table(
    "sys_narrative_settings",
    metadata,
    sa.Column("key", sa.String(80), primary_key=True),
    sa.Column("value", large_text(), nullable=False),
    sa.Column("updated_by", sa.String(160), nullable=False),
    ts("updated_at"),
    **MYSQL,
)
