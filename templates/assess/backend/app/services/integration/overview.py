"""What the dashboard shows of integration: each participant's status, and one participant's
breakdown (per key action, each instrument's result, points and share of the score; per
competency, its colours and rating).

Spec: docs/integration.md §9.
"""

from collections.abc import Sequence
from typing import Any

from app.core.exceptions import NotFound
from app.core.utils import loads
from app.db.session import Connection
from app.services.integration import config
from app.services.narratives import levels, library

PEOPLE = "SELECT id, ref, email, name, level FROM trans_participants"


def listing(db: Connection, level: str | None = None) -> list[dict[str, Any]]:
    """Every participant (of `level`) with their integration status: None without results."""
    people = [
        row
        for row in db.execute(f"{PEOPLE} ORDER BY level, ref").fetchall()
        if level is None or row["level"].casefold() == level.casefold()
    ]
    stored = {
        row["participant_id"]: row
        for row in db.execute(
            "SELECT participant_id, status, rule, reasons, computed_at"
            " FROM trans_integration_participants"
        ).fetchall()
    }
    counts: dict[str, dict[str, int]] = {}
    for row in db.execute(
        "SELECT participant_id, status, COUNT(*) AS n FROM trans_integration_key_actions"
        " GROUP BY participant_id, status"
    ).fetchall():
        counts.setdefault(row["participant_id"], {})[row["status"]] = int(row["n"])
    instruments: dict[str, list[str]] = {}
    for row in db.execute(
        "SELECT DISTINCT participant_id, instrument_code FROM trans_instrument_results"
        " ORDER BY instrument_code"
    ).fetchall():
        instruments.setdefault(row["participant_id"], []).append(row["instrument_code"])
    out = []
    for person in people:
        found = stored.get(person["id"])
        out.append(
            {
                "participant_id": person["id"],
                "ref": person["ref"],
                "name": person["name"],
                "level": person["level"],
                "status": found["status"] if found else None,
                "reasons": loads(found["reasons"], []) if found else [],
                "computed_at": found["computed_at"] if found else None,
                "key_actions": counts.get(person["id"], {}),
                "instruments": instruments.get(person["id"], []),
            }
        )
    return out


def detail(db: Connection, participant_id: str) -> dict[str, Any]:
    person = db.execute(f"{PEOPLE} WHERE id=?", (participant_id,)).fetchone()
    if person is None:
        raise NotFound("No such participant.")
    lib = library.load(db, person["level"])
    known = config.instruments(db)
    stored = db.execute(
        "SELECT status, rule, params_digest, inputs_digest, reasons, computed_at"
        " FROM trans_integration_participants WHERE participant_id=?",
        (participant_id,),
    ).fetchone()
    kas = {
        row["key_action_code"]: row
        for row in db.execute(
            "SELECT key_action_code, status, score, colour, weights_from, contributions, reasons"
            " FROM trans_integration_key_actions WHERE participant_id=?",
            (participant_id,),
        ).fetchall()
    }
    competencies = {
        row["competency_code"]: row
        for row in db.execute(
            "SELECT competency_code, status, red, yellow, green, rating, reason"
            " FROM trans_integration_competencies WHERE participant_id=?",
            (participant_id,),
        ).fetchall()
    }
    labels = {level.score: level.label for level in levels.load(db)}
    settings = config.level_settings(db, person["level"])
    return {
        "participant": dict(person),
        "rating_source": config.rating_source(db),
        "status": stored["status"] if stored else None,
        "rule": stored["rule"] if stored else None,
        "params_digest": stored["params_digest"] if stored else None,
        "inputs_digest": stored["inputs_digest"] if stored else None,
        "reasons": loads(stored["reasons"], []) if stored else [],
        "computed_at": stored["computed_at"] if stored else None,
        "colour_value": settings["colour_value"],
        "neutral_band": settings["neutral_band"],
        "instruments": [
            {
                "code": i.code,
                "name": i.name,
                "scope": i.scope,
                "kind": i.kind,
                "required": i.required,
            }
            for i in known
        ],  # fmt: skip
        "competencies": [
            _competency(
                c,
                [a for a in lib.key_actions if a.competency == c.code],
                kas,
                competencies.get(c.code),
                labels,
            )
            for c in (lib.competencies if lib else ())
        ],  # fmt: skip
    }


def _competency(
    competency: library.Competency,
    actions: Sequence[library.KeyAction],
    kas: dict[str, Any],
    found: Any,
    labels: dict[int, str],
) -> dict[str, Any]:
    return {
        "code": competency.code,
        "name": competency.name,
        "status": found["status"] if found else None,
        "red": found["red"] if found else 0,
        "yellow": found["yellow"] if found else 0,
        "green": found["green"] if found else 0,
        "rating": found["rating"] if found else None,
        "rating_label": labels.get(found["rating"])
        if found and found["rating"] is not None
        else None,
        "reason": found["reason"] if found else None,
        "key_actions": [_key_action(action, kas.get(action.code)) for action in actions],
    }


def _key_action(action: library.KeyAction, row: Any) -> dict[str, Any]:
    reasons = loads(row["reasons"], {}) if row else {}
    return {
        "code": action.code,
        "name": action.name,
        "status": row["status"] if row else None,
        "score": row["score"] if row else None,
        "colour": row["colour"] if row else None,
        "weights_from": row["weights_from"] if row else None,
        "contributions": loads(row["contributions"], []) if row else [],
        "waiting": reasons.get("waiting", []),
        "left_out": reasons.get("left_out", []),
        "problem": reasons.get("problem"),
    }
