"""Integration's tables (a module of app/db/tables.py; revision 1002 creates them).

Integration computes each participant's key action marks and competency ratings from the
results of several assessment instruments. People maintain the `master_` part: the
instruments, each level's parameters and weights, and the rating lookup. The `trans_` part
holds the instrument results imported for participants and what was computed from them.

- An instrument gives each key action (or each competency, for all its key actions) a
  colour, a level or a score. `required` says what happens when its result is missing: a
  required one keeps the key action pending, an optional one is left out.
- Weights are sets that sum to 1000 (per mille): a level's default set, and custom sets
  for a competency or a key action. An instrument at 0 in a key action's set doesn't
  assess it.
- The rating lookup turns a competency's red, yellow and green key actions into a rating
  (a master_rating_levels score).
- A result row holds a value (a level or a score), a colour, or the reason there is none.
  Rows keep the import they came from: deleting the import deletes them.
- What is computed is kept per participant with the digests of the parameters and
  inputs it came from. In the `integration` rating source it is also written to the
  narratives' trans_competency_ratings and trans_key_action_marks, under the
  trans_rating_imports row `integration` (whose `kind` says so).

Spec: docs/integration.md §1.
"""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

SCOPES = ("key_action", "competency")
KINDS = ("colour", "level", "score")
COLOURS = ("red", "yellow", "green")
REASONS = ("not_rated", "not_assessed", "flagged")
WEIGHT_SCOPES = ("default", "competency", "key_action")
STATUSES = ("final", "provisional", "pending")
COMPETENCY_STATUSES = (*STATUSES, "no_lookup")


def _within(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({','.join(repr(value) for value in values)})"


# ── configuration ────────────────────────────────────────────────────────────

instruments = sa.Table(
    "master_instruments",
    metadata,
    sa.Column("code", sa.String(40), primary_key=True),
    sa.Column("name", sa.String(160), nullable=False),
    sa.Column("description", sa.String(1000), nullable=False, server_default=""),
    sa.Column("scope", sa.String(20), nullable=False),
    sa.Column("kind", sa.String(10), nullable=False),
    # A level instrument's range, and where its colours change: ≤ red_to red, ≥ green_from green.
    sa.Column("level_min", sa.Integer(), nullable=True),
    sa.Column("level_max", sa.Integer(), nullable=True),
    sa.Column("red_to", sa.Integer(), nullable=True),
    sa.Column("green_from", sa.Integer(), nullable=True),
    sa.Column("required", sa.Integer(), nullable=False),  # 0/1
    sa.Column("sort_order", sa.Integer(), nullable=False),
    sa.Column("updated_by", sa.String(160), nullable=False),
    ts("updated_at"),
    sa.CheckConstraint(_within("scope", SCOPES), name="valid_scope"),
    sa.CheckConstraint(_within("kind", KINDS), name="valid_kind"),
    sa.CheckConstraint(
        "kind <> 'level' OR (level_min IS NOT NULL AND level_max IS NOT NULL"
        " AND red_to IS NOT NULL AND green_from IS NOT NULL"
        " AND level_min <= red_to AND red_to < green_from AND green_from <= level_max)",
        name="valid_levels",
    ),
    **MYSQL,
)

integration_settings = sa.Table(
    "master_integration_settings",
    metadata,
    sa.Column("level", sa.String(40), primary_key=True),
    sa.Column("rule", sa.String(40), nullable=False),
    sa.Column("colour_value", sa.Double(), nullable=False),  # green +c, yellow 0, red −c
    sa.Column("neutral_band", sa.Double(), nullable=False),  # |score| ≤ band: yellow
    # Covers this level's weights too: a save from an older revision is a 409.
    sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    sa.Column("updated_by", sa.String(160), nullable=False),
    ts("updated_at"),
    sa.CheckConstraint("colour_value > 0 AND colour_value <= 1", name="valid_colour_value"),
    sa.CheckConstraint("neutral_band >= 0 AND neutral_band < 1", name="valid_neutral_band"),
    **MYSQL,
)

integration_weights = sa.Table(
    "master_integration_weights",
    metadata,
    sa.Column("level", sa.String(40), primary_key=True),
    sa.Column("scope", sa.String(20), primary_key=True),
    sa.Column("code", sa.String(40), primary_key=True),  # '' for the default set
    sa.Column(
        "instrument_code",
        sa.String(40),
        sa.ForeignKey("master_instruments.code", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("weight", sa.Integer(), nullable=False),  # per mille; a set sums to 1000
    sa.CheckConstraint(_within("scope", WEIGHT_SCOPES), name="valid_scope"),
    sa.CheckConstraint("weight >= 0 AND weight <= 1000", name="valid_weight"),
    sa.Index("ix_integration_weights_instrument_code", "instrument_code"),
    **MYSQL,
)

rating_lookup = sa.Table(
    "master_rating_lookup",
    metadata,
    sa.Column("key_action_count", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("red", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("yellow", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("green", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("rating", sa.Integer(), nullable=False),  # a master_rating_levels score
    sa.Column("updated_by", sa.String(160), nullable=False),
    ts("updated_at"),
    sa.CheckConstraint(
        "red >= 0 AND yellow >= 0 AND green >= 0 AND red + yellow + green = key_action_count",
        name="valid_counts",
    ),
    **MYSQL,
)

# ── instrument results ───────────────────────────────────────────────────────

instrument_imports = sa.Table(
    "trans_instrument_imports",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("source_file", sa.String(255), nullable=False),
    sa.Column("source_sha256", sa.String(64), nullable=False),
    sa.Column("imported_by", sa.String(160), nullable=False),
    ts("imported_at"),
    sa.Column("summary", large_text(), nullable=False),  # JSON: what the import found
    sa.Index("ix_instrument_imports_imported_at", "imported_at"),
    **MYSQL,
)

instrument_results = sa.Table(
    "trans_instrument_results",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column(
        "instrument_code",
        sa.String(40),
        sa.ForeignKey("master_instruments.code"),
        primary_key=True,
    ),
    sa.Column("target_code", sa.String(40), primary_key=True),  # a key action or a competency
    sa.Column("value", sa.Double(), nullable=True),  # a level or a score
    sa.Column("colour", sa.String(6), nullable=True),
    sa.Column("reason", sa.String(20), nullable=True),  # why there is no value
    sa.Column("note", sa.String(1000), nullable=True),
    sa.Column(
        "import_id",
        sa.String(80),
        sa.ForeignKey("trans_instrument_imports.id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.CheckConstraint(
        "(value IS NOT NULL) + (colour IS NOT NULL) + (reason IS NOT NULL) = 1",
        name="one_of_value_colour_reason",
    ),
    sa.CheckConstraint(f"colour IS NULL OR {_within('colour', COLOURS)}", name="valid_colour"),
    sa.CheckConstraint(f"reason IS NULL OR {_within('reason', REASONS)}", name="valid_reason"),
    sa.Index("ix_instrument_results_import_id", "import_id"),
    sa.Index("ix_instrument_results_instrument_code", "instrument_code"),
    **MYSQL,
)

# ── what was computed ────────────────────────────────────────────────────────

integration_participants = sa.Table(
    "trans_integration_participants",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("level", sa.String(40), nullable=False),
    sa.Column("status", sa.String(16), nullable=False),
    sa.Column("rule", sa.String(40), nullable=False),
    sa.Column("params_digest", sa.String(64), nullable=False),
    sa.Column("inputs_digest", sa.String(64), nullable=False),
    sa.Column("reasons", large_text(), nullable=False),  # JSON: why it is pending, for people
    ts("computed_at"),
    sa.CheckConstraint(_within("status", STATUSES), name="valid_status"),
    **MYSQL,
)

integration_key_actions = sa.Table(
    "trans_integration_key_actions",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("key_action_code", sa.String(40), primary_key=True),
    sa.Column("status", sa.String(16), nullable=False),
    sa.Column("score", sa.Double(), nullable=True),  # NULL while pending
    sa.Column("colour", sa.String(6), nullable=True),
    sa.Column("weights_from", sa.String(20), nullable=True),  # default, competency or key_action
    sa.Column("contributions", large_text(), nullable=False),  # JSON: one entry per instrument
    sa.Column("reasons", large_text(), nullable=False),  # JSON: what is missing, and its effect
    sa.CheckConstraint(_within("status", STATUSES), name="valid_status"),
    sa.CheckConstraint(f"colour IS NULL OR {_within('colour', COLOURS)}", name="valid_colour"),
    **MYSQL,
)

integration_competencies = sa.Table(
    "trans_integration_competencies",
    metadata,
    sa.Column(
        "participant_id",
        sa.String(80),
        sa.ForeignKey("trans_participants.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("competency_code", sa.String(40), primary_key=True),
    sa.Column("status", sa.String(16), nullable=False),
    sa.Column("red", sa.Integer(), nullable=False),
    sa.Column("yellow", sa.Integer(), nullable=False),
    sa.Column("green", sa.Integer(), nullable=False),
    sa.Column("rating", sa.Integer(), nullable=True),
    sa.Column("reason", sa.String(1000), nullable=True),
    sa.CheckConstraint(_within("status", COMPETENCY_STATUSES), name="valid_status"),
    **MYSQL,
)
