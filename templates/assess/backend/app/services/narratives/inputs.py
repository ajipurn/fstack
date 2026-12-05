"""Each participant's narrative inputs, read from the stored library, rating levels, ratings
and marks (selection.ParticipantInput).

A participant is skipped, with the reason, when their level has no library, there are no
rating levels, none of their competencies is rated, or an assessor's note names them. When
the ratings come from integration, one whose integration is still pending is skipped too
(what it waits for is the reason), and a provisional one is flagged in the plan. The
competency summary sends a note as it was written (it isn't redacted), so a note holding
the participant's full name, email or ref, in any case, would put it in front of the
model: they are skipped until the note is rewritten. Unrated competencies and unmarked
key actions are not a reason to skip: the plan flags them, and they are left out of what
the model reads.

Spec: docs/narratives.md §8.1; docs/integration.md §8.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.db.session import Connection
from app.services.narratives import levels, library, selection
from app.services.narratives.levels import RatingLevel
from app.services.narratives.selection import Action, ParticipantInput, Rating

BATCH = 500
NOT_RATED = "not rated"
PARTICIPANT = "SELECT id, ref, email, name, level, revision FROM trans_participants"


@dataclass(frozen=True)
class Inputs:
    level: str
    library: library.Level | None
    scale: tuple[RatingLevel, ...]
    participants: dict[str, ParticipantInput]  # in ref order


def read(db: Connection, level: str, participant_ids: Sequence[str] | None = None) -> Inputs:
    """The inputs of `level`'s participants (or of those of `participant_ids` in it)."""
    lib = library.load(db, level)
    scale = levels.load(db)
    if participant_ids is None:
        rows = db.execute(PARTICIPANT + " WHERE level=? ORDER BY ref", (level,)).fetchall()
    else:
        rows = []
        for batch in _batches(participant_ids):
            marks = ",".join("?" for _ in batch)
            rows += db.execute(
                PARTICIPANT + f" WHERE level=? AND id IN ({marks})", (level, *batch)
            ).fetchall()
        rows.sort(key=lambda row: row["ref"])
    ids = [row["id"] for row in rows]
    ratings: dict[str, dict[str, tuple[int | None, str | None]]] = {}
    marks: dict[str, dict[str, tuple[str, float | None]]] = {}
    for batch in _batches(ids):
        places = ",".join("?" for _ in batch)
        for row in db.execute(
            "SELECT participant_id, competency_code, rating, note FROM trans_competency_ratings"
            f" WHERE participant_id IN ({places})",
            batch,
        ).fetchall():
            ratings.setdefault(row["participant_id"], {})[row["competency_code"]] = (
                row["rating"],
                row["note"],
            )
        for row in db.execute(
            "SELECT participant_id, key_action_code, mark, score FROM trans_key_action_marks"
            f" WHERE participant_id IN ({places})",
            batch,
        ).fetchall():
            score = None if row["score"] is None else float(row["score"])
            marks.setdefault(row["participant_id"], {})[row["key_action_code"]] = (
                row["mark"],
                score,
            )
    gates = _integration(db, ids)
    found = {
        row["id"]: build(
            lib,
            scale,
            row,
            ratings.get(row["id"], {}),
            marks.get(row["id"], {}),
            integration=gates.get(row["id"]) if gates is not None else None,
            integrated=gates is not None,
        )
        for row in rows
    }
    return Inputs(level, lib, scale, found)


def _integration(db: Connection, ids: Sequence[str]) -> dict[str, dict[str, Any]] | None:
    """Each participant's integration status and reasons, when ratings come from
    integration; None when they come from ratings workbooks."""
    from app.services.integration import compute, config  # integration builds on this module

    if config.rating_source(db) != "integration":
        return None
    return compute.state(db, ids)


def _batches(ids: Sequence[str]) -> list[list[str]]:
    unique = list(dict.fromkeys(ids))
    return [unique[i : i + BATCH] for i in range(0, len(unique), BATCH)]


def build(
    lib: library.Level | None,
    scale: Sequence[RatingLevel],
    row: Mapping[str, Any],
    ratings: Mapping[str, tuple[int | None, str | None]],
    marks: Mapping[str, tuple[str, float | None]],
    *,
    integration: Mapping[str, Any] | None = None,
    integrated: bool = False,
) -> ParticipantInput:
    """One participant's inputs from their stored rows. Pure. `integrated`: the ratings come
    from integration, whose status and reasons for them are `integration` (None: they have
    no instrument results)."""

    def skipped(reason: str) -> ParticipantInput:
        return ParticipantInput(
            row["id"], row["ref"], row["name"], row["level"], {}, {}, (), None, None, reason
        )

    if lib is None:
        return skipped(f"The {row['level']} level has no library: import it first.")
    if not scale:
        return skipped("There are no rating levels: set them in Configure first.")
    if integrated and integration is None:
        return skipped("They have no instrument results yet.")
    if integrated and integration and integration["status"] == "pending":
        why = " ".join(integration.get("reasons") or ()) or "Integration is pending."
        return skipped(f"Waiting for instrument results: {why}")
    labels = {level.score: level for level in scale}
    found: dict[str, Rating] = {}
    for competency in lib.competencies:
        score, note = ratings.get(competency.code, (None, None))
        if score is None:
            found[competency.code] = Rating(None, NOT_RATED, "", note)
        elif score not in labels:
            return skipped(f"{competency.code} is rated {score}, which no rating level has.")
        else:
            level = labels[score]
            found[competency.code] = Rating(score, level.label, level.interpretation, note)
    actions: dict[str, list[Action]] = {}
    for order, entry in enumerate(lib.key_actions, start=1):
        mark, score = marks.get(entry.code, (None, None))
        actions.setdefault(entry.competency, []).append(
            Action(
                entry.code,
                entry.name,
                entry.competency,
                order,
                mark,
                score,
                entry.activity or entry.name,
                not entry.activity,
            )
        )
    rated = [rating.score for rating in found.values() if rating.score is not None]
    if not rated:
        return skipped("None of their competencies is rated yet.")
    if code := naming(row, [(c.code, found[c.code].note) for c in lib.competencies]):
        return skipped(
            f"The {code} note names the participant: rewrite it without their name, email"
            " or ref, and import the ratings again."
        )
    mean = round(sum(rated) / len(rated), 6)
    own = {code: tuple(found_actions) for code, found_actions in actions.items()}
    return ParticipantInput(
        row["id"],
        row["ref"],
        row["name"],
        row["level"],
        found,
        own,
        selection.ranking_inputs(lib, found, own),
        levels.category(scale, mean),
        mean,
        None,
        provisional=bool(integration and integration["status"] == "provisional"),
    )


def naming(row: Mapping[str, Any], notes: Sequence[tuple[str, str | None]]) -> str | None:
    """The code of the first note (code, note) that holds the participant's full name, email
    or ref as whole words, in any case and spacing. Pure. A first name alone, a nickname or
    another person's name goes unnoticed: notes should name nobody."""
    wanted = [_fold(row.get(key) or "") for key in ("name", "email", "ref")]
    patterns = [re.compile(rf"(?<!\w){re.escape(value)}(?!\w)") for value in wanted if value]
    for code, note in notes:
        text = _fold(note or "")
        if text and any(pattern.search(text) for pattern in patterns):
            return code
    return None


def _fold(text: str) -> str:
    return " ".join(str(text).split()).casefold()
