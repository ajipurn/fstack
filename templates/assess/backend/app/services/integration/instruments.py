"""The instruments: replaced as a whole list from Configure → Instruments.

An instrument has a code (upper case, like the library's), a name, a scope (key_action, or
competency: one result per competency for all its key actions), a kind (colour, level or
score) and whether it is required. A level instrument has a range and the levels where its
colours change (≤ red_to red, ≥ green_from green, yellow between).

A list that drops an instrument with results or with a weight above 0, or that changes the
scope or kind of one with results, or narrows a level range below its results, is refused
whole (one 422). Dropping an instrument drops its 0 weights. Every participant with results
is recomputed after a change.

Spec: docs/integration.md §2.
"""

from collections.abc import Sequence
from typing import Any

from app.core.utils import stamp
from app.db.session import Connection
from app.services import audit
from app.services.integration import compute, config
from app.services.integration.rules import Instrument
from app.services.narratives.library import CODE
from app.services.narratives.workbook import Issues


def public(db: Connection) -> list[dict[str, Any]]:
    held = {
        row["instrument_code"]: (row["participants"], row["results"])
        for row in db.execute(
            "SELECT instrument_code, COUNT(DISTINCT participant_id) AS participants,"
            " COUNT(*) AS results FROM trans_instrument_results GROUP BY instrument_code"
        ).fetchall()
    }
    return [
        {
            "code": row["code"],
            "name": row["name"],
            "description": row["description"],
            "scope": row["scope"],
            "kind": row["kind"],
            "required": bool(row["required"]),
            "level_min": row["level_min"],
            "level_max": row["level_max"],
            "red_to": row["red_to"],
            "green_from": row["green_from"],
            "sort_order": row["sort_order"],
            "updated_by": row["updated_by"],
            "updated_at": row["updated_at"],
            "participants": int(held.get(row["code"], (0, 0))[0]),
            "results": int(held.get(row["code"], (0, 0))[1]),
        }
        for row in db.execute(config.INSTRUMENTS).fetchall()
    ]


def check(items: Sequence[Instrument]) -> list[str]:
    """What is wrong with a list on its own."""
    found = []
    seen: set[str] = set()
    for number, item in enumerate(items, start=1):
        where = f"Instrument {number} ({item.code})"
        if not CODE.fullmatch(item.code):
            found.append(
                f"{where}: a code is letters, digits, dots, dashes or underscores, at most 40"
            )
        if item.code in seen:
            found.append(f"{where}: the code is used twice")
        seen.add(item.code)
        if not item.name.strip():
            found.append(f"{where}: the name is empty")
        bounds = (item.level_min, item.level_max, item.red_to, item.green_from)
        if item.kind == "level":
            if None in bounds:
                found.append(f"{where}: a level instrument needs its range and colour levels")
            elif not (
                item.level_min <= item.red_to < item.green_from <= item.level_max  # type: ignore[operator]
            ):
                found.append(
                    f"{where}: the levels must run lowest ≤ red up to < green from ≤ highest"
                )
        elif any(value is not None for value in bounds):
            found.append(f"{where}: only a level instrument has a range")
    return found


def replace(
    db: Connection, actor: dict[str, Any], items: Sequence[Instrument], *, by: str
) -> list[dict[str, Any]]:
    items = [
        Instrument(**{**item.__dict__, "code": item.code.strip().upper(), "sort_order": n})
        for n, item in enumerate(items, start=1)
    ]
    issues = Issues(check(items))
    before = {i.code: i for i in config.instruments(db)}
    wanted = {i.code: i for i in items}
    held = _held(db)
    for code in before.keys() - wanted.keys():
        if code in held:
            issues.add(f"{code} has results: delete their imports before removing it")
        for row in db.execute(
            "SELECT level, scope, code FROM master_integration_weights"
            " WHERE instrument_code=? AND weight > 0 ORDER BY level, scope, code",
            (code,),
        ).fetchall():
            where = "the default set" if row["scope"] == "default" else f"{row['code']}'s set"
            issues.add(
                f"{code} has a weight in {where} of level {row['level']}: set it to 0% first"
            )
    for code, item in wanted.items():
        old = before.get(code)
        if old is None or code not in held:
            continue
        if (old.scope, old.kind) != (item.scope, item.kind):
            issues.add(f"{code} has results: its scope and kind stay as they are while it does")
        elif item.kind == "level" and held[code] is not None:
            low, high = held[code]  # type: ignore[misc]
            if low < item.level_min or high > item.level_max:  # type: ignore[operator]
                issues.add(f"{code} has results from {low:g} to {high:g}: its range must hold them")
    issues.raise_any()

    now = stamp()
    for code in before.keys() - wanted.keys():
        db.execute("DELETE FROM master_integration_weights WHERE instrument_code=?", (code,))
        db.execute("DELETE FROM master_instruments WHERE code=?", (code,))
    for item in items:
        values = (
            item.name.strip(), item.description.strip(), item.scope, item.kind,
            item.level_min, item.level_max, item.red_to, item.green_from,
            int(item.required), item.sort_order,
        )  # fmt: skip
        if item.code in before:
            if before[item.code] != item:
                db.execute(
                    "UPDATE master_instruments SET name=?, description=?, scope=?, kind=?,"
                    " level_min=?, level_max=?, red_to=?, green_from=?, required=?,"
                    " sort_order=?, updated_by=?, updated_at=? WHERE code=?",
                    (*values, by, now, item.code),
                )
        else:
            db.execute(
                "INSERT INTO master_instruments (name, description, scope, kind, level_min,"
                " level_max, red_to, green_from, required, sort_order, updated_by,"
                " updated_at, code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (*values, by, now, item.code),
            )
    changed = {
        "added": sorted(wanted.keys() - before.keys()),
        "removed": sorted(before.keys() - wanted.keys()),
        "changed": sorted(c for c in wanted.keys() & before.keys() if wanted[c] != before[c]),
    }
    if any(changed.values()):
        audit.record(
            db, actor, "instruments", "integration.instruments_saved", {"by": by, **changed}
        )
        compute.refresh(db, by=by)
    return public(db)


def _held(db: Connection) -> dict[str, tuple[float, float] | None]:
    """Instruments with results: their lowest and highest value (None when every result is
    a reason, with no value)."""
    return {
        row["instrument_code"]: (
            None if row["low"] is None else (float(row["low"]), float(row["high"]))
        )
        for row in db.execute(
            "SELECT instrument_code, MIN(value) AS low, MAX(value) AS high"
            " FROM trans_instrument_results GROUP BY instrument_code"
        ).fetchall()
    }
