"""What integration reads from the database: the instruments, a level's framework, parameters
and weights, the rating lookup, and the workspace's rating source.

A level without a row in master_integration_settings has DEFAULTS and revision 0. The
rating source is the core's `sys_settings` key `rating_source`: `import` (ratings come from
ratings workbooks, as without integration) or `integration`.

Spec: docs/integration.md §2–§4, §8.
"""

from collections.abc import Mapping
from typing import Any

from app.core.utils import dumps, loads, stamp
from app.db.session import Connection, IntegrityError
from app.services.integration.rules import RULE, Framework, Instrument, Params

DEFAULTS = {"colour_value": 0.75, "neutral_band": 0.20}
SOURCES = ("import", "integration")
SOURCE_KEY = "rating_source"  # in sys_settings
INSTRUMENTS = (
    "SELECT code, name, description, scope, kind, level_min, level_max, red_to, green_from,"
    " required, sort_order, updated_by, updated_at FROM master_instruments"
    " ORDER BY sort_order, code"
)


def instrument(row: Mapping[str, Any]) -> Instrument:
    return Instrument(
        code=row["code"],
        name=row["name"],
        scope=row["scope"],
        kind=row["kind"],
        required=bool(row["required"]),
        sort_order=row["sort_order"],
        level_min=row["level_min"],
        level_max=row["level_max"],
        red_to=row["red_to"],
        green_from=row["green_from"],
        description=row["description"] or "",
    )


def instruments(db: Connection) -> tuple[Instrument, ...]:
    return tuple(instrument(row) for row in db.execute(INSTRUMENTS).fetchall())


def framework(db: Connection, level: str) -> Framework | None:
    """The level's competencies and key actions in framework order; None without a library."""
    kas: dict[str, list[str]] = {}
    for row in db.execute(
        "SELECT code, competency_code FROM master_key_actions WHERE level=? ORDER BY sort_order",
        (level,),
    ).fetchall():
        kas.setdefault(row["competency_code"], []).append(row["code"])
    competencies = [
        row["code"]
        for row in db.execute(
            "SELECT code FROM master_competencies WHERE level=? ORDER BY sort_order", (level,)
        ).fetchall()
    ]
    if not competencies:
        return None
    return Framework(level, tuple((code, tuple(kas.get(code, ()))) for code in competencies))


def level_settings(db: Connection, level: str) -> dict[str, Any]:
    row = db.execute(
        "SELECT rule, colour_value, neutral_band, revision, updated_by, updated_at"
        " FROM master_integration_settings WHERE level=?",
        (level,),
    ).fetchone()
    if row is None:
        return {"rule": RULE, **DEFAULTS, "revision": 0, "updated_by": None, "updated_at": None}
    return {
        **dict(row),
        "colour_value": float(row["colour_value"]),
        "neutral_band": float(row["neutral_band"]),
    }


def weights(db: Connection, level: str) -> dict[tuple[str, str], dict[str, int]]:
    """{(scope, code): {instrument: ‰}}; the default set is ("default", "")."""
    found: dict[tuple[str, str], dict[str, int]] = {}
    for row in db.execute(
        "SELECT scope, code, instrument_code, weight FROM master_integration_weights"
        " WHERE level=? ORDER BY scope, code, instrument_code",
        (level,),
    ).fetchall():
        found.setdefault((row["scope"], row["code"]), {})[row["instrument_code"]] = row["weight"]
    return found


def lookup(db: Connection) -> dict[tuple[int, int, int, int], int]:
    return {
        (row["key_action_count"], row["red"], row["yellow"], row["green"]): row["rating"]
        for row in db.execute(
            "SELECT key_action_count, red, yellow, green, rating FROM master_rating_lookup"
        ).fetchall()
    }


def params(
    db: Connection,
    level: str,
    *,
    known: tuple[Instrument, ...] | None = None,
    table: Mapping[tuple[int, int, int, int], int] | None = None,
) -> Params:
    """A level's parameters; `known` and `table` save reading the instruments and the lookup
    again for each level."""
    found = level_settings(db, level)
    return Params(
        rule=found["rule"],
        colour_value=found["colour_value"],
        neutral_band=found["neutral_band"],
        instruments=instruments(db) if known is None else known,
        weights=weights(db, level),
        lookup=lookup(db) if table is None else dict(table),
    )


# ── the rating source ────────────────────────────────────────────────────────


def rating_source(db: Connection) -> str:
    row = db.execute("SELECT value FROM sys_settings WHERE `key`=?", (SOURCE_KEY,)).fetchone()
    found = loads(row["value"]) if row else None
    return found if found in SOURCES else "import"


def put_rating_source(db: Connection, actor: dict[str, Any], value: str) -> None:
    """The core's upsert (services/settings.py): `updated_by` is the actor, as there."""
    now, by = stamp(), actor.get("id")
    sql = "UPDATE sys_settings SET value=?, updated_at=?, updated_by=? WHERE `key`=?"
    if db.execute(sql, (dumps(value), now, by, SOURCE_KEY)).rowcount:
        return
    try:
        db.execute(
            "INSERT INTO sys_settings (`key`, value, updated_at, updated_by) VALUES (?,?,?,?)",
            (SOURCE_KEY, dumps(value), now, by),
        )
    except IntegrityError:  # another request inserted it first: ours is the later write
        db.execute(sql, (dumps(value), now, by, SOURCE_KEY))
